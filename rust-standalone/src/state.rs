use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rand::Rng;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex as AsyncMutex;

pub const APP_VERSION: &str = "2.3.0";
pub const UI_PORT: u16 = 17842;
pub const RPC_BRIDGE_PORT: u16 = 6489;
pub const GITHUB_REPO: &str = "MVP-Savyn/DiscordP2P";
pub const PROJECT_WEB_URL: &str = "https://mvp-savyn.github.io/DiscordP2P/";
pub const DISCORD_RPC_CLIENT_ID: &str = "1512598323725602878";
pub const TMDB_API_KEY: &str = "cd8015c4e4de965057e0282c9d19610f";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandaloneConfig {
    #[serde(default = "default_expiry")]
    pub litterbox_expiry: String,
    #[serde(default = "default_provider")]
    pub default_provider: String,
}

fn default_expiry() -> String {
    "24h".to_string()
}

fn default_provider() -> String {
    "cloudflare".to_string()
}

impl Default for StandaloneConfig {
    fn default() -> Self {
        Self {
            litterbox_expiry: default_expiry(),
            default_provider: default_provider(),
        }
    }
}

pub fn normalize_expiry(val: Option<&str>, fallback: &str) -> String {
    match val {
        Some("1h") => "1h".to_string(),
        Some("12h") => "12h".to_string(),
        Some("24h") => "24h".to_string(),
        Some("72h") => "72h".to_string(),
        _ => fallback.to_string(),
    }
}

