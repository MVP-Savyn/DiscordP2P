#![windows_subsystem = "windows"]

mod hosts;
mod media;
mod rooms;
mod rpc;
mod server;
mod state;
mod tunnel;
mod win_native;
mod zip_stream;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use state::{AppState, UI_PORT};

async fn try_forward_to_existing(client: &reqwest::Client, cli_paths: &[String]) -> bool {
    let base = format!("http://127.0.0.1:{}", UI_PORT);
    if cli_paths.is_empty() {
        return client
            .get(format!("{}/api/ping", base))
            .timeout(Duration::from_millis(1200))
            .send()
            .await
            .map(|r| r.status().is_success())
            .unwrap_or(false);
    }
    client
        .post(format!("{}/api/share-paths", base))
        .json(&serde_json::json!({ "paths": cli_paths }))
        .timeout(Duration::from_secs(35))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let is_daemon = args.iter().any(|a| a == "--daemon");
    let no_open = is_daemon || args.iter().any(|a| a == "--no-open" || a == "--silent");
    let cli_paths: Vec<String> = args
        .iter()
        .filter(|a| !a.starts_with('-') && (Path::new(a.as_str()).is_file() || Path::new(a.as_str()).is_dir()))
        .cloned()
        .collect();

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");

    let state = AppState::new();

    // If another instance is already running in the tray, forward files or open panel and exit
    let forwarded = rt.block_on(try_forward_to_existing(&state.http_client, &cli_paths));
    if forwarded {
        if cli_paths.is_empty() && !no_open {
            win_native::open_url(&format!("http://127.0.0.1:{}/", UI_PORT));
        }
        return;
    }

    rt.block_on(async {
        server::start_streaming_server(Arc::clone(&state)).await;
        server::start_rpc_bridge_server(Arc::clone(&state)).await;
        let _ = server::start_dashboard_server(Arc::clone(&state)).await;
    });

    // Start native Windows Named Pipe Discord IPC Rich Presence loop
    rpc::spawn_discord_ipc_thread(Arc::clone(&state));

    // Background warmup: Cloudflare Tunnel (if installed) + GitHub Releases update check
    {
        let st = Arc::clone(&state);
        rt.spawn(async move {
            let t = tunnel::get_tunnel_state(&st);
            if t.cloudflared_installed && !t.running {
                let _ = tunnel::start_quick_tunnel(&st).await;
            }
        });
    }
    {
        let st = Arc::clone(&state);
        rt.spawn(async move {
            let info = hosts::check_latest_release(&st).await;
            if info.has_update {
                win_native::show_tray_balloon(
                    "Actualización de DiscordP2P disponible",
                    &format!("Nueva versión v{} lista en el panel de control.", info.latest_version),
                );
            }
        });
    }

    // Share CLI-passed files (e.g. from Windows Explorer right-click menu)
    if !cli_paths.is_empty() {
        let st = Arc::clone(&state);
        let paths = cli_paths.clone();
        rt.spawn(async move {
            let cfg = st.config_snapshot();
            win_native::show_tray_balloon("DiscordP2P", "Preparando enlace y verificando acceso...");
            match server::share_disk_paths(&st, paths, &cfg.default_provider, &cfg.litterbox_expiry).await {
                Ok(recs) if !recs.is_empty() => {
                    win_native::show_tray_balloon(
                        "Enlace copiado al portapapeles",
                        "Pégalo en Discord con Ctrl + V",
                    );
                }
                Err(e) => {
                    win_native::show_tray_balloon("Error en DiscordP2P", &e);
                }
                _ => {}
            }
        });
    } else if !no_open {
        win_native::open_url(&format!("http://127.0.0.1:{}/", UI_PORT));
    }

    if is_daemon {
        rt.block_on(std::future::pending::<()>());
        return;
    }

    // Run native Win32 System Tray loop on main thread (zero console window!)
    win_native::run_tray_loop(Arc::clone(&state), rt.handle().clone());

    // Clean shutdown
    tunnel::stop_tunnel_sync(&state);
}
