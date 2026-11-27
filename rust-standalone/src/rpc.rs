use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, WriteFile, OPEN_EXISTING};
use windows_sys::Win32::System::Pipes::PeekNamedPipe;

use crate::state::{
    now_ms, AppState, BrowserRpcState, DiscordIpcStatus, DISCORD_RPC_CLIENT_ID, PROJECT_WEB_URL,
};

const RPC_TTL_MS: u64 = 22_000;
const OP_HANDSHAKE: i32 = 0;
const OP_FRAME: i32 = 1;
const OP_PING: i32 = 3;
const OP_PONG: i32 = 4;

fn is_valid_session_id(s: &str) -> bool {
    (8..=48).contains(&s.len())
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn sanitize_poster_url(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.starts_with("https://image.tmdb.org/") {
        Some(s.chars().take(300).collect())
    } else {
        None
    }
}

pub fn sanitize_tmdb_url(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if s.starts_with("https://www.themoviedb.org/") {
        Some(s.chars().take(220).collect())
    } else {
        None
    }
}

pub fn ingest_rpc_payload(
    state: &AppState,
    body: &serde_json::Value,
    source: &str,
) -> Result<(), String> {
    let session_id = body
        .get("sessionId")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if !is_valid_session_id(session_id) {
        return Err("Invalid sessionId".to_string());
    }

    let now = now_ms();
    let mut guard = state.rpc_state.lock().unwrap();
    if source == "same-origin" {
        if let Some((ref cur, ref src)) = *guard {
            if src == "loopback" && now.saturating_sub(cur.updated_at_ms) < RPC_TTL_MS {
                return Ok(());
            }
        }
    }

    let action = body.get("action").and_then(|v| v.as_str()).unwrap_or("update");
    if action == "clear" {
        if let Some((ref cur, _)) = *guard {
            if cur.session_id == session_id {
                *guard = None;
            }
        }
        return Ok(());
    }

    let title = body
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .chars()
        .take(128)
        .collect::<String>();
    if title.is_empty() {
        return Err("Missing title".to_string());
    }

    let ep_info = body
        .get("epInfo")
        .and_then(|v| v.as_str())
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(96).collect());

    let current_time = body
        .get("currentTime")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite() && *n >= 0.0)
        .unwrap_or(0.0);
    let duration = body
        .get("duration")
        .and_then(|v| v.as_f64())
        .filter(|n| n.is_finite() && *n >= 0.0)
        .unwrap_or(0.0);
    let viewers = body
        .get("viewers")
        .and_then(|v| v.as_u64())
        .unwrap_or(1)
        .clamp(1, 999) as u32;
    let party_members = body
        .get("partyMembers")
        .and_then(|v| v.as_u64())
        .unwrap_or(0)
        .min(999) as u32;

    *guard = Some((
        BrowserRpcState {
            session_id: session_id.to_string(),
            title,
            ep_info,
            poster_url: sanitize_poster_url(body.get("posterUrl").and_then(|v| v.as_str())),
            tmdb_url: sanitize_tmdb_url(body.get("tmdbUrl").and_then(|v| v.as_str())),
            current_time,
            duration,
            paused: body.get("paused").and_then(|v| v.as_bool()).unwrap_or(false),
            party_active: body.get("partyActive").and_then(|v| v.as_bool()).unwrap_or(false),
            party_members,
            viewers,
            updated_at_ms: now,
        },
        source.to_string(),
    ));
    Ok(())
}

pub fn get_active_rpc_state(state: &AppState) -> Option<BrowserRpcState> {
    let mut guard = state.rpc_state.lock().unwrap();
    if let Some((ref cur, _)) = *guard {
        if now_ms().saturating_sub(cur.updated_at_ms) > RPC_TTL_MS {
            *guard = None;
            return None;
        }
        return Some(cur.clone());
    }
    None
}

pub async fn get_host_public_ip(state: &Arc<AppState>) -> Option<String> {
    let mut guard = state.host_public_ip.lock().await;
    if guard.is_some() {
        return guard.clone();
    }
    if let Ok(resp) = state
        .http_client
        .get("https://1.1.1.1/cdn-cgi/trace")
        .timeout(Duration::from_secs(4))
        .send()
        .await
    {
        if let Ok(text) = resp.text().await {
            for line in text.lines() {
                if let Some(ip) = line.strip_prefix("ip=") {
                    let clean = ip.trim().to_string();
                    if !clean.is_empty() {
                        *guard = Some(clean.clone());
                        return Some(clean);
                    }
                }
            }
        }
    }
    None
}

struct DiscordPipe {
    handle: HANDLE,
}

