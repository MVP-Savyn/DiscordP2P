use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;

use serde::Serialize;
use tokio::process::Command;

use crate::state::{AppState, ShareRecord};

pub const CREATE_NO_WINDOW: u32 = 0x08000000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrackMeta {
    pub index: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub language_group: String,
    pub variant_label: String,
    pub origin: String,
    pub codec: String,
    pub is_default: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrackMeta {
    pub index: usize,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub codec: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub channels: Option<u32>,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaChapterMeta {
    pub index: usize,
    pub title: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaMeta {
    pub duration: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_codec: Option<String>,
    pub container: String,
    pub direct_playable: bool,
    pub audio_tracks: Vec<AudioTrackMeta>,
    pub subtitle_tracks: Vec<SubtitleTrackMeta>,
    pub chapters: Vec<MediaChapterMeta>,
}

pub fn find_media_binary(name: &str) -> Option<PathBuf> {
    let exe = format!("{}.exe", name);
    let mut candidates = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(&local).join("Microsoft").join("WinGet").join("Links").join(&exe));
        candidates.push(PathBuf::from(&local).join("Programs").join("ffmpeg").join("bin").join(&exe));
        let pkgs = PathBuf::from(&local).join("Microsoft").join("WinGet").join("Packages");
        if let Ok(entries) = std::fs::read_dir(&pkgs) {
            for ent in entries.flatten() {
                let p = ent.path();
                if p.file_name().and_then(|s| s.to_str()).map(|s| s.to_ascii_lowercase().contains("ffmpeg")).unwrap_or(false) {
                    candidates.push(p.join("bin").join(&exe));
                    if let Ok(subs) = std::fs::read_dir(&p) {
                        for sub in subs.flatten() {
                            candidates.push(sub.path().join("bin").join(&exe));
                        }
                    }
                }
            }
        }
    }
    candidates.push(PathBuf::from(r"C:\ffmpeg\bin").join(&exe));
    candidates.push(PathBuf::from(r"C:\Program Files\ffmpeg\bin").join(&exe));
    if let Ok(profile) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(profile).join("scoop").join("shims").join(&exe));
    }
    if let Ok(path_env) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_env) {
            candidates.push(dir.join(&exe));
        }
    }
    candidates.into_iter().find(|p| p.is_file()).map(|p| std::fs::canonicalize(&p).unwrap_or(p))
}

fn lang_name(code: &str) -> Option<&'static str> {
    match code {
        "es" | "spa" | "esp" | "cas" => Some("Español"),
        "spl" | "spn" | "es-419" => Some("Español (Latino)"),
        "en" | "eng" => Some("Inglés"),
        "fr" | "fre" | "fra" => Some("Francés"),
        "ja" | "jpn" | "jap" => Some("Japonés"),
        "de" | "ger" | "deu" => Some("Alemán"),
        "it" | "ita" => Some("Italiano"),
        "pt" | "por" => Some("Portugués"),
        "pob" => Some("Portugués (Brasil)"),
        "ru" | "rus" => Some("Ruso"),
        "ko" | "kor" => Some("Coreano"),
        "zh" | "chi" | "zho" => Some("Chino"),
        "zht" => Some("Chino (Tradicional)"),
        "ca" | "cat" => Some("Catalán"),
        "gl" | "glg" => Some("Gallego"),
        "eu" | "baq" | "eus" => Some("Euskera"),
        "pl" | "pol" => Some("Polaco"),
        "nl" | "dut" | "nld" => Some("Neerlandés"),
        "ar" | "ara" => Some("Árabe"),
        "tr" | "tur" => Some("Turco"),
        "sv" | "swe" => Some("Sueco"),
        "no" | "nor" => Some("Noruego"),
        "da" | "dan" => Some("Danés"),
        "fi" | "fin" => Some("Finés"),
        "cs" | "cze" | "ces" => Some("Checo"),
        "hu" | "hun" => Some("Húngaro"),
        "ro" | "rum" | "ron" => Some("Rumano"),
        "el" | "gre" | "ell" => Some("Griego"),
        "he" | "heb" => Some("Hebreo"),
        "hi" | "hin" => Some("Hindi"),
        "th" | "tha" => Some("Tailandés"),
        "vi" | "vie" => Some("Vietnamita"),
        "id" | "ind" => Some("Indonesio"),
        "uk" | "ukr" => Some("Ucraniano"),
        "hr" | "hrv" => Some("Croata"),
        "sr" | "srp" => Some("Serbio"),
        "bg" | "bul" => Some("Búlgaro"),
        "sl" | "slv" => Some("Esloveno"),
        "sk" | "slo" | "slk" => Some("Eslovaco"),
        "et" | "est" => Some("Estonio"),
        "is" | "ice" | "isl" => Some("Islandés"),
        "fa" | "per" | "fas" => Some("Persa"),
        "ms" | "may" | "msa" => Some("Malayo"),
        "bs" | "bos" => Some("Bosnio"),
        _ => None,
    }
}

