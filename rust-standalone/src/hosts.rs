use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::{stream, StreamExt};
use regex::Regex;
use reqwest::multipart::{Form, Part};
use tokio_util::io::ReaderStream;

use crate::state::{
    encode_uri_component, now_ms, AppState, TmdbMediaInfo, UpdateCheckResult, UploadProgressRecord,
    APP_VERSION, GITHUB_REPO, TMDB_API_KEY,
};

const LITTERBOX_MAX_BYTES: u64 = 1024 * 1024 * 1024;

fn wrap_progress_stream<S, B, E>(
    inner: S,
    state: Arc<AppState>,
    task_id: Option<String>,
    provider: &'static str,
    filename: String,
    total: u64,
) -> reqwest::Body
where
    S: futures_util::Stream<Item = Result<B, E>> + Send + 'static,
    B: Into<axum::body::Bytes> + AsRef<[u8]> + Send + 'static,
    E: Into<Box<dyn std::error::Error + Send + Sync>> + Send + 'static,
{
    let Some(tid) = task_id else {
        let mapped = inner.map(|res| res.map(|b| b.into()));
        return reqwest::Body::wrap_stream(mapped);
    };
    let loaded = Arc::new(AtomicU64::new(0));
    let started = Instant::now();
    let last_emit_ms = Arc::new(AtomicU64::new(0));
    let mapped = inner.map(move |res| {
        if let Ok(ref chunk) = res {
            let cur = loaded.fetch_add(chunk.as_ref().len() as u64, Ordering::Relaxed)
                + chunk.as_ref().len() as u64;
            let elapsed_ms = started.elapsed().as_millis() as u64;
            let prev = last_emit_ms.load(Ordering::Relaxed);
            if elapsed_ms.saturating_sub(prev) >= 120 || cur >= total {
                last_emit_ms.store(elapsed_ms, Ordering::Relaxed);
                let speed_bps = if elapsed_ms > 50 {
                    cur.saturating_mul(1000) / elapsed_ms
                } else {
                    0
                };
                let stage = if cur >= total { "finalizing" } else { "uploading" };
                state.set_upload_progress(UploadProgressRecord {
                    task_id: tid.clone(),
                    provider: provider.to_string(),
                    filename: filename.clone(),
                    loaded: cur.min(total),
                    total,
                    speed_bps,
                    stage: stage.to_string(),
                    url: None,
                    error: None,
                });
            }
        }
        res.map(|b| b.into())
    });
    reqwest::Body::wrap_stream(mapped)
}

pub async fn upload_to_litterbox(
    state: &Arc<AppState>,
    source_path: &Path,
    filename: &str,
    size: u64,
    expiry: &str,
) -> Result<(String, u64), String> {
    upload_to_litterbox_with_progress(state, source_path, filename, size, expiry, None).await
}

