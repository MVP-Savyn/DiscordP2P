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
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub codec: String,
    pub is_default: bool,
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
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(profile).join("scoop").join("shims").join(&exe));
    }
    if let Ok(path_env) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_env) {
            candidates.push(dir.join(&exe));
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn lang_name(code: &str) -> Option<&'static str> {
    match code {
        "es" | "spa" | "esp" | "cas" => Some("Español"),
        "en" | "eng" => Some("Inglés"),
        "fr" | "fre" | "fra" => Some("Francés"),
        "ja" | "jpn" | "jap" => Some("Japonés"),
        "de" | "ger" | "deu" => Some("Alemán"),
        "it" | "ita" => Some("Italiano"),
        "pt" | "por" => Some("Portugués"),
        "ru" | "rus" => Some("Ruso"),
        "ko" | "kor" => Some("Coreano"),
        "zh" | "chi" | "zho" => Some("Chino"),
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
) -> (String, Option<String>) {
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
    let label = if is_forced || forced_in_title {
        format!("{} (Forzados)", resolved)
    } else {
        resolved
    };
    let lang = if !raw_lang.is_empty() && raw_lang != "und" {
        Some(raw_lang)
    } else {
        None
    };
    (label, lang)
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
                let (label, language) = build_track_label(tags, "Audio", idx, false);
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
                    let (label, language) = build_track_label(tags, "Subtítulo", idx, is_forced);
                    subtitle_tracks.push(SubtitleTrackMeta {
                        index: idx,
                        label,
                        language,
                        codec,
                        is_default,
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
                "color=c=black:s=64x64:d=0.1",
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