fn title_lang(raw_title: &str) -> Option<&'static str> {
    let low = raw_title.to_lowercase();
    if low.contains("latino") || low.contains("latam") || low.contains("es-419") {
        Some("Español (Latino)")
    } else if low.contains("castellano") || low.contains("español") || low.contains("espanol") || low.contains("spanish") {
        Some("Español")
    } else if low.contains("inglés") || low.contains("ingles") || low.contains("english") {
        Some("Inglés")
    } else if low.contains("francés") || low.contains("frances") || low.contains("french") || low.contains("français") {
        Some("Francés")
    } else if low.contains("japonés") || low.contains("japones") || low.contains("japanese") {
        Some("Japonés")
    } else if low.contains("alemán") || low.contains("aleman") || low.contains("german") || low.contains("deutsch") {
        Some("Alemán")
    } else if low.contains("italiano") || low.contains("italian") {
        Some("Italiano")
    } else if low.contains("portugués") || low.contains("portugues") || low.contains("portuguese") {
        Some("Portugués")
    } else if low.contains("catalán") || low.contains("catalan") {
        Some("Catalán")
    } else if low.contains("ruso") || low.contains("russian") {
        Some("Ruso")
    } else if low.contains("coreano") || low.contains("korean") {
        Some("Coreano")
    } else if low.contains("chino") || low.contains("chinese") {
        Some("Chino")
    } else {
        None
    }
}