pub fn normalize_provider(val: Option<&str>, fallback: &str) -> String {
    match val {
        Some("cloudflare") => "cloudflare".to_string(),
        Some("litterbox") => "litterbox".to_string(),
        Some("gofile") => "gofile".to_string(),
        _ => fallback.to_string(),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareRecord {
    pub id: String,
    pub token: String,
    pub filename: String,
    pub size: u64,
    pub mime_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub provider: String,
    pub url: String,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    pub bytes_served: u64,
    pub downloads_count: u64,
    pub active_downloaders: u64,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelState {
    pub running: bool,
    pub mode: String,
    pub public_url: Option<String>,
    pub local_port: Option<u16>,
    pub cloudflared_path: Option<String>,
    pub cloudflared_installed: bool,
    pub starting: bool,
    pub last_error: Option<String>,
}

impl Default for TunnelState {
    fn default() -> Self {
        Self {
            running: false,
            mode: "stopped".to_string(),
            public_url: None,
            local_port: None,
            cloudflared_path: None,
            cloudflared_installed: false,
            starting: false,
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub has_update: bool,
    pub current_version: String,
    pub latest_version: String,
    pub release_name: String,
    pub release_url: String,
    pub installer_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TmdbMediaInfo {
    pub title: String,
    pub ep_info: Option<String>,
    pub poster_url: Option<String>,
    pub tmdb_url: Option<String>,
    pub media_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserRpcState {
    pub session_id: String,
    pub title: String,
    pub ep_info: Option<String>,
    pub poster_url: Option<String>,
    pub tmdb_url: Option<String>,
    pub current_time: f64,
    pub duration: f64,
    pub paused: bool,
    pub party_active: bool,
    pub party_members: u32,
    pub viewers: u32,
    pub updated_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordIpcStatus {
    pub connected: bool,
    pub activity_title: Option<String>,
}

pub struct AppState {
    pub http_client: reqwest::Client,
    pub data_dir: PathBuf,
    pub stream_port: AtomicU16,
    pub config: Mutex<StandaloneConfig>,
    pub shares_by_id: Mutex<HashMap<String, ShareRecord>>,
    pub shares_by_token: Mutex<HashMap<String, String>>,
    pub tunnel: Mutex<TunnelState>,
    pub tunnel_verified_url: Mutex<Option<String>>,
    pub tunnel_child: Mutex<Option<std::process::Child>>,
    pub tunnel_start_lock: AsyncMutex<()>,
    pub rooms: Mutex<crate::rooms::RoomStore>,
    pub rpc_state: Mutex<Option<(BrowserRpcState, String)>>,
    pub rpc_ipc_status: Mutex<DiscordIpcStatus>,
    pub host_public_ip: AsyncMutex<Option<String>>,
    pub tmdb_cache: AsyncMutex<HashMap<String, Option<TmdbMediaInfo>>>,
    pub media_meta_cache: AsyncMutex<HashMap<String, Option<crate::media::MediaMeta>>>,
    pub vtt_cache: AsyncMutex<HashMap<String, Vec<u8>>>,
    pub encoder_cache: AsyncMutex<Option<String>>,
    pub latest_update: Mutex<Option<UpdateCheckResult>>,
    pub shutting_down: AtomicBool,
    pub total_bytes_counter: AtomicU64,
}

impl AppState {
    pub fn new() -> Arc<Self> {
        let data_dir = resolve_data_dir();
        let _ = std::fs::create_dir_all(&data_dir);
        let config = load_config(&data_dir);
        let http_client = reqwest::Client::builder()
            .user_agent(format!("DiscordP2P/{}", APP_VERSION))
            .build()
            .expect("reqwest client");

        let state = Arc::new(Self {
            http_client,
            data_dir,
            stream_port: AtomicU16::new(0),
            config: Mutex::new(config),
            shares_by_id: Mutex::new(HashMap::new()),
            shares_by_token: Mutex::new(HashMap::new()),
            tunnel: Mutex::new(TunnelState::default()),
            tunnel_verified_url: Mutex::new(None),
            tunnel_child: Mutex::new(None),
            tunnel_start_lock: AsyncMutex::new(()),
            rooms: Mutex::new(crate::rooms::RoomStore::default()),
            rpc_state: Mutex::new(None),
            rpc_ipc_status: Mutex::new(DiscordIpcStatus {
                connected: false,
                activity_title: None,
            }),
            host_public_ip: AsyncMutex::new(None),
            tmdb_cache: AsyncMutex::new(HashMap::new()),
            media_meta_cache: AsyncMutex::new(HashMap::new()),
            vtt_cache: AsyncMutex::new(HashMap::new()),
            encoder_cache: AsyncMutex::new(None),
            latest_update: Mutex::new(None),
            shutting_down: AtomicBool::new(false),
            total_bytes_counter: AtomicU64::new(0),
        });

        state.load_persisted_shares();
        state
    }

    pub fn config_snapshot(&self) -> StandaloneConfig {
        self.config.lock().unwrap().clone()
    }

    pub fn update_config(
        &self,
        litterbox_expiry: Option<&str>,
        default_provider: Option<&str>,
    ) -> StandaloneConfig {
        let mut cfg = self.config.lock().unwrap();
        if let Some(exp) = litterbox_expiry {
            cfg.litterbox_expiry = normalize_expiry(Some(exp), &cfg.litterbox_expiry);
        }
        if let Some(prov) = default_provider {
            cfg.default_provider = normalize_provider(Some(prov), &cfg.default_provider);
        }
        let cloned = cfg.clone();
        drop(cfg);
        let path = self.data_dir.join("config.json");
        if let Ok(json) = serde_json::to_string_pretty(&cloned) {
            let _ = std::fs::write(path, json);
        }
        cloned
    }

    pub fn register_share(&self, record: ShareRecord) -> ShareRecord {
        {
            let mut by_id = self.shares_by_id.lock().unwrap();
            let mut by_tok = self.shares_by_token.lock().unwrap();
            by_tok.insert(record.token.clone(), record.id.clone());
            by_id.insert(record.id.clone(), record.clone());
        }
        self.save_persisted_shares();
        record
    }

    pub fn get_share_by_token(&self, token: &str) -> Option<ShareRecord> {
        let id = self.shares_by_token.lock().unwrap().get(token).cloned()?;
        self.shares_by_id.lock().unwrap().get(&id).cloned()
    }

    pub fn list_shares(&self) -> Vec<ShareRecord> {
        let mut list: Vec<ShareRecord> = self.shares_by_id.lock().unwrap().values().cloned().collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }

    pub fn update_share_status(&self, id: &str, status: &str) -> Option<ShareRecord> {
        let updated = {
            let mut by_id = self.shares_by_id.lock().unwrap();
            let mut by_tok = self.shares_by_token.lock().unwrap();
            if status == "revoked" {
                if let Some(rec) = by_id.remove(id) {
                    by_tok.remove(&rec.token);
                    let mut r = rec;
                    r.status = "revoked".to_string();
                    Some(r)
                } else {
                    None
                }
            } else if let Some(rec) = by_id.get_mut(id) {
                rec.status = status.to_string();
                Some(rec.clone())
            } else {
                None
            }
        };
        if let Some(ref rec) = updated {
            if rec.status == "revoked" {
                self.rooms.lock().unwrap().clear_token(&rec.token);
            }
        }
        self.save_persisted_shares();
        updated
    }

    pub fn add_bytes_served(&self, id: &str, n: u64) {
        self.total_bytes_counter.fetch_add(n, Ordering::Relaxed);
        if let Some(rec) = self.shares_by_id.lock().unwrap().get_mut(id) {
            rec.bytes_served = rec.bytes_served.saturating_add(n);
        }
    }

    pub fn inc_active_downloader(&self, id: &str, first_byte: bool) {
        if let Some(rec) = self.shares_by_id.lock().unwrap().get_mut(id) {
            rec.active_downloaders = rec.active_downloaders.saturating_add(1);
            if first_byte {
                rec.downloads_count = rec.downloads_count.saturating_add(1);
            }
        }
    }

    pub fn dec_active_downloader(&self, id: &str) {
        if let Some(rec) = self.shares_by_id.lock().unwrap().get_mut(id) {
            rec.active_downloaders = rec.active_downloaders.saturating_sub(1);
        }
    }

    fn save_persisted_shares(&self) {
        // Never persist ephemeral Cloudflare shares across restarts
        let persistable: Vec<ShareRecord> = self
            .shares_by_id
            .lock()
            .unwrap()
            .values()
            .filter(|s| s.provider != "cloudflare" && s.status != "revoked" && s.file_path.is_some())
            .map(|s| {
                let mut c = s.clone();
                c.active_downloaders = 0;
                c
            })
            .collect();
        let path = self.data_dir.join("shares-meta.json");
        if let Ok(json) = serde_json::to_string_pretty(&persistable) {
            let _ = std::fs::write(path, json);
        }
    }

    fn load_persisted_shares(&self) {
        let path = self.data_dir.join("shares-meta.json");
        let Ok(raw) = std::fs::read_to_string(path) else { return };
        let Ok(items) = serde_json::from_str::<Vec<ShareRecord>>(&raw) else { return };
        let mut by_id = self.shares_by_id.lock().unwrap();
        let mut by_tok = self.shares_by_token.lock().unwrap();
        for mut item in items {
            if item.provider == "cloudflare" {
                continue;
            }
            if let Some(ref fp) = item.file_path {
                if Path::new(fp).exists() {
                    item.active_downloaders = 0;
                    by_tok.insert(item.token.clone(), item.id.clone());
                    by_id.insert(item.id.clone(), item);
                }
            }
        }
    }
}

pub fn resolve_data_dir() -> PathBuf {
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("DiscordP2P-Standalone")
}

fn load_config(data_dir: &Path) -> StandaloneConfig {
    let path = data_dir.join("config.json");
    if let Ok(raw) = std::fs::read_to_string(path) {
        if let Ok(mut cfg) = serde_json::from_str::<StandaloneConfig>(&raw) {
            cfg.litterbox_expiry = normalize_expiry(Some(&cfg.litterbox_expiry), "24h");
            cfg.default_provider = normalize_provider(Some(&cfg.default_provider), "cloudflare");
            return cfg;
        }
    }
    StandaloneConfig::default()
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn generate_token(len: usize) -> String {
    const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
    let mut rng = rand::thread_rng();
    (0..len)
        .map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char)
        .collect()
}

pub fn is_video_filename(filename: &str) -> bool {
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(ext.as_str(), "mp4" | "webm" | "mov" | "m4v" | "mkv" | "ogv")
}

pub fn infer_mime_type(filename: &str) -> String {
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "txt" | "log" | "md" => "text/plain; charset=utf-8",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
    .to_string()
}

pub fn format_bytes(bytes: u64) -> String {
    if bytes == 0 {
        return "0 B".to_string();
    }
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = bytes as f64;
    let mut i = 0;
    while v >= 1024.0 && i < UNITS.len() - 1 {
        v /= 1024.0;
        i += 1;
    }
    if i == 0 {
        format!("{} B", bytes)
    } else {
        format!("{:.2} {}", v, UNITS[i])
    }
}

pub fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

pub fn encode_uri_component(s: &str) -> String {
    use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
    const SET: &AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'!')
        .remove(b'~')
        .remove(b'*')
        .remove(b'\'')
        .remove(b'(')
        .remove(b')');
    utf8_percent_encode(s, SET).to_string()
}
