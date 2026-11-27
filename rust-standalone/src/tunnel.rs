use std::io::{BufRead, BufReader};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use regex::Regex;

use crate::media::CREATE_NO_WINDOW;
use crate::state::{AppState, TunnelState};

const CLOUDFLARED_WIN_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe";

pub fn find_cloudflared(state: &AppState) -> Option<PathBuf> {
    let mut candidates = vec![
        state.data_dir.join("bin").join("cloudflared.exe"),
    ];
    // Also reuse cloudflared installed by Vencord plugin if present
    if let Ok(appdata) = std::env::var("APPDATA") {
        candidates.push(
            PathBuf::from(appdata)
                .join("discord")
                .join("discordP2P")
                .join("bin")
                .join("cloudflared.exe"),
        );
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("Microsoft")
                .join("WinGet")
                .join("Links")
                .join("cloudflared.exe"),
        );
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        candidates.push(PathBuf::from(profile).join("scoop").join("shims").join("cloudflared.exe"));
    }
    if let Ok(path_env) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_env) {
            candidates.push(dir.join("cloudflared.exe"));
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

pub fn get_tunnel_state(state: &AppState) -> TunnelState {
    let cf = find_cloudflared(state);
    let mut t = state.tunnel.lock().unwrap().clone();
    t.local_port = {
        let p = state.stream_port.load(Ordering::Relaxed);
        if p > 0 { Some(p) } else { None }
    };
    t.cloudflared_installed = cf.is_some();
    t.cloudflared_path = cf.map(|p| p.to_string_lossy().to_string());
    t
}

pub async fn install_cloudflared(state: &Arc<AppState>) -> Result<PathBuf, String> {
    let bin_dir = state.data_dir.join("bin");
    tokio::fs::create_dir_all(&bin_dir)
        .await
        .map_err(|e| format!("No se pudo crear carpeta bin: {}", e))?;

    let dest = bin_dir.join("cloudflared.exe");
    let tmp = bin_dir.join("cloudflared.exe.part");

    let resp = state
        .http_client
        .get(CLOUDFLARED_WIN_URL)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|e| format!("Error descargando cloudflared: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("Error descargando cloudflared (HTTP {})", resp.status().as_u16()));
    }

    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("Error leyendo descarga de cloudflared: {}", e))?;

    tokio::fs::write(&tmp, &bytes)
        .await
        .map_err(|e| format!("Error guardando cloudflared: {}", e))?;

    let _ = tokio::fs::remove_file(&dest).await;
    tokio::fs::rename(&tmp, &dest)
        .await
        .map_err(|e| format!("Error renombrando cloudflared: {}", e))?;

    Ok(dest)
}

pub fn stop_tunnel_sync(state: &AppState) {
    if let Some(mut child) = state.tunnel_child.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let mut t = state.tunnel.lock().unwrap();
    t.running = false;
    t.starting = false;
    t.mode = "stopped".to_string();
    t.public_url = None;
    *state.tunnel_verified_url.lock().unwrap() = None;
}