pub async fn upload_to_litterbox_with_progress(
    state: &Arc<AppState>,
    source_path: &Path,
    filename: &str,
    size: u64,
    expiry: &str,
    task_id: Option<&str>,
) -> Result<(String, u64), String> {
    let is_dir = source_path.is_dir();
    if let Some(tid) = task_id {
        state.set_upload_progress(UploadProgressRecord {
            task_id: tid.to_string(),
            provider: "litterbox".to_string(),
            filename: filename.to_string(),
            loaded: 0,
            total: size,
            speed_bps: 0,
            stage: "preparing".to_string(),
            url: None,
            error: None,
        });
    }

    let (body, resolved_size) = if is_dir {
        let plan = crate::zip_stream::scan_directory_for_zip(source_path)?;
        let zsize = plan.total_zip_bytes;
        if zsize > LITTERBOX_MAX_BYTES {
            return Err("Litterbox admite un máximo de 1 GB por archivo. Usa Túnel Cloudflare o Gofile.".to_string());
        }
        let rx = crate::zip_stream::create_zip_channel_stream(plan);
        let strm = stream::unfold(rx, |mut r| async move { r.recv().await.map(|item| (item, r)) });
        let wrapped = wrap_progress_stream(
            strm,
            Arc::clone(state),
            task_id.map(String::from),
            "litterbox",
            filename.to_string(),
            zsize,
        );
        (wrapped, zsize)
    } else {
        let actual_size = tokio::fs::metadata(source_path)
            .await
            .map(|m| m.len())
            .unwrap_or(size);
        if actual_size > LITTERBOX_MAX_BYTES {
            return Err("Litterbox admite un máximo de 1 GB por archivo. Usa Túnel Cloudflare o Gofile.".to_string());
        }
        let file = tokio::fs::File::open(source_path)
            .await
            .map_err(|e| format!("No se pudo leer el archivo: {}", e))?;
        let wrapped = wrap_progress_stream(
            ReaderStream::with_capacity(file, 512 * 1024),
            Arc::clone(state),
            task_id.map(String::from),
            "litterbox",
            filename.to_string(),
            actual_size,
        );
        (wrapped, actual_size)
    };
    let part = Part::stream_with_length(body, resolved_size).file_name(filename.to_string());
    let form = Form::new()
        .text("reqtype", "fileupload")
        .text("time", expiry.to_string())
        .part("fileToUpload", part);

    let resp = state
        .http_client
        .post("https://litterbox.catbox.moe/resources/internals/api.php")
        .multipart(form)
        .timeout(Duration::from_secs(600))
        .send()
        .await
        .map_err(|e| format!("Error subiendo a Litterbox: {}", e))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Litterbox HTTP {}: {}", status.as_u16(), text.chars().take(180).collect::<String>()));
    }
    let clean_url = text
        .split_whitespace()
        .find(|s| s.starts_with("https://") || s.starts_with("http://"))
        .map(|s| s.replacen("http://", "https://", 1))
        .unwrap_or_default();
    if !clean_url.starts_with("https://") {
        return Err(format!("Respuesta inesperada de Litterbox: {}", text.trim()));
    }
    let hours: u64 = expiry.trim_end_matches('h').parse().unwrap_or(24);
    let expires_at = now_ms() + hours * 3600 * 1000;
    if let Some(tid) = task_id {
        state.set_upload_progress(UploadProgressRecord {
            task_id: tid.to_string(),
            provider: "litterbox".to_string(),
            filename: filename.to_string(),
            loaded: resolved_size,
            total: resolved_size,
            speed_bps: 0,
            stage: "done".to_string(),
            url: Some(clean_url.clone()),
            error: None,
        });
    }
    Ok((clean_url, expires_at))
}

pub async fn upload_to_gofile(
    state: &Arc<AppState>,
    source_path: &Path,
    filename: &str,
    size: u64,
) -> Result<String, String> {
    upload_to_gofile_with_progress(state, source_path, filename, size, None).await
}