impl DiscordPipe {
    fn connect() -> Option<Self> {
        const GENERIC_READ_FLAG: u32 = 0x80000000;
        const GENERIC_WRITE_FLAG: u32 = 0x40000000;
        for idx in 0..10 {
            let path = format!("\\\\.\\pipe\\discord-ipc-{}", idx);
            let wide: Vec<u16> = OsStr::new(&path).encode_wide().chain(Some(0)).collect();
            let handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    GENERIC_READ_FLAG | GENERIC_WRITE_FLAG,
                    0,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    0,
                    std::ptr::null_mut(),
                )
            };
            if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                return Some(Self { handle });
            }
        }
        None
    }

    fn write_packet(&self, op: i32, payload: &serde_json::Value) -> bool {
        let body = payload.to_string();
        let body_bytes = body.as_bytes();
        let mut buf = Vec::with_capacity(8 + body_bytes.len());
        buf.extend_from_slice(&op.to_le_bytes());
        buf.extend_from_slice(&(body_bytes.len() as i32).to_le_bytes());
        buf.extend_from_slice(body_bytes);

        let mut written: u32 = 0;
        let ok = unsafe {
            WriteFile(
                self.handle,
                buf.as_ptr(),
                buf.len() as u32,
                &mut written,
                std::ptr::null_mut(),
            )
        };
        ok != 0 && written as usize == buf.len()
    }

    fn drain_incoming(&self) -> Result<bool, ()> {
        let mut ready = false;
        loop {
            let mut avail: u32 = 0;
            let peek_ok = unsafe {
                PeekNamedPipe(
                    self.handle,
                    std::ptr::null_mut(),
                    0,
                    std::ptr::null_mut(),
                    &mut avail,
                    std::ptr::null_mut(),
                )
            };
            if peek_ok == 0 {
                return Err(());
            }
            if avail < 8 {
                break;
            }
            let mut hdr = [0u8; 8];
            let mut read_n: u32 = 0;
            if unsafe { ReadFile(self.handle, hdr.as_mut_ptr(), 8, &mut read_n, std::ptr::null_mut()) } == 0
                || read_n != 8
            {
                return Err(());
            }
            let op = i32::from_le_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
            let len = i32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]);
            if !(0..=1_048_576).contains(&len) {
                return Err(());
            }
            let mut body = vec![0u8; len as usize];
            let mut got = 0usize;
            while got < len as usize {
                let mut chunk_read: u32 = 0;
                if unsafe {
                    ReadFile(
                        self.handle,
                        body[got..].as_mut_ptr(),
                        (len as usize - got) as u32,
                        &mut chunk_read,
                        std::ptr::null_mut(),
                    )
                } == 0
                    || chunk_read == 0
                {
                    return Err(());
                }
                got += chunk_read as usize;
            }
            if op == OP_PING {
                let val = serde_json::from_slice(&body).unwrap_or_else(|_| serde_json::json!({}));
                let _ = self.write_packet(OP_PONG, &val);
            } else if op == OP_FRAME {
                if let Ok(msg) = serde_json::from_slice::<serde_json::Value>(&body) {
                    if msg.get("cmd").and_then(|v| v.as_str()) == Some("DISPATCH")
                        && msg.get("evt").and_then(|v| v.as_str()) == Some("READY")
                    {
                        ready = true;
                    }
                }
            }
        }
        Ok(ready)
    }
}

impl Drop for DiscordPipe {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.handle);
        }
    }
}

fn build_state_line(rpc: &BrowserRpcState) -> String {
    let mut parts: Vec<String> = Vec::new();
    if rpc.paused {
        parts.push("⏸ Pausado".to_string());
    }
    if let Some(ref ep) = rpc.ep_info {
        parts.push(ep.clone());
    }
    if rpc.party_active {
        parts.push(format!("Watch Together! • {} viendo", rpc.viewers.max(1)));
    } else if !rpc.paused && rpc.ep_info.is_none() {
        parts.push("Reproduciendo".to_string());
    }
    parts.join(" • ").chars().take(128).collect()
}