fn build_track_label(
    tags: Option<&serde_json::Map<String, serde_json::Value>>,
    prefix: &str,
    idx: usize,
    is_forced: bool,
) -> (String, String, String, Option<String>) {
    let raw_lang = tags
        .and_then(|t| t.get("language").or_else(|| t.get("LANGUAGE")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_lowercase();
    let raw_title = tags
        .and_then(|t| t.get("title").or_else(|| t.get("TITLE")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let resolved = if title_lang(raw_title) == Some("Español (Latino)") {
        "Español (Latino)".to_string()
    } else if !raw_lang.is_empty() && raw_lang != "und" {
        if let Some(n) = lang_name(&raw_lang) {
            n.to_string()
        } else if let Some(n) = title_lang(raw_title) {
            n.to_string()
        } else {
            raw_lang.to_uppercase()
        }
    } else if let Some(n) = title_lang(raw_title) {
        n.to_string()
    } else {
        format!("{} {}", prefix, idx + 1)
    };

    let forced_in_title = raw_title.to_lowercase().contains("forz") || raw_title.to_lowercase().contains("forced");
    let forced = is_forced || forced_in_title;
    let label = if forced {
        format!("{} (Forzados)", resolved)
    } else {
        resolved.clone()
    };
    let mut variant_label = if !raw_title.is_empty() && raw_title.len() <= 42 {
        raw_title.to_string()
    } else {
        String::new()
    };
    if forced && !variant_label.to_lowercase().contains("forz") {
        variant_label = if variant_label.is_empty() {
            "Forzados".to_string()
        } else {
            format!("{} (Forzados)", variant_label)
        };
    }
    if variant_label.is_empty() {
        variant_label = "Pista integrada".to_string();
    }
    let lang = if !raw_lang.is_empty() && raw_lang != "und" {
        Some(raw_lang)
    } else {
        None
    };
    (label, resolved, variant_label, lang)
}

fn is_text_sub_codec(codec: &str) -> bool {
    matches!(
        codec,
        "subrip"
            | "srt"
            | "ass"
            | "ssa"
            | "mov_text"
            | "webvtt"
            | "text"
            | "tx3g"
            | "microdvd"
            | "jacosub"
            | "sami"
            | "realtext"
            | "subviewer"
            | "vplayer"
    )
}

pub fn can_copy_video_for_mp4(codec: Option<&str>) -> bool {
    matches!(
        codec.unwrap_or("").to_lowercase().as_str(),
        "h264" | "avc1" | "hevc" | "h265" | "hev1" | "hvc1" | "vp9" | "av1" | "av01"
    )
}

pub fn can_copy_audio_for_mp4(codec: Option<&str>) -> bool {
    matches!(codec.unwrap_or("").to_lowercase().as_str(), "aac" | "mp3")
}

pub fn video_mux_args(codec: Option<&str>) -> Vec<&'static str> {
    match codec.unwrap_or("").to_lowercase().as_str() {
        "hevc" | "h265" | "hev1" | "hvc1" => vec!["-c:v", "copy", "-tag:v", "hvc1"],
        _ => vec!["-c:v", "copy"],
    }
}

pub async fn probe_media_meta(state: &Arc<AppState>, share: &ShareRecord) -> Option<MediaMeta> {
    {
        let cache = state.media_meta_cache.lock().await;
        if let Some(cached) = cache.get(&share.id) {
            return cached.clone();
        }
    }

    let ffprobe = find_media_binary("ffprobe")?;
    let file_path = share.file_path.as_deref()?;
    if !Path::new(file_path).is_file() {
        return None;
    }

    let output = Command::new(ffprobe)
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            "-show_chapters",
            file_path,
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let parsed: serde_json::Value = serde_json::from_slice(&output.stdout).ok()?;
    let duration = parsed
        .pointer("/format/duration")
        .and_then(|v| v.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let ext = Path::new(&share.filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let mut width = None;
    let mut height = None;
    let mut video_codec: Option<String> = None;
    let mut audio_tracks = Vec::new();
    let mut subtitle_tracks = Vec::new();

    if let Some(streams) = parsed.get("streams").and_then(|v| v.as_array()) {
        for s in streams {
            let stype = s.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            let codec = s
                .get("codec_name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_lowercase();
            let tags = s.get("tags").and_then(|v| v.as_object());
            let disp = s.get("disposition").and_then(|v| v.as_object());
            let is_default = disp.and_then(|d| d.get("default")).and_then(|v| v.as_i64()) == Some(1);
            let is_forced = disp.and_then(|d| d.get("forced")).and_then(|v| v.as_i64()) == Some(1);

            if stype == "video" && video_codec.is_none() {
                if disp.and_then(|d| d.get("attached_pic")).and_then(|v| v.as_i64()) == Some(1) {
                    continue;
                }
                video_codec = Some(codec);
                width = s.get("width").and_then(|v| v.as_u64()).map(|v| v as u32);
                height = s.get("height").and_then(|v| v.as_u64()).map(|v| v as u32);
            } else if stype == "audio" {
                let idx = audio_tracks.len();
                let (label, _, _, language) = build_track_label(tags, "Audio", idx, false);
                let channels = s.get("channels").and_then(|v| v.as_u64()).map(|v| v as u32);
                audio_tracks.push(AudioTrackMeta {
                    index: idx,
                    label,
                    language,
                    codec,
                    channels,
                    is_default,
                });
            } else if stype == "subtitle" {
                let idx = subtitle_tracks.len();
                if is_text_sub_codec(&codec) {
                    let (label, language_group, variant_label, language) = build_track_label(tags, "Subtítulo", idx, is_forced);
                    subtitle_tracks.push(SubtitleTrackMeta {
                        index: idx,
                        id: None,
                        label,
                        language,
                        language_group,
                        variant_label,
                        origin: "native".to_string(),
                        codec,
                        is_default,
                        url: None,
                    });
                }
            }
        }
    }

    let mut chapters = Vec::new();
    if let Some(chs) = parsed.get("chapters").and_then(|v| v.as_array()) {
        for (i, ch) in chs.iter().enumerate() {
            let start = ch
                .get("start_time")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(0.0);
            let end = ch
                .get("end_time")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(start);
            let title = ch
                .pointer("/tags/title")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim();
            chapters.push(MediaChapterMeta {
                index: i,
                title: if title.is_empty() {
                    format!("Capítulo {}", i + 1)
                } else {
                    title.to_string()
                },
                start,
                end,
            });
        }
    }

    let safe_container = matches!(ext.as_str(), "mp4" | "m4v" | "webm" | "ogv");
    let safe_v = video_codec
        .as_deref()
        .map(|c| matches!(c, "h264" | "avc1" | "hevc" | "h265" | "hev1" | "hvc1" | "vp8" | "vp9" | "av1" | "av01"))
        .unwrap_or(true);
    let safe_a = audio_tracks
        .first()
        .map(|a| matches!(a.codec.as_str(), "aac" | "mp3" | "opus" | "vorbis"))
        .unwrap_or(true);
    let direct_playable = safe_container && safe_v && safe_a && audio_tracks.len() <= 1;

    let meta = MediaMeta {
        duration,
        width,
        height,
        video_codec,
        container: ext,
        direct_playable,
        audio_tracks,
        subtitle_tracks,
        chapters,
    };

    state
        .media_meta_cache
        .lock()
        .await
        .insert(share.id.clone(), Some(meta.clone()));
    Some(meta)
}

pub async fn probe_best_h264_encoder(state: &Arc<AppState>) -> String {
    if let Some(cached) = state.encoder_cache.lock().await.clone() {
        return cached;
    }
    let Some(ffmpeg) = find_media_binary("ffmpeg") else {
        return "libx264".to_string();
    };
    let out = Command::new(&ffmpeg)
        .creation_flags(CREATE_NO_WINDOW)
        .args(["-hide_banner", "-encoders"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .ok();
    let list = out
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();

    let mut chosen = "libx264".to_string();
    for cand in ["h264_nvenc", "h264_amf", "h264_qsv"] {
        if !list.contains(cand) {
            continue;
        }
        let test = Command::new(&ffmpeg)
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=320x240:d=0.1",
                "-frames:v",
                "1",
                "-c:v",
                cand,
                "-f",
                "null",
                "-",
            ])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;
        if test.map(|s| s.success()).unwrap_or(false) {
            chosen = cand.to_string();
            break;
        }
    }
    *state.encoder_cache.lock().await = Some(chosen.clone());
    chosen
}

pub async fn extract_subtitle_vtt(
    state: &Arc<AppState>,
    share: &ShareRecord,
    sub_idx: usize,
) -> Option<Vec<u8>> {
    let cache_key = format!("{}:{}", share.id, sub_idx);
    if let Some(cached) = state.vtt_cache.lock().await.get(&cache_key).cloned() {
        return Some(cached);
    }

    let ffmpeg = find_media_binary("ffmpeg")?;
    let file_path = share.file_path.as_deref()?;
    let output = Command::new(ffmpeg)
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "-v",
            "error",
            "-i",
            file_path,
            "-map",
            &format!("0:s:{}", sub_idx),
            "-f",
            "webvtt",
            "pipe:1",
        ])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await
        .ok()?;

    if !output.status.success() || output.stdout.is_empty() {
        return None;
    }

    state
        .vtt_cache
        .lock()
        .await
        .insert(cache_key, output.stdout.clone());
    Some(output.stdout)
}

pub fn compute_opensubtitles_hash(file_path: &Path, file_size: u64) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    if file_size < 131072 {
        return None;
    }
    let mut f = std::fs::File::open(file_path).ok()?;
    let mut head = vec![0u8; 65536];
    let mut tail = vec![0u8; 65536];
    f.read_exact(&mut head).ok()?;
    f.seek(SeekFrom::Start(file_size - 65536)).ok()?;
    f.read_exact(&mut tail).ok()?;

    let mut hash = file_size;
    for chunk in head.chunks_exact(8) {
        let v = u64::from_le_bytes(chunk.try_into().unwrap());
        hash = hash.wrapping_add(v);
    }
    for chunk in tail.chunks_exact(8) {
        let v = u64::from_le_bytes(chunk.try_into().unwrap());
        hash = hash.wrapping_add(v);
    }
    Some(format!("{:016x}", hash))
}

pub fn convert_text_sub_to_vtt(raw: &str) -> String {
    let clean = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    if clean.trim_start().starts_with("WEBVTT") {
        return clean;
    }
    let mut out = String::from("WEBVTT\n\n");
    if clean.contains("[Script Info]") && clean.contains("Dialogue:") {
        for line in clean.lines() {
            if let Some(rest) = line.strip_prefix("Dialogue:") {
                let parts: Vec<&str> = rest.splitn(10, ',').collect();
                if parts.len() < 10 {
                    continue;
                }
                let fmt = |t: &str| -> Option<String> {
                    let segs: Vec<&str> = t.trim().split(':').collect();
                    if segs.len() != 3 {
                        return None;
                    }
                    let (ms_p1, ms_p2) = segs[2].split_once('.')?;
                    let h: u32 = segs[0].parse().ok()?;
                    Some(format!("{:02}:{}:{}.{}0", h, segs[1], ms_p1, ms_p2))
                };
                if let (Some(s), Some(e)) = (fmt(parts[1]), fmt(parts[2])) {
                    let mut txt = parts[9].replace("\\N", "\n");
                    // Strip simple ASS brace tags
                    while let (Some(a), Some(b)) = (txt.find("{\\"), txt.find('}')) {
                        if b > a {
                            txt.replace_range(a..=b, "");
                        } else {
                            break;
                        }
                    }
                    let tr = txt.trim();
                    if !tr.is_empty() {
                        out.push_str(&format!("{} --> {}\n{}\n\n", s, e, tr));
                    }
                }
            }
        }
        return out;
    }

    for block in clean.split("\n\n") {
        let lines: Vec<&str> = block.lines().collect();
        let Some(pos) = lines.iter().position(|l| l.contains("-->")) else {
            continue;
        };
        let mut timing = lines[pos].to_string();
        // Convert SRT comma milliseconds (,123) to dot (.123)
        let bytes: Vec<char> = timing.chars().collect();
        let mut fixed = String::with_capacity(timing.len());
        for i in 0..bytes.len() {
            if bytes[i] == ','
                && i >= 2
                && bytes[i - 1].is_ascii_digit()
                && bytes[i - 2].is_ascii_digit()
                && i + 3 < bytes.len()
                && bytes[i + 1].is_ascii_digit()
            {
                fixed.push('.');
            } else {
                fixed.push(bytes[i]);
            }
        }
        timing = fixed;
        let body: Vec<&str> = lines[pos + 1..].iter().copied().filter(|l| !l.trim().is_empty()).collect();
        if body.is_empty() {
            continue;
        }
        out.push_str(&timing);
        out.push('\n');
        for b in body {
            out.push_str(b);
            out.push('\n');
        }
        out.push('\n');
    }
    out
}

pub async fn fetch_opensubtitles_for_share(
    state: &Arc<AppState>,
    share: &ShareRecord,
) -> Vec<SubtitleTrackMeta> {
    if let Some(cached) = state.open_subs_cache.lock().await.get(&share.id).cloned() {
        return cached;
    }

    let hash = share
        .file_path
        .as_deref()
        .and_then(|fp| compute_opensubtitles_hash(Path::new(fp), share.size));
    let tmdb = crate::hosts::lookup_tmdb_for_filename(state, &share.filename).await;
    let imdb_id = tmdb.as_ref().and_then(|t| t.imdb_id.clone());
    if imdb_id.is_none() && hash.is_none() {
        return Vec::new();
    }

    let is_tv = tmdb
        .as_ref()
        .map(|t| t.media_type == "tv" && t.season.is_some() && t.episode.is_some())
        .unwrap_or(false);
    let (kind, content_id) = if is_tv {
        let t = tmdb.as_ref().unwrap();
        (
            "series",
            format!(
                "{}:{}:{}",
                imdb_id.as_deref().unwrap_or("tt0000000"),
                t.season.unwrap_or(1),
                t.episode.unwrap_or(1)
            ),
        )
    } else {
        ("movie", imdb_id.unwrap_or_else(|| "tt0000000".to_string()))
    };

    let mut extra_parts = Vec::new();
    if let Some(ref h) = hash {
        extra_parts.push(format!("videoHash={}", h));
    }
    if share.size > 0 {
        extra_parts.push(format!("videoSize={}", share.size));
    }
    let extra_seg = if extra_parts.is_empty() {
        String::new()
    } else {
        format!("/{}", extra_parts.join("&"))
    };
    let api_url = format!(
        "https://opensubtitles-v3.strem.io/subtitles/{}/{}{}.json",
        kind, content_id, extra_seg
    );

    let Ok(resp) = state
        .http_client
        .get(&api_url)
        .timeout(std::time::Duration::from_millis(4500))
        .send()
        .await
    else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return Vec::new();
    };
    let Some(arr) = json.get("subtitles").and_then(|v| v.as_array()) else {
        return Vec::new();
    };

    let tokens: Vec<String> = share
        .filename
        .to_lowercase()
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| w.len() >= 3)
        .map(String::from)
        .collect();

    let mut scored: Vec<(i32, &serde_json::Value)> = arr
        .iter()
        .map(|it| {
            let mut s = if it.get("m").and_then(|v| v.as_str()) == Some("h") {
                1000
            } else {
                0
            };
            let hay = format!(
                "{} {}",
                it.get("movieReleaseName").and_then(|v| v.as_str()).unwrap_or(""),
                it.get("subtitleFileName").and_then(|v| v.as_str()).unwrap_or("")
            )
            .to_lowercase();
            for t in &tokens {
                if hay.contains(t.as_str()) {
                    s += 10;
                }
            }
            (s, it)
        })
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));

    let mut per_lang: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut url_map: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut tracks = Vec::new();

    for (idx, (_, it)) in scored.into_iter().enumerate() {
        let remote = it.get("url").and_then(|v| v.as_str()).unwrap_or("").trim();
        if !remote.starts_with("https://") {
            continue;
        }
        let raw_lang = it
            .get("lang")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_lowercase();
        let lang_group = lang_name(&raw_lang)
            .map(String::from)
            .unwrap_or_else(|| {
                if raw_lang.is_empty() {
                    "Otro".to_string()
                } else {
                    raw_lang.to_uppercase()
                }
            });
        let c = per_lang.entry(lang_group.clone()).or_insert(0);
        *c += 1;
        if *c > 8 {
            continue;
        }

        let raw_id = it.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let safe_id: String = if raw_id.is_empty() {
            format!("os_{}", idx)
        } else {
            format!(
                "os_{}",
                raw_id
                    .chars()
                    .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-')
                    .collect::<String>()
            )
        };
        url_map.insert(safe_id.clone(), remote.to_string());

        let is_hash = it.get("m").and_then(|v| v.as_str()) == Some("h");
        let variant_label = if is_hash {
            "Sincronía exacta (Hash)".to_string()
        } else {
            let fmt = it.get("releaseFormat").and_then(|v| v.as_str()).unwrap_or("").trim();
            let grp = it.get("releaseGroup").and_then(|v| v.as_str()).unwrap_or("").trim();
            if !fmt.is_empty() || !grp.is_empty() {
                [fmt, grp]
                    .into_iter()
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" • ")
            } else {
                format!("Opción #{}", *c)
            }
        };

        tracks.push(SubtitleTrackMeta {
            index: 10000 + tracks.len(),
            id: Some(safe_id.clone()),
            label: format!("{} — {}", lang_group, variant_label),
            language: if raw_lang.is_empty() { None } else { Some(raw_lang) },
            language_group: lang_group,
            variant_label,
            origin: "opensubtitles".to_string(),
            codec: "webvtt".to_string(),
            is_default: false,
            url: Some(format!("/sub/{}/{}.vtt", share.token, safe_id)),
        });
    }

    if !tracks.is_empty() {
        state.open_sub_urls.lock().await.insert(share.id.clone(), url_map);
        state
            .open_subs_cache
            .lock()
            .await
            .insert(share.id.clone(), tracks.clone());
    }
    tracks
}