pub async fn upload_to_gofile_with_progress(
    state: &Arc<AppState>,
    source_path: &Path,
    filename: &str,
    size: u64,
    task_id: Option<&str>,
) -> Result<String, String> {
    if let Some(tid) = task_id {
        state.set_upload_progress(UploadProgressRecord {
            task_id: tid.to_string(),
            provider: "gofile".to_string(),
            filename: filename.to_string(),
            loaded: 0,
            total: size,
            speed_bps: 0,
            stage: "preparing".to_string(),
            url: None,
            error: None,
        });
    }
    let srv_json: serde_json::Value = state
        .http_client
        .get("https://api.gofile.io/servers")
        .send()
        .await
        .map_err(|e| format!("Error consultando Gofile: {}", e))?
        .json()
        .await
        .map_err(|e| format!("Respuesta inválida de Gofile: {}", e))?;

    let server_name = srv_json
        .pointer("/data/servers/0/name")
        .or_else(|| srv_json.pointer("/data/serversAllZone/0/name"))
        .and_then(|v| v.as_str())
        .unwrap_or("upload");

    let endpoint = format!("https://{}.gofile.io/contents/uploadfile", server_name);
    let is_dir = source_path.is_dir();
    let (body, resolved_size) = if is_dir {
        let plan = crate::zip_stream::scan_directory_for_zip(source_path)?;
        let zsize = plan.total_zip_bytes;
        let rx = crate::zip_stream::create_zip_channel_stream(plan);
        let strm = stream::unfold(rx, |mut r| async move { r.recv().await.map(|item| (item, r)) });
        let wrapped = wrap_progress_stream(
            strm,
            Arc::clone(state),
            task_id.map(String::from),
            "gofile",
            filename.to_string(),
            zsize,
        );
        (wrapped, zsize)
    } else {
        let actual_size = tokio::fs::metadata(source_path)
            .await
            .map(|m| m.len())
            .unwrap_or(size);
        let file = tokio::fs::File::open(source_path)
            .await
            .map_err(|e| format!("No se pudo leer el archivo: {}", e))?;
        let wrapped = wrap_progress_stream(
            ReaderStream::with_capacity(file, 512 * 1024),
            Arc::clone(state),
            task_id.map(String::from),
            "gofile",
            filename.to_string(),
            actual_size,
        );
        (wrapped, actual_size)
    };
    let part = Part::stream_with_length(body, resolved_size).file_name(filename.to_string());
    let form = Form::new().part("file", part);

    let resp = state
        .http_client
        .post(endpoint)
        .multipart(form)
        .timeout(Duration::from_secs(1800))
        .send()
        .await
        .map_err(|e| format!("Error subiendo a Gofile: {}", e))?;

    let status = resp.status();
    let json: serde_json::Value = resp
        .json()
        .await
        .map_err(|e| format!("Respuesta inválida de Gofile: {}", e))?;

    if !status.is_success() || json.get("status").and_then(|v| v.as_str()) != Some("ok") {
        return Err(format!("Error en Gofile (HTTP {})", status.as_u16()));
    }
    let download_page = json
        .pointer("/data/downloadPage")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Gofile no devolvió enlace de descarga.".to_string())?;
    if let Some(tid) = task_id {
        state.set_upload_progress(UploadProgressRecord {
            task_id: tid.to_string(),
            provider: "gofile".to_string(),
            filename: filename.to_string(),
            loaded: resolved_size,
            total: resolved_size,
            speed_bps: 0,
            stage: "done".to_string(),
            url: Some(download_page.to_string()),
            error: None,
        });
    }
    Ok(download_page.to_string())
}

fn clean_filename_generic(filename: &str) -> String {
    let ext_re = Regex::new(r"(?i)\.(mkv|mp4|m4v|webm|mov|avi|ts|m2ts|wmv|flv|ogv|mpg|mpeg)$").unwrap();
    let domain_re = Regex::new(r"(?i)(www\.)?[-a-z0-9]+\.(com|net|org|vip|biz|info|io|tv|me|es|mx|co)").unwrap();
    let bracket_re = Regex::new(r"\[.*?\]|\(.*?\)").unwrap();
    let tags_re = Regex::new(r"(?i)\b(1080p|720p|4k|2160p|m1080p|m720p|microhd|hd|bd1080|m1080|m720|bluray|bdrip|brrip|h264|x264|x265|h265|hevc|bdeditor|web-dl|webdl|dvdrip|screener|aac|ac3|mp3|dual|hdr|remux|atmos|dts|rip)\b").unwrap();
    let sep_re = Regex::new(r"[._-]+").unwrap();
    let ws_re = Regex::new(r"\s+").unwrap();

    let s = ext_re.replace(filename, "");
    let s = domain_re.replace_all(&s, " ");
    let s = bracket_re.replace_all(&s, " ");
    let s = tags_re.replace_all(&s, " ");
    let s = sep_re.replace_all(&s, " ");
    ws_re.replace_all(&s, " ").trim().to_string()
}

fn parse_media_filename(filename: &str) -> (String, Option<String>, String, Option<u32>, Option<u32>, Option<String>) {
    let ext_re = Regex::new(r"(?i)\.(mkv|mp4|m4v|webm|mov|avi|ts|m2ts|wmv|flv|ogv|mpg|mpeg)$").unwrap();
    let imdb_re = Regex::new(r"(?i)\b(tt\d{7,9})\b").unwrap();
    let explicit_imdb = imdb_re
        .captures(filename)
        .and_then(|c| c.get(1))
        .map(|m| m.as_str().to_lowercase());
    let no_ext = ext_re.replace(filename, "");
    let ep_re = Regex::new(r"(?i)(.*?)[ ._\[\-](?:S(\d+)E(\d+)|(\d+)x(\d+))").unwrap();
    if let Some(caps) = ep_re.captures(&no_ext) {
        let raw_title = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let s_num: u32 = caps.get(2).or_else(|| caps.get(4)).and_then(|m| m.as_str().parse().ok()).unwrap_or(1);
        let e_num: u32 = caps.get(3).or_else(|| caps.get(5)).and_then(|m| m.as_str().parse().ok()).unwrap_or(1);
        return (
            clean_filename_generic(raw_title),
            Some(format!("Temporada {} - Episodio {}", s_num, e_num)),
            "tv".to_string(),
            Some(s_num),
            Some(e_num),
            explicit_imdb,
        );
    }
    (clean_filename_generic(filename), None, "movie".to_string(), None, None, explicit_imdb)
}