pub fn spawn_discord_ipc_thread(state: Arc<AppState>) {
    std::thread::spawn(move || {
        let mut pipe: Option<DiscordPipe> = None;
        let mut handshake_ready = false;
        let mut activity_set = false;
        let mut last_sig = String::new();
        let mut last_start_sec: Option<i64> = None;
        let mut nonce_counter: u64 = 1;

        while !state.shutting_down.load(Ordering::Relaxed) {
            if pipe.is_none() {
                if let Some(p) = DiscordPipe::connect() {
                    let hs = serde_json::json!({ "v": 1, "client_id": DISCORD_RPC_CLIENT_ID });
                    if p.write_packet(OP_HANDSHAKE, &hs) {
                        pipe = Some(p);
                        handshake_ready = false;
                        last_sig.clear();
                        last_start_sec = None;
                    }
                }
            }

            if let Some(ref p) = pipe {
                match p.drain_incoming() {
                    Ok(got_ready) => {
                        if got_ready {
                            handshake_ready = true;
                            last_sig.clear();
                        }
                    }
                    Err(_) => {
                        pipe = None;
                        handshake_ready = false;
                        activity_set = false;
                        *state.rpc_ipc_status.lock().unwrap() = DiscordIpcStatus {
                            connected: false,
                            activity_title: None,
                        };
                        std::thread::sleep(Duration::from_millis(2000));
                        continue;
                    }
                }
            }

            let rpc = get_active_rpc_state(&state);
            if let Some(ref p) = pipe {
                if handshake_ready {
                    if let Some(ref r) = rpc {
                        let now = now_ms();
                        let elapsed = if r.paused {
                            r.current_time
                        } else {
                            r.current_time + (now.saturating_sub(r.updated_at_ms)) as f64 / 1000.0
                        };
                        let start_sec = if !r.paused && r.duration > 0.0 {
                            Some(((now as f64 - elapsed * 1000.0) / 1000.0).floor() as i64)
                        } else {
                            None
                        };
                        let end_sec = start_sec.map(|s| s + r.duration.floor() as i64);

                        let state_line = build_state_line(r);
                        let sig = format!(
                            "{}|{}|{:?}|{:?}|{}|{}|{}",
                            r.title, state_line, r.poster_url, r.tmdb_url, r.paused, r.party_active, r.viewers
                        );
                        let drifted = match (start_sec, last_start_sec) {
                            (Some(a), Some(b)) => (a - b).abs() > 4,
                            (Some(_), None) | (None, Some(_)) => true,
                            _ => false,
                        };

                        if !activity_set || sig != last_sig || drifted {
                            let mut buttons = Vec::new();
                            if let Some(ref tmdb_url) = r.tmdb_url {
                                buttons.push(serde_json::json!({
                                    "label": "Ver información",
                                    "url": tmdb_url
                                }));
                            }
                            buttons.push(serde_json::json!({
                                "label": "DiscordP2P",
                                "url": PROJECT_WEB_URL
                            }));

                            let mut activity = serde_json::json!({
                                "type": 3,
                                "details": r.title,
                                "state": state_line,
                                "assets": {
                                    "large_image": r.poster_url.as_deref().unwrap_or("mpv-icon"),
                                    "large_text": r.title
                                },
                                "buttons": buttons,
                                "instance": true
                            });
                            if let (Some(s), Some(e)) = (start_sec, end_sec) {
                                if e > s {
                                    activity["timestamps"] = serde_json::json!({ "start": s, "end": e });
                                }
                            }

                            nonce_counter += 1;
                            let frame = serde_json::json!({
                                "cmd": "SET_ACTIVITY",
                                "args": { "pid": std::process::id(), "activity": activity },
                                "nonce": format!("dp2p-{}", nonce_counter)
                            });
                            if p.write_packet(OP_FRAME, &frame) {
                                activity_set = true;
                                last_sig = sig;
                                last_start_sec = start_sec;
                                *state.rpc_ipc_status.lock().unwrap() = DiscordIpcStatus {
                                    connected: true,
                                    activity_title: Some(r.title.clone()),
                                };
                            } else {
                                pipe = None;
                                handshake_ready = false;
                                activity_set = false;
                            }
                        }
                    } else {
                        if activity_set {
                            nonce_counter += 1;
                            let clear = serde_json::json!({
                                "cmd": "SET_ACTIVITY",
                                "args": { "pid": std::process::id(), "activity": serde_json::Value::Null },
                                "nonce": format!("dp2p-{}", nonce_counter)
                            });
                            let _ = p.write_packet(OP_FRAME, &clear);
                            activity_set = false;
                            last_sig.clear();
                            last_start_sec = None;
                        }
                        *state.rpc_ipc_status.lock().unwrap() = DiscordIpcStatus {
                            connected: true,
                            activity_title: None,
                        };
                    }
                }
            } else {
                *state.rpc_ipc_status.lock().unwrap() = DiscordIpcStatus {
                    connected: false,
                    activity_title: None,
                };
            }

            std::thread::sleep(Duration::from_millis(1200));
        }

        if let Some(ref p) = pipe {
            if handshake_ready && activity_set {
                let clear = serde_json::json!({
                    "cmd": "SET_ACTIVITY",
                    "args": { "pid": std::process::id(), "activity": serde_json::Value::Null },
                    "nonce": "dp2p-quit"
                });
                let _ = p.write_packet(OP_FRAME, &clear);
            }
        }
    });
}
