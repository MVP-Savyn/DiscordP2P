use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use rand::Rng;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex as AsyncMutex;

pub const APP_VERSION: &str = "2.7.0";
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_files: Option<Vec<String>>,
    pub provider: String,
    pub url: String,
    pub created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    #[serde(skip_serializing)]
    pub pin: Option<String>,
    #[serde(default)]
    pub has_pin: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_downloads: Option<u64>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub imdb_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub season: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episode: Option<u32>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadProgressRecord {
    pub task_id: String,
    pub provider: String,
    pub filename: String,
    pub loaded: u64,
    pub total: u64,
    pub speed_bps: u64,
    pub stage: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub struct AppState {
    pub http_client: reqwest::Client,
    pub data_dir: PathBuf,
    pub stream_port: AtomicU16,
    pub config: Mutex<StandaloneConfig>,
    pub shares_by_id: Mutex<HashMap<String, ShareRecord>>,
    pub shares_by_token: Mutex<HashMap<String, String>>,
    pub uploads: Mutex<HashMap<String, UploadProgressRecord>>,
    pub upload_cancels: Mutex<HashMap<String, tokio::sync::oneshot::Sender<()>>>,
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
    pub open_subs_cache: AsyncMutex<HashMap<String, Vec<crate::media::SubtitleTrackMeta>>>,
    pub open_sub_urls: AsyncMutex<HashMap<String, HashMap<String, String>>>,
    pub open_sub_vtt_cache: AsyncMutex<HashMap<String, Vec<u8>>>,
    pub encoder_cache: AsyncMutex<Option<String>>,
    pub server_secret: String,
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
            uploads: Mutex::new(HashMap::new()),
            upload_cancels: Mutex::new(HashMap::new()),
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
            open_subs_cache: AsyncMutex::new(HashMap::new()),
            open_sub_urls: AsyncMutex::new(HashMap::new()),
            open_sub_vtt_cache: AsyncMutex::new(HashMap::new()),
            encoder_cache: AsyncMutex::new(None),
            server_secret: generate_token(24),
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

    pub fn set_upload_progress(&self, rec: UploadProgressRecord) {
        self.uploads.lock().unwrap().insert(rec.task_id.clone(), rec);
    }

    pub fn get_upload_progress(&self, task_id: &str) -> Option<UploadProgressRecord> {
        self.uploads.lock().unwrap().get(task_id).cloned()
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

    pub fn register_share(&self, mut record: ShareRecord) -> ShareRecord {
        record.has_pin = record.pin.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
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
        let mut rec = self.shares_by_id.lock().unwrap().get(&id).cloned()?;
        rec.has_pin = rec.pin.as_deref().map(|s| !s.is_empty()).unwrap_or(false);
        Some(rec)
    }

    pub fn check_share_availability(&self, token: &str) -> Result<ShareRecord, (u16, &'static str)> {
        let Some(share) = self.get_share_by_token(token) else {
            return Err((404, "Este archivo ya no está compartido."));
        };
        if let Some(exp) = share.expires_at {
            if now_ms() > exp {
                self.update_share_status(&share.id, "revoked");
                return Err((410, "Este enlace ha caducado."));
            }
        }
        if share.status == "paused" {
            return Err((503, "El envío de este archivo está pausado temporalmente por el emisor."));
        }
        if share.status != "active" {
            return Err((410, "Este enlace ha sido revocado."));
        }
        if let Some(max_dl) = share.max_downloads {
            if max_dl > 0 && share.downloads_count >= max_dl && share.active_downloaders == 0 {
                self.update_share_status(&share.id, "revoked");
                return Err((410, "Este enlace alcanzó su límite de descargas."));
            }
        }
        Ok(share)
    }

    pub fn list_shares(&self) -> Vec<ShareRecord> {
        let now = now_ms();
        let expired_ids: Vec<String> = self
            .shares_by_id
            .lock()
            .unwrap()
            .values()
            .filter_map(|s| {
                s.expires_at
                    .filter(|&e| now > e && s.status != "revoked")
                    .map(|_| s.id.clone())
            })
            .collect();
        for eid in expired_ids {
            self.update_share_status(&eid, "revoked");
        }
        let mut list: Vec<ShareRecord> = self
            .shares_by_id
            .lock()
            .unwrap()
            .values()
            .cloned()
            .map(|mut s| {
                s.has_pin = s.pin.as_deref().map(|p| !p.is_empty()).unwrap_or(false);
                s
            })
            .collect();
        list.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        list
    }

    pub fn update_share_policy(
        &self,
        id: &str,
        expires_at: Option<Option<u64>>,
        max_downloads: Option<Option<u64>>,
        pin: Option<Option<String>>,
    ) -> Option<ShareRecord> {
        let updated = {
            let mut by_id = self.shares_by_id.lock().unwrap();
            let rec = by_id.get_mut(id)?;
            if let Some(exp_opt) = expires_at {
                rec.expires_at = exp_opt.filter(|&t| t > now_ms());
            }
            if let Some(max_opt) = max_downloads {
                rec.max_downloads = max_opt.filter(|&n| n > 0);
            }
            if let Some(pin_opt) = pin {
                let clean = pin_opt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
                rec.pin = clean;
                rec.has_pin = rec.pin.is_some();
            }
            rec.clone()
        };
        self.save_persisted_shares();
        Some(updated)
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
        let should_burn = {
            let mut by_id = self.shares_by_id.lock().unwrap();
            if let Some(rec) = by_id.get_mut(id) {
                rec.active_downloaders = rec.active_downloaders.saturating_sub(1);
                matches!(rec.max_downloads, Some(m) if m > 0 && rec.downloads_count >= m && rec.active_downloaders == 0)
            } else {
                false
            }
        };
        if should_burn {
            self.update_share_status(id, "revoked");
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
    matches!(ext.as_str(), "mp4" | "webm" | "mov" | "m4v" | "mkv" | "ogv" | "avi" | "ts" | "m2ts")
}

pub fn classify_viewer_kind(filename: &str, is_folder_zip: bool) -> &'static str {
    let ext = Path::new(filename)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if is_folder_zip || ext == "zip" {
        return "zip";
    }
    match ext.as_str() {
        "mp4" | "webm" | "mov" | "m4v" | "mkv" | "ogv" | "avi" | "ts" | "m2ts" => "video",
        "flac" | "wav" | "mp3" | "ogg" | "opus" | "m4a" | "aac" | "alac" | "aiff" | "wma" => "audio",
        "cr2" | "cr3" | "nef" | "arw" | "dng" | "orf" | "rw2" | "raf" | "pef" | "srw" | "heic" | "heif" | "tif" | "tiff" => "raw_image",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "svg" | "bmp" | "ico" => "image",
        "pdf" => "pdf",
        "txt" | "md" | "json" | "js" | "jsx" | "tsx" | "py" | "rs" | "go" | "c" | "cpp" | "h" | "cs" | "java" | "html" | "css" | "scss" | "xml" | "yaml" | "yml" | "toml" | "ini" | "cfg" | "conf" | "log" | "sh" | "ps1" | "bat" | "sql" | "csv" | "srt" | "vtt" => "code",
        _ => "binary",
    }
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (data.len() as u64) * 8;
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for i in 0..8 {
        out[i * 4..i * 4 + 4].copy_from_slice(&h[i].to_be_bytes());
    }
    out
}

pub fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    let k_block = if key.len() > 64 {
        let d = sha256_bytes(key);
        let mut arr = [0u8; 64];
        arr[..32].copy_from_slice(&d);
        arr
    } else {
        let mut arr = [0u8; 64];
        arr[..key.len()].copy_from_slice(key);
        arr
    };
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k_block[i];
        opad[i] ^= k_block[i];
    }
    let mut inner = Vec::with_capacity(64 + msg.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(msg);
    let inner_hash = sha256_bytes(&inner);

    let mut outer = Vec::with_capacity(96);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&inner_hash);
    let mac = sha256_bytes(&outer);
    mac.iter().map(|b| format!("{:02x}", b)).collect()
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
        "ts" | "m2ts" => "video/mp2t",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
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