async fn wait_for_dns_doh(state: &Arc<AppState>, hostname: &str, max_wait: Duration) -> bool {
    let deadline = Instant::now() + max_wait;
    let url = format!("https://1.1.1.1/dns-query?name={}&type=A", hostname);
    while Instant::now() < deadline {
        if let Ok(resp) = state
            .http_client
            .get(&url)
            .header("Accept", "application/dns-json")
            .timeout(Duration::from_secs(3))
            .send()
            .await
        {
            if let Ok(json) = resp.json::<serde_json::Value>().await {
                let status = json.get("Status").and_then(|v| v.as_i64()).unwrap_or(-1);
                let has_ans = json
                    .get("Answer")
                    .and_then(|v| v.as_array())
                    .map(|a| !a.is_empty())
                    .unwrap_or(false);
                if status == 0 && has_ans {
                    return true;
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(450)).await;
    }
    false
}

pub async fn wait_for_url_ready(state: &Arc<AppState>, target_url: &str, max_wait_ms: u64) -> bool {
    let deadline = Instant::now() + Duration::from_millis(max_wait_ms);
    let parsed = match reqwest::Url::parse(target_url) {
        Ok(u) => u,
        Err(_) => return false,
    };

    let host = parsed.host_str().unwrap_or("");
    let is_local = host == "127.0.0.1" || host == "localhost";
    let already_verified = state
        .tunnel_verified_url
        .lock()
        .unwrap()
        .as_deref()
        .map(|u| target_url.starts_with(u))
        .unwrap_or(false);

    if parsed.scheme() == "https" && !is_local && !already_verified {
        wait_for_dns_doh(
            state,
            host,
            Duration::from_millis((max_wait_ms as f64 * 0.55).min(12_000.0) as u64),
        )
        .await;
    }

    while Instant::now() < deadline {
        if let Ok(resp) = state
            .http_client
            .head(target_url)
            .header("Cache-Control", "no-cache")
            .timeout(Duration::from_secs(3))
            .send()
            .await
        {
            let code = resp.status().as_u16();
            if (200..400).contains(&code) {
                let pub_url = state.tunnel.lock().unwrap().public_url.clone();
                if let Some(u) = pub_url {
                    if target_url.starts_with(&u) {
                        *state.tunnel_verified_url.lock().unwrap() = Some(u);
                    }
                }
                return true;
            }
        }
        tokio::time::sleep(Duration::from_millis(450)).await;
    }
    false
}

pub async fn start_quick_tunnel(state: &Arc<AppState>) -> TunnelState {
    let _guard = state.tunnel_start_lock.lock().await;

    // Already running?
    {
        let existing_url = state.tunnel.lock().unwrap().public_url.clone();
        let child_alive = {
            let mut lock = state.tunnel_child.lock().unwrap();
            match lock.as_mut() {
                Some(c) => matches!(c.try_wait(), Ok(None)),
                None => false,
            }
        };
        if child_alive {
            if let Some(ref url) = existing_url {
                let verified = state
                    .tunnel_verified_url
                    .lock()
                    .unwrap()
                    .as_deref()
                    == Some(url.as_str());
                if !verified {
                    let health = format!("{}/health", url);
                    let _ = wait_for_url_ready(state, &health, 20_000).await;
                }
                return get_tunnel_state(state);
            }
        }
    }

    let Some(cf_path) = find_cloudflared(state) else {
        let mut t = state.tunnel.lock().unwrap();
        t.last_error = Some("cloudflared no está instalado todavía.".to_string());
        drop(t);
        return get_tunnel_state(state);
    };

    let port = state.stream_port.load(Ordering::Relaxed);
    if port == 0 {
        let mut t = state.tunnel.lock().unwrap();
        t.last_error = Some("Servidor local no iniciado.".to_string());
        drop(t);
        return get_tunnel_state(state);
    }

    stop_tunnel_sync(state);
    {
        let mut t = state.tunnel.lock().unwrap();
        t.starting = true;
        t.mode = "quick".to_string();
        t.last_error = None;
    }

    let mut child = match Command::new(&cf_path)
        .creation_flags(CREATE_NO_WINDOW)
        .args([
            "tunnel",
            "--no-autoupdate",
            "--url",
            &format!("http://127.0.0.1:{}", port),
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(c) => c,
        Err(e) => {
            let mut t = state.tunnel.lock().unwrap();
            t.starting = false;
            t.mode = "stopped".to_string();
            t.last_error = Some(format!("No se pudo lanzar cloudflared: {}", e));
            drop(t);
            return get_tunnel_state(state);
        }
    };

    let stderr = child.stderr.take();
    let stdout = child.stdout.take();
    *state.tunnel_child.lock().unwrap() = Some(child);

    let (tx, mut rx) = tokio::sync::mpsc::channel::<String>(64);
    if let Some(err_stream) = stderr {
        let tx2 = tx.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(err_stream);
            for line in reader.lines().map_while(Result::ok) {
                let _ = tx2.blocking_send(line);
            }
        });
    }
    if let Some(out_stream) = stdout {
        let tx2 = tx.clone();
        std::thread::spawn(move || {
            let reader = BufReader::new(out_stream);
            for line in reader.lines().map_while(Result::ok) {
                let _ = tx2.blocking_send(line);
            }
        });
    }
    drop(tx);

    let url_re = Regex::new(r"https://[a-z0-9-]+\.trycloudflare\.com\b").unwrap();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(24);
    let mut found_url: Option<String> = None;
    let mut registered = false;

    loop {
        let timeout = deadline.saturating_duration_since(tokio::time::Instant::now());
        if timeout.is_zero() {
            break;
        }
        let wait_dur = if found_url.is_some() {
            timeout.min(Duration::from_secs(5))
        } else {
            timeout
        };
        match tokio::time::timeout(wait_dur, rx.recv()).await {
            Ok(Some(line)) => {
                if found_url.is_none() {
                    if let Some(m) = url_re.find(&line) {
                        found_url = Some(m.as_str().to_string());
                    }
                }
                if line.contains("Registered tunnel connection") {
                    registered = true;
                }
                if found_url.is_some() && registered {
                    break;
                }
            }
            Ok(None) => break,
            Err(_) => {
                if found_url.is_some() {
                    break;
                }
            }
        }
    }

    if let Some(url) = found_url {
        let health = format!("{}/health", url);
        let ready = wait_for_url_ready(state, &health, 20_000).await;
        let mut t = state.tunnel.lock().unwrap();
        t.starting = false;
        t.running = true;
        t.mode = "quick".to_string();
        t.public_url = Some(url.clone());
        t.last_error = if ready {
            None
        } else {
            Some("El túnel se creó pero Cloudflare tarda en propagar DNS.".to_string())
        };
        drop(t);
        if ready {
            *state.tunnel_verified_url.lock().unwrap() = Some(url);
        }
    } else {
        stop_tunnel_sync(state);
        let mut t = state.tunnel.lock().unwrap();
        t.last_error = Some("Timeout esperando URL pública de Cloudflare Tunnel.".to_string());
    }

    get_tunnel_state(state)
}

pub async fn regenerate_quick_tunnel(state: &Arc<AppState>) -> TunnelState {
    stop_tunnel_sync(state);
    start_quick_tunnel(state).await
}
