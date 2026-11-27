use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use regex::Regex;
use reqwest::multipart::{Form, Part};
use tokio_util::io::ReaderStream;

use crate::state::{
    encode_uri_component, now_ms, AppState, TmdbMediaInfo, UpdateCheckResult, APP_VERSION,
    GITHUB_REPO, TMDB_API_KEY,
};

const LITTERBOX_MAX_BYTES: u64 = 1024 * 1024 * 1024;

pub async fn upload_to_litterbox(
    state: &Arc<AppState>,
    file_path: &Path,
    filename: &str,
    size: u64,
    expiry: &str,
) -> Result<(String, u64), String> {
    if size > LITTERBOX_MAX_BYTES {
        return Err("Litterbox admite un máximo de 1 GB por archivo. Usa Túnel Cloudflare o Gofile.".to_string());
    }
    let file = tokio::fs::File::open(file_path)
        .await
        .map_err(|e| format!("No se pudo leer el archivo: {}", e))?;
    let body = reqwest::Body::wrap_stream(ReaderStream::new(file));
    let part = Part::stream_with_length(body, size).file_name(filename.to_string());
    let form = Form::new()
        .text("reqtype", "fileupload")
        .text("time", expiry.to_string())
        .part("fileToUpload", part);

    let resp = state
        .http_client
        .post("https://litterbox.catbox.moe/resources/internals/api.php")
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("Error subiendo a Litterbox: {}", e))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("Litterbox HTTP {}: {}", status.as_u16(), text.chars().take(180).collect::<String>()));
    }
    let clean_url = text.trim().to_string();
    if !clean_url.starts_with("https://") {
        return Err(format!("Respuesta inesperada de Litterbox: {}", clean_url));
    }
    let hours: u64 = expiry.trim_end_matches('h').parse().unwrap_or(24);
    let expires_at = now_ms() + hours * 3600 * 1000;
    Ok((clean_url, expires_at))
}

pub async fn upload_to_gofile(
    state: &Arc<AppState>,
    file_path: &Path,
    filename: &str,
    size: u64,
) -> Result<String, String> {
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
    let file = tokio::fs::File::open(file_path)
        .await
        .map_err(|e| format!("No se pudo leer el archivo: {}", e))?;
    let body = reqwest::Body::wrap_stream(ReaderStream::new(file));
    let part = Part::stream_with_length(body, size).file_name(filename.to_string());
    let form = Form::new().part("file", part);

    let resp = state
        .http_client
        .post(endpoint)
        .multipart(form)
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

fn parse_media_filename(filename: &str) -> (String, Option<String>, String) {
    let ext_re = Regex::new(r"(?i)\.(mkv|mp4|m4v|webm|mov|avi|ts|m2ts|wmv|flv|ogv|mpg|mpeg)$").unwrap();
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
        );
    }
    (clean_filename_generic(filename), None, "movie".to_string())
}

pub async fn lookup_tmdb_for_filename(state: &Arc<AppState>, filename: &str) -> Option<TmdbMediaInfo> {
    let (clean_title, ep_info, media_type) = parse_media_filename(filename);
    if clean_title.is_empty() {
        return None;
    }

    let fallback = TmdbMediaInfo {
        title: clean_title.clone(),
        ep_info: ep_info.clone(),
        poster_url: None,
        tmdb_url: None,
        media_type: media_type.clone(),
    };

    let cache_key = format!("{}:{}", media_type, clean_title.to_lowercase());
    if let Some(cached) = state.tmdb_cache.lock().await.get(&cache_key).cloned() {
        return Some(match cached {
            Some(mut info) => {
                info.ep_info = ep_info;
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
        let tmdb_url = first
            .get("id")
            .and_then(|v| v.as_u64())
            .filter(|&id| id > 0)
            .map(|id| format!("https://www.themoviedb.org/{}/{}", view_base, id));

        let info = TmdbMediaInfo {
            title: final_title,
            ep_info: ep_info.clone(),
            poster_url,
            tmdb_url,
            media_type: media_type.clone(),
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