pub async fn lookup_tmdb_for_filename(state: &Arc<AppState>, filename: &str) -> Option<TmdbMediaInfo> {
    let (clean_title, ep_info, media_type, season, episode, explicit_imdb) = parse_media_filename(filename);
    if clean_title.is_empty() && explicit_imdb.is_none() {
        return None;
    }

    let fallback = TmdbMediaInfo {
        title: if clean_title.is_empty() {
            explicit_imdb.clone().unwrap_or_else(|| filename.to_string())
        } else {
            clean_title.clone()
        },
        ep_info: ep_info.clone(),
        poster_url: None,
        tmdb_url: None,
        media_type: media_type.clone(),
        imdb_id: explicit_imdb.clone(),
        season,
        episode,
    };
    if clean_title.is_empty() {
        return Some(fallback);
    }

    let cache_key = format!("{}:{}", media_type, clean_title.to_lowercase());
    if let Some(cached) = state.tmdb_cache.lock().await.get(&cache_key).cloned() {
        return Some(match cached {
            Some(mut info) => {
                info.ep_info = ep_info;
                info.season = season;
                info.episode = episode;
                if explicit_imdb.is_some() {
                    info.imdb_id = explicit_imdb;
                }
                info
            }
            None => fallback,
        });
    }

    let endpoint = if media_type == "tv" { "search/tv" } else { "search/movie" };
    let view_base = if media_type == "tv" { "tv" } else { "movie" };
    let encoded_q = encode_uri_component(&clean_title);

    for lang in ["es-ES", "en-US"] {
        let url = format!(
            "https://api.themoviedb.org/3/{}?api_key={}&query={}&language={}",
            endpoint, TMDB_API_KEY, encoded_q, lang
        );
        let Ok(resp) = state
            .http_client
            .get(&url)
            .timeout(Duration::from_secs(4))
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(data) = resp.json::<serde_json::Value>().await else {
            continue;
        };
        let Some(first) = data.pointer("/results/0") else {
            continue;
        };
        let real_title = first
            .get(if media_type == "tv" { "name" } else { "title" })
            .and_then(|v| v.as_str())
            .unwrap_or(&clean_title)
            .trim();
        let raw_date = first
            .get(if media_type == "tv" { "first_air_date" } else { "release_date" })
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let year = raw_date.split('-').next().unwrap_or("");
        let final_title = if year.len() == 4 && year.chars().all(|c| c.is_ascii_digit()) {
            format!("{} ({})", real_title, year)
        } else {
            real_title.to_string()
        };
        let poster_url = first
            .get("poster_path")
            .and_then(|v| v.as_str())
            .filter(|s| s.starts_with('/'))
            .map(|p| format!("https://image.tmdb.org/t/p/w500{}", p));
        let tmdb_id = first.get("id").and_then(|v| v.as_u64()).filter(|&id| id > 0);
        let tmdb_url = tmdb_id.map(|id| format!("https://www.themoviedb.org/{}/{}", view_base, id));

        let mut imdb_id = explicit_imdb.clone();
        if imdb_id.is_none() {
            if let Some(tid) = tmdb_id {
                let ext_url = format!(
                    "https://api.themoviedb.org/3/{}/{}/external_ids?api_key={}",
                    view_base, tid, TMDB_API_KEY
                );
                if let Ok(ext_resp) = state
                    .http_client
                    .get(&ext_url)
                    .timeout(Duration::from_millis(2500))
                    .send()
                    .await
                {
                    if let Ok(ext_json) = ext_resp.json::<serde_json::Value>().await {
                        if let Some(raw_imdb) = ext_json.get("imdb_id").and_then(|v| v.as_str()) {
                            let tr = raw_imdb.trim().to_lowercase();
                            if tr.starts_with("tt") && tr.len() >= 7 {
                                imdb_id = Some(tr);
                            }
                        }
                    }
                }
            }
        }

        let info = TmdbMediaInfo {
            title: final_title,
            ep_info: ep_info.clone(),
            poster_url,
            tmdb_url,
            media_type: media_type.clone(),
            imdb_id,
            season,
            episode,
        };
        state
            .tmdb_cache
            .lock()
            .await
            .insert(cache_key, Some(info.clone()));
        return Some(info);
    }

    state.tmdb_cache.lock().await.insert(cache_key, None);
    Some(fallback)
}