pub async fn fetch_opensubtitle_vtt(
    state: &Arc<AppState>,
    share: &ShareRecord,
    sub_id: &str,
) -> Option<Vec<u8>> {
    let clean_id: String = sub_id
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '_' || *ch == '-')
        .collect();
    let cache_key = format!("{}:{}", share.id, clean_id);
    if let Some(cached) = state.open_sub_vtt_cache.lock().await.get(&cache_key).cloned() {
        return Some(cached);
    }

    let remote_opt = {
        let map = state.open_sub_urls.lock().await;
        map.get(&share.id).and_then(|m| m.get(&clean_id)).cloned()
    };
    let remote = match remote_opt {
        Some(u) => u,
        None => {
            let _ = fetch_opensubtitles_for_share(state, share).await;
            state
                .open_sub_urls
                .lock()
                .await
                .get(&share.id)
                .and_then(|m| m.get(&clean_id))
                .cloned()?
        }
    };

    let parsed = reqwest::Url::parse(&remote).ok()?;
    let host = parsed.host_str().unwrap_or("");
    if parsed.scheme() != "https" || (!host.ends_with(".strem.io") && !host.ends_with(".opensubtitles.org")) {
        return None;
    }

    let resp = state
        .http_client
        .get(&remote)
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let raw = resp.text().await.ok()?;
    let vtt = convert_text_sub_to_vtt(&raw).into_bytes();
    state
        .open_sub_vtt_cache
        .lock()
        .await
        .insert(cache_key, vtt.clone());
    Some(vtt)
}