fn parse_semver(v: &str) -> (u32, u32, u32) {
    let clean = v.trim().trim_start_matches(['v', 'V']).split('-').next().unwrap_or("");
    let mut it = clean.split('.').map(|s| s.parse::<u32>().unwrap_or(0));
    (it.next().unwrap_or(0), it.next().unwrap_or(0), it.next().unwrap_or(0))
}

pub async fn check_latest_release(state: &Arc<AppState>) -> UpdateCheckResult {
    let default_release_url = format!("https://github.com/{}/releases/latest", GITHUB_REPO);
    let default_installer_url = format!(
        "https://github.com/{}/releases/latest/download/DiscordP2P-Installer.exe",
        GITHUB_REPO
    );

    let api_url = format!("https://api.github.com/repos/{}/releases/latest", GITHUB_REPO);
    let resp = state
        .http_client
        .get(&api_url)
        .header("Accept", "application/vnd.github+json")
        .timeout(Duration::from_secs(8))
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => {
            if let Ok(data) = r.json::<serde_json::Value>().await {
                let tag = data.get("tag_name").and_then(|v| v.as_str()).unwrap_or(APP_VERSION);
                let latest_ver = tag.trim().trim_start_matches(['v', 'V']).to_string();
                let release_url = data
                    .get("html_url")
                    .and_then(|v| v.as_str())
                    .unwrap_or(&default_release_url)
                    .to_string();
                let release_name = data
                    .get("name")
                    .and_then(|v| v.as_str())
                    .unwrap_or(tag)
                    .to_string();
                let installer_url = data
                    .get("assets")
                    .and_then(|v| v.as_array())
                    .and_then(|arr| {
                        arr.iter().find(|a| {
                            a.get("name")
                                .and_then(|n| n.as_str())
                                .map(|n| n.eq_ignore_ascii_case("discordp2p-installer.exe"))
                                .unwrap_or(false)
                        })
                    })
                    .and_then(|a| a.get("browser_download_url"))
                    .and_then(|v| v.as_str())
                    .unwrap_or(&default_installer_url)
                    .to_string();

                let has_update = parse_semver(&latest_ver) > parse_semver(APP_VERSION);
                let res = UpdateCheckResult {
                    has_update,
                    current_version: APP_VERSION.to_string(),
                    latest_version: latest_ver,
                    release_name,
                    release_url,
                    installer_url,
                    error: None,
                };
                *state.latest_update.lock().unwrap() = Some(res.clone());
                return res;
            }
        }
        _ => {}
    }

    UpdateCheckResult {
        has_update: false,
        current_version: APP_VERSION.to_string(),
        latest_version: APP_VERSION.to_string(),
        release_name: format!("v{}", APP_VERSION),
        release_url: default_release_url,
        installer_url: default_installer_url,
        error: Some("No se pudo comprobar actualizaciones".to_string()),
    }
}

pub async fn download_and_launch_updater(
    state: &Arc<AppState>,
    installer_url: &str,
    fallback_release_url: &str,
) -> (bool, Option<String>) {
    if let Ok(resp) = state
        .http_client
        .get(installer_url)
        .timeout(Duration::from_secs(30))
        .send()
        .await
    {
        if resp.status().is_success() {
            if let Ok(bytes) = resp.bytes().await {
                let dest = std::env::temp_dir().join("DiscordP2P-Installer.exe");
                if std::fs::write(&dest, &bytes).is_ok() {
                    if std::process::Command::new(&dest).spawn().is_ok() {
                        return (true, Some(dest.to_string_lossy().to_string()));
                    }
                }
            }
        }
    }
    crate::win_native::open_url(fallback_release_url);
    (false, None)
}
