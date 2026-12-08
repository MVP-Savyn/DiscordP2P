use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{ConnectInfo, Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, get, post};
use axum::{Json, Router};
use futures_util::StreamExt;
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::process::Command;
use tokio_util::io::ReaderStream;

use crate::hosts::{
    check_latest_release, download_and_launch_updater, lookup_tmdb_for_filename, upload_to_gofile,
    upload_to_gofile_with_progress, upload_to_litterbox, upload_to_litterbox_with_progress,
};
use crate::media::{
    can_copy_audio_for_mp4, can_copy_video_for_mp4, extract_subtitle_vtt, fetch_opensubtitle_vtt,
    fetch_opensubtitles_for_share, find_media_binary, probe_best_h264_encoder, probe_media_meta,
    video_mux_args, CREATE_NO_WINDOW,
};
use crate::rooms::RoomActionPayload;
use crate::rpc::{get_active_rpc_state, get_host_public_ip, ingest_rpc_payload};
use crate::state::{
    classify_viewer_kind, encode_uri_component, escape_html, format_bytes, generate_token,
    hmac_sha256_hex, infer_mime_type, is_video_filename, normalize_expiry, normalize_provider,
    now_ms, sha256_bytes, AppState, ShareRecord, RPC_BRIDGE_PORT, UI_PORT,
};
use crate::tunnel::{
    get_tunnel_state, install_cloudflared, regenerate_quick_tunnel, start_quick_tunnel,
    wait_for_url_ready,
};
use crate::zip_stream::{
    create_zip_channel_stream, inspect_zip_central_directory, scan_directory_for_zip,
};

const WATCH_PLAYER_JS: &str = include_str!("../assets/watch.js");
const WATCH_HTML_TEMPLATE: &str = include_str!("../assets/watch.html");
const PIN_HTML_TEMPLATE: &str = include_str!("../assets/pin.html");
const DASHBOARD_HTML: &str = include_str!("../assets/dashboard.html");

fn compute_auth_token(state: &AppState, share: &ShareRecord) -> String {
    let msg = format!("{}:{}", share.id, share.pin.as_deref().unwrap_or(""));
    hmac_sha256_hex(state.server_secret.as_bytes(), msg.as_bytes())
}

fn verify_share_auth(
    state: &AppState,
    headers: &HeaderMap,
    query: &HashMap<String, String>,
    share: &ShareRecord,
) -> bool {
    let Some(ref pin) = share.pin else {
        return true;
    };
    if pin.is_empty() {
        return true;
    }
    let expected = compute_auth_token(state, share);
    if let Some(q) = query.get("auth") {
        if q.len() == expected.len() && q.as_bytes().iter().zip(expected.as_bytes()).all(|(a, b)| a == b) {
            return true;
        }
    }
    let cookie_key = format!("dp2p_auth_{}", share.token);
    if let Some(cookie_hdr) = headers.get(header::COOKIE).and_then(|v| v.to_str().ok()) {
        for part in cookie_hdr.split(';') {
            if let Some((k, v)) = part.trim().split_once('=') {
                if k.trim() == cookie_key && v.trim() == expected {
                    return true;
                }
            }
        }
    }
    false
}

fn pin_locked_response(share: &ShareRecord, is_head: bool) -> Response {
    let html = PIN_HTML_TEMPLATE
        .replace("__DP2P_TOKEN__", &escape_html(&share.token))
        .replace("__DP2P_FILENAME__", &escape_html(&share.filename))
        .replace("__DP2P_SIZE__", &escape_html(&format_bytes(share.size)));
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        .header("X-Content-Type-Options", "nosniff")
        .header("X-Frame-Options", "DENY")
        .header(header::CACHE_CONTROL, "no-store")
        .body(if is_head { Body::empty() } else { Body::from(html) })
        .unwrap()
}

fn is_crawler_ua(headers: &HeaderMap) -> bool {
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_lowercase();
    ua.contains("discordbot")
        || ua.contains("slackbot")
        || ua.contains("twitterbot")
        || ua.contains("facebookexternalhit")
        || ua.contains("whatsapp")
        || ua.contains("telegrambot")
        || ua.contains("linkedinbot")
}

fn resolve_request_origin(state: &AppState, headers: &HeaderMap) -> String {
    let host = headers
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim();
    let xfp = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let proto = if xfp.contains("https") || host.ends_with(".trycloudflare.com") {
        "https"
    } else {
        "http"
    };
    if !host.is_empty() && !host.starts_with("127.0.0.1") && !host.starts_with("localhost") {
        return format!("{}://{}", proto, host);
    }
    state
        .tunnel
        .lock()
        .unwrap()
        .public_url
        .clone()
        .unwrap_or_else(|| {
            if host.is_empty() {
                String::new()
            } else {
                format!("{}://{}", proto, host)
            }
        })
}

fn parse_byte_range(header_val: Option<&str>, total_size: u64) -> Result<(u64, u64, bool), ()> {
    let Some(raw) = header_val else {
        return Ok((0, total_size.saturating_sub(1), false));
    };
    let s = raw.trim();
    let rest = s.strip_prefix("bytes=").ok_or(())?;
    let (start_s, end_s) = rest.split_once('-').ok_or(())?;
    if start_s.is_empty() && end_s.is_empty() {
        return Err(());
    }
    let (start, end) = if start_s.is_empty() {
        let suffix: u64 = end_s.parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        (total_size.saturating_sub(suffix), total_size.saturating_sub(1))
    } else {
        let st: u64 = start_s.parse().map_err(|_| ())?;
        let en: u64 = if end_s.is_empty() {
            total_size.saturating_sub(1)
        } else {
            end_s.parse::<u64>().map_err(|_| ())?.min(total_size.saturating_sub(1))
        };
        (st, en)
    };
    if start > end || start >= total_size {
        return Err(());
    }
    Ok((start, end, true))
}

fn crawler_og_response(share: &ShareRecord, is_head: bool) -> Response {
    let title = "Archivo compartido (DiscordP2P)";
    let desc = format!("Tamaño: {} • DiscordP2P", format_bytes(share.size));
    let html = format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{}</title>\
         <meta property=\"og:title\" content=\"{}\">\
         <meta property=\"og:description\" content=\"{}\">\
         <meta name=\"theme-color\" content=\"#5865F2\"></head><body>{}</body></html>",
        escape_html(title),
        escape_html(title),
        escape_html(&desc),
        escape_html(title)
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(if is_head { Body::empty() } else { Body::from(html) })
        .unwrap()
}

struct ActiveTransferGuard {
    state: Arc<AppState>,
    id: String,
}
impl Drop for ActiveTransferGuard {
    fn drop(&mut self) {
        self.state.dec_active_downloader(&self.id);
    }
}

struct ChildKillGuard(Option<tokio::process::Child>);
impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(ref mut c) = self.0 {
            let _ = c.start_kill();
        }
    }
}

// ============================================================
// PUBLIC STREAMING SERVER ROUTES
// ============================================================

async fn handle_health() -> impl IntoResponse {
    Json(serde_json::json!({ "ok": true }))
}

async fn handle_watch_js(Query(query): Query<HashMap<String, String>>, method: Method) -> Response {
    let cc = if query.contains_key("v") {
        "public, max-age=86400, immutable"
    } else {
        "public, max-age=300"
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/javascript; charset=utf-8")
        .header("X-Content-Type-Options", "nosniff")
        .header(header::CACHE_CONTROL, cc)
        .body(if method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(WATCH_PLAYER_JS)
        })
        .unwrap()
}

fn resolve_entry_share_view(share: &ShareRecord, entry_param: Option<&str>) -> Option<ShareRecord> {
    let Some(raw) = entry_param else {
        return Some(share.clone());
    };
    let rel_path = normalize_rel_zip_path(raw)?;
    let folder_str = share.folder_path.as_deref()?;
    let root = Path::new(folder_str);
    let root_name = root.file_name().and_then(|s| s.to_str()).unwrap_or("carpeta");
    let prefix = format!("{}/", root_name);
    let sub_rel = rel_path.strip_prefix(&prefix).unwrap_or(&rel_path);
    let mut abs = root.to_path_buf();
    for seg in sub_rel.split('/') {
        abs.push(seg);
    }
    let canon_root = std::fs::canonicalize(root).ok()?;
    let canon_abs = std::fs::canonicalize(&abs).ok()?;
    if !canon_abs.starts_with(&canon_root) || !canon_abs.is_file() {
        return None;
    }
    let meta = std::fs::metadata(&canon_abs).ok()?;
    let filename = rel_path.rsplit('/').next().unwrap_or("archivo").to_string();
    let mut copy = share.clone();
    copy.id = format!("{}::{}", share.id, rel_path);
    copy.filename = filename.clone();
    copy.size = meta.len();
    copy.mime_type = infer_mime_type(&filename).to_string();
    copy.file_path = Some(canon_abs.to_string_lossy().to_string());
    copy.folder_path = None;
    Some(copy)
}

async fn handle_watch_page(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    if is_crawler_ua(&headers) {
        if let Some(share) = state.get_share_by_token(&token) {
            if share.status == "active" {
                return crawler_og_response(&share, method == Method::HEAD);
            }
        }
    }
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (StatusCode::from_u16(code).unwrap_or(StatusCode::GONE), msg).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return pin_locked_response(&share, method == Method::HEAD);
    }

    let target_share = match resolve_entry_share_view(&share, query.get("entry").map(|s| s.as_str())) {
        Some(s) => s,
        None => return (StatusCode::NOT_FOUND, "Archivo no encontrado.").into_response(),
    };
    let dl_url = format!(
        "/dl/{}/{}",
        encode_uri_component(&share.token),
        encode_uri_component(&target_share.filename)
    );
    let viewer_kind = classify_viewer_kind(&target_share.filename, target_share.folder_path.is_some());
    let html = WATCH_HTML_TEMPLATE
        .replace("__DP2P_TOKEN__", &escape_html(&share.token))
        .replace("__DP2P_FILENAME__", &escape_html(&target_share.filename))
        .replace("__DP2P_SIZE__", &escape_html(&format_bytes(target_share.size)))
        .replace("__DP2P_KIND__", viewer_kind)
        .replace("__DP2P_DL_URL__", &escape_html(&dl_url));

    let csp = format!(
        "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; media-src 'self' blob:; connect-src 'self' http://127.0.0.1:{}; img-src 'self' data: blob: https://image.tmdb.org; frame-src 'self' blob:; object-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        RPC_BRIDGE_PORT
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header("Content-Security-Policy", csp)
        .header("X-Content-Type-Options", "nosniff")
        .header("X-Frame-Options", "DENY")
        .header("Referrer-Policy", "no-referrer")
        .header(header::CACHE_CONTROL, "no-store")
        .body(if method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(html)
        })
        .unwrap()
}

async fn handle_watch_page_named(
    state: State<Arc<AppState>>,
    AxumPath((token, _name)): AxumPath<(String, String)>,
    query: Query<HashMap<String, String>>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    handle_watch_page(state, AxumPath(token), query, method, headers).await
}

async fn handle_auth(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    method: Method,
    body: axum::body::Bytes,
) -> Response {
    if method == Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Methods", "POST, OPTIONS")
            .header("Access-Control-Allow-Headers", "Content-Type")
            .body(Body::empty())
            .unwrap();
    }
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (
                StatusCode::from_u16(code).unwrap_or(StatusCode::GONE),
                Json(serde_json::json!({ "ok": false, "error": msg })),
            )
                .into_response();
        }
    };
    let parsed = serde_json::from_slice::<serde_json::Value>(&body).ok();
    let provided = parsed
        .as_ref()
        .and_then(|v| v.get("pin"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let expected = share.pin.as_deref().unwrap_or("");
    let h_a = sha256_bytes(provided.as_bytes());
    let h_b = sha256_bytes(expected.as_bytes());
    if expected.is_empty() || h_a != h_b {
        return Response::builder()
            .status(StatusCode::UNAUTHORIZED)
            .header(header::CONTENT_TYPE, "application/json")
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from(r#"{"ok":false,"error":"PIN incorrecto"}"#))
            .unwrap();
    }
    let auth_tok = compute_auth_token(&state, &share);
    let cookie = format!(
        "dp2p_auth_{}={}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400",
        share.token,
        encode_uri_component(&auth_tok)
    );
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json")
        .header("Access-Control-Allow-Origin", "*")
        .header(header::SET_COOKIE, cookie)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(serde_json::json!({ "ok": true, "auth": auth_tok }).to_string()))
        .unwrap()
}

async fn handle_download(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    if method == Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            .header("Access-Control-Allow-Headers", "Range, Content-Type")
            .header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
            .body(Body::empty())
            .unwrap();
    }

    if is_crawler_ua(&headers) {
        if let Some(share) = state.get_share_by_token(&token) {
            if share.status == "active" {
                return crawler_og_response(&share, method == Method::HEAD);
            }
        }
    }

    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (StatusCode::from_u16(code).unwrap_or(StatusCode::GONE), msg).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        let accept = headers.get(header::ACCEPT).and_then(|v| v.to_str().ok()).unwrap_or("");
        let is_inline_or_raw = query.get("inline").map(|v| v == "1").unwrap_or(false)
            || query.get("raw").map(|v| v == "1").unwrap_or(false);
        if accept.contains("text/html") && !is_inline_or_raw {
            return pin_locked_response(&share, method == Method::HEAD);
        }
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "PIN required", "locked": true })),
        )
            .into_response();
    }

    let ascii_name: String = share
        .filename
        .chars()
        .map(|c| {
            if c.is_ascii_graphic() || c == ' ' {
                if c == '"' { '\'' } else { c }
            } else {
                '_'
            }
        })
        .collect();
    let encoded_name = encode_uri_component(&share.filename);

    if let Some(ref folder) = share.folder_path {
        let Ok(plan) = scan_directory_for_zip(Path::new(folder)) else {
            return (StatusCode::NOT_FOUND, "La carpeta original ya no existe en disco.").into_response();
        };
        let total_zip = plan.total_zip_bytes;
        let builder = Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/zip")
            .header(header::ACCEPT_RANGES, "none")
            .header(header::CONTENT_LENGTH, total_zip.to_string())
            .header(
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}\"; filename*=UTF-8''{}", ascii_name, encoded_name),
            )
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Expose-Headers", "Content-Length")
            .header(header::CACHE_CONTROL, "no-store")
            .header("X-Content-Type-Options", "nosniff");

        if method == Method::HEAD {
            return builder.body(Body::empty()).unwrap();
        }
        let share_id = share.id.clone();
        state.inc_active_downloader(&share_id, true);
        let rx = create_zip_channel_stream(plan);
        let guard = ActiveTransferGuard {
            state: Arc::clone(&state),
            id: share_id.clone(),
        };
        let state_clone = Arc::clone(&state);
        let strm = futures_util::stream::unfold(rx, |mut r| async move { r.recv().await.map(|item| (item, r)) }).map(move |res| {
            let _keep = &guard;
            if let Ok(ref b) = res {
                state_clone.add_bytes_served(&share_id, b.len() as u64);
            }
            res
        });
        return builder.body(Body::from_stream(strm)).unwrap();
    }

    let Some(ref fp) = share.file_path else {
        return (StatusCode::NOT_FOUND, "Archivo no encontrado.").into_response();
    };
    let Ok(meta) = tokio::fs::metadata(fp).await else {
        return (StatusCode::NOT_FOUND, "El archivo original ya no existe en disco.").into_response();
    };
    let total_size = meta.len();

    let range_hdr = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let (start, end, partial) = match parse_byte_range(range_hdr, total_size) {
        Ok(r) => r,
        Err(_) => {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", total_size))
                .body(Body::empty())
                .unwrap();
        }
    };

    let content_len = if total_size == 0 { 0 } else { end - start + 1 };
    let is_inline = query.get("inline").map(|v| v == "1").unwrap_or(false);
    let is_preview_inline = is_inline
        && (share.mime_type.starts_with("video/")
            || share.mime_type.starts_with("audio/")
            || share.mime_type.starts_with("image/")
            || share.mime_type.starts_with("text/")
            || share.mime_type == "application/pdf");
    let disp_kind = if is_preview_inline { "inline" } else { "attachment" };

    let mut builder = Response::builder()
        .status(if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
        .header(header::CONTENT_TYPE, &share.mime_type)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, content_len.to_string())
        .header(
            header::CONTENT_DISPOSITION,
            format!("{}; filename=\"{}\"; filename*=UTF-8''{}", disp_kind, ascii_name, encoded_name),
        )
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");

    if partial {
        builder = builder.header(
            header::CONTENT_RANGE,
            format!("bytes {}-{}/{}", start, end, total_size),
        );
    }

    if method == Method::HEAD || total_size == 0 {
        return builder.body(Body::empty()).unwrap();
    }

    let Ok(mut file) = tokio::fs::File::open(fp).await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Error abriendo archivo.").into_response();
    };
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Error posicionando archivo.").into_response();
    }

    let share_id = share.id.clone();
    let count_dl = start == 0 && (!is_inline || query.get("download").map(|v| v == "1").unwrap_or(false));
    state.inc_active_downloader(&share_id, count_dl);
    let limited = file.take(content_len);
    let reader_stream = ReaderStream::with_capacity(limited, 256 * 1024);
    let guard = ActiveTransferGuard {
        state: Arc::clone(&state),
        id: share_id.clone(),
    };
    let state_clone = Arc::clone(&state);
    let mapped = reader_stream.map(move |res| {
        let _keep = &guard;
        if let Ok(ref b) = res {
            state_clone.add_bytes_served(&share_id, b.len() as u64);
        }
        res
    });

    builder.body(Body::from_stream(mapped)).unwrap()
}

async fn handle_download_named(
    state: State<Arc<AppState>>,
    AxumPath((token, _name)): AxumPath<(String, String)>,
    query: Query<HashMap<String, String>>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    handle_download(state, AxumPath(token), query, method, headers).await
}

async fn handle_m3u(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let Some(share) = state.get_share_by_token(&token) else {
        return (StatusCode::NOT_FOUND, "Enlace no disponible.").into_response();
    };
    if share.status != "active" {
        return (StatusCode::SERVICE_UNAVAILABLE, "Enlace no disponible.").into_response();
    }

    let origin = resolve_request_origin(&state, &headers);
    let stream_url = format!(
        "{}/dl/{}/{}?inline=1",
        origin,
        share.token,
        encode_uri_component(&share.filename)
    );
    let safe_title = share.filename.replace(['\r', '\n'], " ");
    let body = format!("#EXTM3U\n#EXTINF:-1,{}\n{}\n", safe_title.trim(), stream_url);
    let base = Path::new(&share.filename)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("video");
    let encoded_m3u = encode_uri_component(&format!("{}.m3u", base));

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "audio/x-mpegurl; charset=utf-8")
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"video.m3u\"; filename*=UTF-8''{}", encoded_m3u),
        )
        .header(header::CONTENT_LENGTH, body.len().to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .body(if method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(body)
        })
        .unwrap()
}

async fn handle_m3u_named(
    state: State<Arc<AppState>>,
    AxumPath((token, _name)): AxumPath<(String, String)>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    handle_m3u(state, AxumPath(token), method, headers).await
}

async fn handle_meta(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (
                StatusCode::from_u16(code).unwrap_or(StatusCode::GONE),
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "PIN required", "locked": true })),
        )
            .into_response();
    }
    let Some(share) = resolve_entry_share_view(&share, query.get("entry").map(|s| s.as_str())) else {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Archivo no encontrado" }))).into_response();
    };

    let viewer_kind = classify_viewer_kind(&share.filename, share.folder_path.is_some());
    if viewer_kind != "video" && viewer_kind != "audio" {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .header("Access-Control-Allow-Origin", "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(
                serde_json::json!({
                    "viewerKind": viewer_kind,
                    "duration": 0,
                    "directPlayable": true,
                    "audioTracks": [],
                    "subtitleTracks": [],
                    "chapters": [],
                    "tmdb": null
                })
                .to_string(),
            ))
            .unwrap();
    }

    let fast_mode = query.get("fast").map(|v| v == "1").unwrap_or(false);
    let (meta, tmdb) = if fast_mode {
        (probe_media_meta(&state, &share).await, None)
    } else {
        tokio::join!(
            probe_media_meta(&state, &share),
            async {
                tokio::time::timeout(
                    std::time::Duration::from_millis(900),
                    lookup_tmdb_for_filename(&state, &share.filename),
                )
                .await
                .ok()
                .flatten()
            }
        )
    };

    let auth_qs = if share.has_pin {
        format!("?auth={}", encode_uri_component(&compute_auth_token(&state, &share)))
    } else {
        String::new()
    };

    let json = match meta {
        Some(m) => {
            let subs: Vec<serde_json::Value> = m
                .subtitle_tracks
                .iter()
                .map(|t| {
                    let mut v = serde_json::to_value(t).unwrap();
                    if let Some(obj) = v.as_object_mut() {
                        obj.insert(
                            "url".to_string(),
                            serde_json::json!(format!("/sub/{}/{}.vtt{}", share.token, t.index, auth_qs)),
                        );
                    }
                    v
                })
                .collect();
            let mut val = serde_json::to_value(&m).unwrap();
            if let Some(obj) = val.as_object_mut() {
                obj.insert("viewerKind".to_string(), serde_json::json!(viewer_kind));
                obj.insert("tmdb".to_string(), serde_json::to_value(&tmdb).unwrap());
                obj.insert("subtitleTracks".to_string(), serde_json::Value::Array(subs));
            }
            val
        }
        None => {
            let ext_lower = Path::new(&share.filename)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            let fallback_direct = matches!(ext_lower.as_str(), "mp4" | "m4v" | "webm" | "ogv");
            serde_json::json!({
                "viewerKind": viewer_kind,
                "duration": 0,
                "directPlayable": fallback_direct,
                "audioTracks": [],
                "subtitleTracks": [],
                "chapters": [],
                "tmdb": tmdb
            })
        }
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(json.to_string()))
        .unwrap()
}

async fn handle_stream(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (StatusCode::from_u16(code).unwrap_or(StatusCode::GONE), msg).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return (StatusCode::UNAUTHORIZED, "PIN required").into_response();
    }
    let Some(share) = resolve_entry_share_view(&share, query.get("entry").map(|s| s.as_str())) else {
        return (StatusCode::NOT_FOUND, "Archivo no encontrado.").into_response();
    };
    let Some(ffmpeg) = find_media_binary("ffmpeg") else {
        return (StatusCode::NOT_IMPLEMENTED, "ffmpeg no disponible en el equipo emisor.").into_response();
    };
    let Some(ref fp) = share.file_path else {
        return (StatusCode::NOT_FOUND, "Archivo no encontrado.").into_response();
    };

    let audio_idx: usize = query.get("a").and_then(|v| v.parse().ok()).unwrap_or(0);
    let start_sec: f64 = query
        .get("t")
        .and_then(|v| v.parse().ok())
        .filter(|n: &f64| n.is_finite() && *n >= 0.0)
        .unwrap_or(0.0);
    let compat = query.get("compat").map(|v| v == "1").unwrap_or(false);
    let q_raw = query.get("q").map(|s| s.as_str()).unwrap_or("orig");
    let quality = if matches!(q_raw, "1080p" | "720p" | "480p") { q_raw } else { "orig" };
    let audio_only = query.get("audioOnly").map(|v| v == "1").unwrap_or(false);

    let meta = probe_media_meta(&state, &share).await;
    let vcodec = meta.as_ref().and_then(|m| m.video_codec.as_deref());
    let copy_video = !compat && quality == "orig" && can_copy_video_for_mp4(vcodec);
    let selected_acodec = meta
        .as_ref()
        .and_then(|m| m.audio_tracks.iter().find(|t| t.index == audio_idx))
        .map(|a| a.codec.as_str());
    let copy_audio = can_copy_audio_for_mp4(selected_acodec);

    let mut args: Vec<String> = vec![
        "-hide_banner".into(),
        "-v".into(),
        "error".into(),
        "-fflags".into(),
        "+genpts+discardcorrupt".into(),
        "-probesize".into(),
        "1000000".into(),
        "-analyzeduration".into(),
        "1000000".into(),
    ];
    if start_sec > 0.0 {
        if copy_video && !audio_only {
            args.push("-noaccurate_seek".into());
        }
        args.push("-ss".into());
        args.push(format!("{:.2}", start_sec));
    }
    args.push("-i".into());
    args.push(fp.clone());

    if audio_only {
        args.extend([
            "-vn".into(),
            "-map".into(),
            format!("0:a:{}?", audio_idx),
            "-sn".into(),
            "-dn".into(),
            "-c:a".into(),
            "aac".into(),
            "-ac".into(),
            "2".into(),
            "-ar".into(),
            "48000".into(),
            "-b:a".into(),
            "320k".into(),
            "-af".into(),
            "aresample=async=1:first_pts=0".into(),
        ]);
    } else {
        args.push("-map".into());
        args.push("0:v:0".into());
        args.push("-map".into());
        args.push(format!("0:a:{}?", audio_idx));
        args.push("-sn".into());
        args.push("-dn".into());

        if copy_video {
            for a in video_mux_args(vcodec) {
                args.push(a.to_string());
            }
        } else {
            let q_preset: Option<(u32, &str, &str, &str, &str)> = match quality {
                "480p" => Some((480, "1500k", "1800k", "3000k", "23")),
                "720p" => Some((720, "4M", "4800k", "8M", "21")),
                "1080p" => Some((1080, "8M", "9500k", "16M", "19")),
                _ => None,
            };
            if let Some((h, _, _, _, _)) = q_preset {
                args.push("-vf".into());
                args.push(format!("scale=-2:'trunc(min({},ih)/2)*2'", h));
            }
            let enc = probe_best_h264_encoder(&state).await;
            match enc.as_str() {
                "h264_nvenc" => {
                    args.extend(["-c:v".into(), "h264_nvenc".into(), "-preset".into(), "p4".into()]);
                    if let Some((_, br, max, buf, _)) = q_preset {
                        args.extend(["-rc".into(), "vbr".into(), "-b:v".into(), br.into(), "-maxrate".into(), max.into(), "-bufsize".into(), buf.into()]);
                    } else {
                        args.extend(["-rc".into(), "vbr".into(), "-cq".into(), "18".into()]);
                    }
                    args.extend(["-pix_fmt".into(), "yuv420p".into()]);
                }
                "h264_amf" => {
                    args.extend(["-c:v".into(), "h264_amf".into(), "-quality".into(), "balanced".into()]);
                    if let Some((_, br, max, buf, _)) = q_preset {
                        args.extend(["-rc".into(), "vbr_peak".into(), "-b:v".into(), br.into(), "-maxrate".into(), max.into(), "-bufsize".into(), buf.into()]);
                    } else {
                        args.extend(["-rc".into(), "cqp".into(), "-qp_i".into(), "18".into(), "-qp_p".into(), "18".into()]);
                    }
                    args.extend(["-pix_fmt".into(), "yuv420p".into()]);
                }
                "h264_qsv" => {
                    args.extend(["-c:v".into(), "h264_qsv".into(), "-preset".into(), "faster".into()]);
                    if let Some((_, br, max, buf, _)) = q_preset {
                        args.extend(["-b:v".into(), br.into(), "-maxrate".into(), max.into(), "-bufsize".into(), buf.into()]);
                    } else {
                        args.extend(["-global_quality".into(), "18".into()]);
                    }
                    args.extend(["-pix_fmt".into(), "yuv420p".into()]);
                }
                _ => {
                    let preset = if q_preset.is_some() { "veryfast" } else { "fast" };
                    let crf = q_preset.map(|x| x.4).unwrap_or("17");
                    args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), preset.into(), "-crf".into(), crf.into(), "-pix_fmt".into(), "yuv420p".into()]);
                    if let Some((_, _, max, buf, _)) = q_preset {
                        args.extend(["-maxrate".into(), max.into(), "-bufsize".into(), buf.into()]);
                    }
                }
            }
        }

        if copy_audio {
            args.extend(["-c:a".into(), "copy".into()]);
        } else {
            args.extend([
                "-c:a".into(),
                "aac".into(),
                "-ac".into(),
                "2".into(),
                "-ar".into(),
                "48000".into(),
                "-b:a".into(),
                "256k".into(),
                "-af".into(),
                "aresample=async=1:first_pts=0".into(),
            ]);
        }
    }
    args.extend([
        "-avoid_negative_ts".into(),
        "make_zero".into(),
        "-muxdelay".into(),
        "0".into(),
        "-muxpreload".into(),
        "0".into(),
        "-max_muxing_queue_size".into(),
        "1024".into(),
        "-flush_packets".into(),
        "1".into(),
        "-frag_duration".into(),
        "500000".into(),
        "-movflags".into(),
        "frag_keyframe+empty_moov+default_base_moof".into(),
        "-f".into(),
        "mp4".into(),
        "pipe:1".into(),
    ]);

    let Ok(mut child) = Command::new(ffmpeg)
        .creation_flags(CREATE_NO_WINDOW)
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Error iniciando ffmpeg.").into_response();
    };

    let Some(stdout) = child.stdout.take() else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Error en stdout de ffmpeg.").into_response();
    };

    let kill_guard = ChildKillGuard(Some(child));
    let share_id = share.id.clone();
    let state_clone = Arc::clone(&state);
    let stream = ReaderStream::with_capacity(stdout, 256 * 1024).map(move |res| {
        let _keep = &kill_guard;
        if let Ok(ref b) = res {
            state_clone.add_bytes_served(&share_id, b.len() as u64);
        }
        res
    });

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "video/mp4")
        .header("Access-Control-Allow-Origin", "*")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Accel-Buffering", "no")
        .body(Body::from_stream(stream))
        .unwrap()
}

async fn handle_osubs_list(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err(_) => {
            return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "tracks": [] }))).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "PIN required", "locked": true })),
        )
            .into_response();
    }
    let Some(share) = resolve_entry_share_view(&share, query.get("entry").map(|s| s.as_str())) else {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Archivo no encontrado" }))).into_response();
    };
    let auth_qs = if share.has_pin {
        format!("?auth={}", encode_uri_component(&compute_auth_token(&state, &share)))
    } else {
        String::new()
    };
    let tracks: Vec<serde_json::Value> = fetch_opensubtitles_for_share(&state, &share)
        .await
        .into_iter()
        .map(|mut t| {
            if let Some(ref u) = t.url {
                t.url = Some(format!("{}{}", u, auth_qs));
            }
            serde_json::to_value(t).unwrap()
        })
        .collect();

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(serde_json::json!({ "tracks": tracks }).to_string()))
        .unwrap()
}

async fn handle_subs_list(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err(_) => {
            return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "tracks": [] }))).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "PIN required", "locked": true })),
        )
            .into_response();
    }
    let Some(share) = resolve_entry_share_view(&share, query.get("entry").map(|s| s.as_str())) else {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Archivo no encontrado" }))).into_response();
    };
    let auth_qs = if share.has_pin {
        format!("?auth={}", encode_uri_component(&compute_auth_token(&state, &share)))
    } else {
        String::new()
    };
    let tracks: Vec<serde_json::Value> = probe_media_meta(&state, &share)
        .await
        .map(|m| {
            m.subtitle_tracks
                .iter()
                .map(|t| {
                    let mut v = serde_json::to_value(t).unwrap();
                    if let Some(obj) = v.as_object_mut() {
                        obj.insert(
                            "url".to_string(),
                            serde_json::json!(format!("/sub/{}/{}.vtt{}", share.token, t.index, auth_qs)),
                        );
                    }
                    v
                })
                .collect()
        })
        .unwrap_or_default();

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header("Access-Control-Allow-Origin", "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(serde_json::json!({ "tracks": tracks }).to_string()))
        .unwrap()
}

async fn handle_sub_vtt(
    State(state): State<Arc<AppState>>,
    AxumPath((token, file)): AxumPath<(String, String)>,
    Query(query): Query<HashMap<String, String>>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (StatusCode::from_u16(code).unwrap_or(StatusCode::NOT_FOUND), msg).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return (StatusCode::UNAUTHORIZED, "PIN required").into_response();
    }
    let stem = file.trim_end_matches(".vtt");
    let vtt = if stem.starts_with("os_") {
        fetch_opensubtitle_vtt(&state, &share, stem).await
    } else {
        let Ok(idx) = stem.parse::<usize>() else {
            return (StatusCode::BAD_REQUEST, "Índice inválido.").into_response();
        };
        extract_subtitle_vtt(&state, &share, idx).await
    };
    let Some(vtt) = vtt else {
        return (StatusCode::NOT_FOUND, "No se pudo extraer la pista de subtítulos.").into_response();
    };
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/vtt; charset=utf-8")
        .header(header::CONTENT_LENGTH, vtt.len().to_string())
        .header("Access-Control-Allow-Origin", "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(if method == Method::HEAD {
            Body::empty()
        } else {
            Body::from(vtt)
        })
        .unwrap()
}

fn find_largest_jpeg_sync(file_path: &Path) -> Option<Vec<u8>> {
    use std::io::Read;
    let mut f = std::fs::File::open(file_path).ok()?;
    let len = f.metadata().ok()?.len().min(24 * 1024 * 1024) as usize;
    let mut buf = vec![0u8; len];
    f.read_exact(&mut buf).ok()?;
    let mut best: Option<&[u8]> = None;
    let mut i = 0usize;
    while i + 4 < buf.len() {
        if buf[i] == 0xff && buf[i + 1] == 0xd8 && buf[i + 2] == 0xff {
            let mut j = i + 3;
            while j + 1 < buf.len() {
                if buf[j] == 0xff && buf[j + 1] == 0xd9 {
                    let slice = &buf[i..j + 2];
                    if slice.len() >= 32 * 1024 && best.map(|b| slice.len() > b.len()).unwrap_or(true) {
                        best = Some(slice);
                    }
                    i = j + 2;
                    break;
                }
                j += 1;
            }
            if j + 1 >= buf.len() {
                break;
            }
        } else {
            i += 1;
        }
    }
    best.map(|s| s.to_vec())
}

async fn handle_preview(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Response {
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (StatusCode::from_u16(code).unwrap_or(StatusCode::GONE), msg).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "PIN required", "locked": true })),
        )
            .into_response();
    }
    let Some(share) = resolve_entry_share_view(&share, query.get("entry").map(|s| s.as_str())) else {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Archivo no encontrado" }))).into_response();
    };
    let kind = query.get("kind").map(|s| s.as_str()).unwrap_or("");
    let auth_qs = if share.has_pin {
        format!("&auth={}", encode_uri_component(&compute_auth_token(&state, &share)))
    } else {
        String::new()
    };

    if kind == "zip" {
        let manifests_dir = state.data_dir.join("manifests");
        let _ = std::fs::create_dir_all(&manifests_dir);
        let manifest_path = manifests_dir.join(format!("{}.json", share.id));
        if let Ok(cached_json) = std::fs::read_to_string(&manifest_path) {
            return Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
                .header("Access-Control-Allow-Origin", "*")
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(cached_json))
                .unwrap();
        }
        if let Some(ref folder) = share.folder_path {
            let Ok(plan) = scan_directory_for_zip(Path::new(folder)) else {
                return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Carpeta no disponible" }))).into_response();
            };
            let entries: Vec<serde_json::Value> = plan
                .entries
                .into_iter()
                .take(5000)
                .map(|e| serde_json::json!({ "path": e.rel_path, "size": e.size, "compressedSize": e.size, "isDir": false }))
                .collect();
            let val = serde_json::json!({
                "totalFiles": plan.file_count,
                "totalUncompressed": plan.total_raw_bytes,
                "entries": entries
            });
            let text = val.to_string();
            let _ = std::fs::write(&manifest_path, &text);
            return Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
                .header("Access-Control-Allow-Origin", "*")
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::from(text))
                .unwrap();
        }
        if let Some(ref fp) = share.file_path {
            let fp_c = fp.clone();
            let summary = tokio::task::spawn_blocking(move || inspect_zip_central_directory(Path::new(&fp_c), 5000))
                .await
                .ok()
                .flatten();
            if let Some(s) = summary {
                if let Ok(text) = serde_json::to_string(&s) {
                    let _ = std::fs::write(&manifest_path, &text);
                }
                return (StatusCode::OK, Json(s)).into_response();
            }
        }
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "No se pudo inspeccionar el ZIP" }))).into_response();
    }

    if kind == "posters" {
        let mut video_paths: Vec<String> = Vec::new();
        if let Some(ref folder) = share.folder_path {
            if let Ok(plan) = scan_directory_for_zip(Path::new(folder)) {
                for e in plan.entries.into_iter().take(5000) {
                    if is_video_filename(&e.rel_path) {
                        video_paths.push(e.rel_path);
                    }
                }
            }
        }
        let mut posters = serde_json::Map::new();
        for p in video_paths.into_iter().take(40) {
            let base = p.rsplit('/').next().unwrap_or(&p).to_string();
            let info = lookup_tmdb_for_filename(&state, &base).await;
            posters.insert(
                p,
                serde_json::json!({
                    "title": info.as_ref().map(|i| i.title.clone()).unwrap_or(base),
                    "posterUrl": info.as_ref().and_then(|i| i.poster_url.clone()),
                    "epInfo": info.as_ref().and_then(|i| i.ep_info.clone())
                }),
            );
        }
        return (
            StatusCode::OK,
            Json(serde_json::json!({ "posters": posters })),
        )
            .into_response();
    }

    if kind == "text" {
        let Some(ref fp) = share.file_path else {
            return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Archivo no disponible" }))).into_response();
        };
        let Ok(mut f) = tokio::fs::File::open(fp).await else {
            return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Error abriendo archivo" }))).into_response();
        };
        let max_len: usize = 512 * 1024;
        let to_read = (share.size as usize).min(max_len);
        let mut buf = vec![0u8; to_read];
        let _ = f.read_exact(&mut buf).await;
        let ext = Path::new(&share.filename)
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| format!(".{}", s.to_lowercase()))
            .unwrap_or_default();
        return (
            StatusCode::OK,
            Json(serde_json::json!({
                "content": String::from_utf8_lossy(&buf).to_string(),
                "truncated": share.size > (max_len as u64),
                "totalBytes": share.size,
                "ext": ext
            })),
        )
            .into_response();
    }

    if kind == "image" || kind == "cover" {
        if kind == "image" && classify_viewer_kind(&share.filename, false) == "image" {
            let loc = format!(
                "/dl/{}/{}?inline=1{}",
                share.token,
                encode_uri_component(&share.filename),
                auth_qs
            );
            return Response::builder()
                .status(StatusCode::FOUND)
                .header(header::LOCATION, loc)
                .body(Body::empty())
                .unwrap();
        }
        if kind == "image" && classify_viewer_kind(&share.filename, false) == "raw_image" {
            if let Some(ref fp) = share.file_path {
                let p = Path::new(fp).to_path_buf();
                if let Ok(Some(jpeg)) = tokio::task::spawn_blocking(move || find_largest_jpeg_sync(&p)).await {
                    return Response::builder()
                        .status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "image/jpeg")
                        .header(header::CONTENT_LENGTH, jpeg.len().to_string())
                        .header("Access-Control-Allow-Origin", "*")
                        .body(Body::from(jpeg))
                        .unwrap();
                }
            }
        }
        let Some(ffmpeg) = find_media_binary("ffmpeg") else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let Some(ref fp) = share.file_path else {
            return StatusCode::NOT_FOUND.into_response();
        };
        let args: Vec<&str> = if kind == "cover" {
            vec!["-hide_banner", "-v", "error", "-i", fp.as_str(), "-an", "-map", "0:v:0", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]
        } else {
            vec!["-hide_banner", "-v", "error", "-i", fp.as_str(), "-frames:v", "1", "-q:v", "2", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]
        };
        let Ok(out) = Command::new(ffmpeg)
            .creation_flags(CREATE_NO_WINDOW)
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .await
        else {
            return StatusCode::NOT_FOUND.into_response();
        };
        if !out.status.success() || out.stdout.len() < 64 {
            return StatusCode::NOT_FOUND.into_response();
        }
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "image/jpeg")
            .header(header::CONTENT_LENGTH, out.stdout.len().to_string())
            .header("Access-Control-Allow-Origin", "*")
            .body(Body::from(out.stdout))
            .unwrap();
    }

    (StatusCode::BAD_REQUEST, "Unsupported preview kind").into_response()
}

async fn handle_room(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    method: Method,
    body: axum::body::Bytes,
) -> Response {
    if method == Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            .header("Access-Control-Allow-Headers", "Content-Type")
            .body(Body::empty())
            .unwrap();
    }
    let Some(share) = state.get_share_by_token(&token) else {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Share inactive" }))).into_response();
    };
    if share.status != "active" {
        let code = if share.status == "paused" {
            StatusCode::SERVICE_UNAVAILABLE
        } else {
            StatusCode::NOT_FOUND
        };
        return (code, Json(serde_json::json!({ "error": "Share inactive" }))).into_response();
    }

    let now = now_ms();
    if method == Method::GET {
        let snap = state.rooms.lock().unwrap().snapshot(&token, "", now);
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .header("Access-Control-Allow-Origin", "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(serde_json::to_string(&snap).unwrap()))
            .unwrap();
    }

    let payload: RoomActionPayload = match serde_json::from_slice(&body) {
        Ok(p) => p,
        Err(_) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "Invalid JSON" })))
                .into_response()
        }
    };

    let res = state.rooms.lock().unwrap().handle_action(&token, payload, now);
    match res {
        Ok(val) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .header("Access-Control-Allow-Origin", "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(val.to_string()))
            .unwrap(),
        Err((code, val)) => Response::builder()
            .status(StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_REQUEST))
            .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
            .header("Access-Control-Allow-Origin", "*")
            .header(header::CACHE_CONTROL, "no-store")
            .body(Body::from(val.to_string()))
            .unwrap(),
    }
}

async fn handle_stats(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
) -> Response {
    let Some(share) = state.get_share_by_token(&token) else {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Not found" }))).into_response();
    };
    let now = now_ms();
    let viewers = state.rooms.lock().unwrap().viewer_count(&token, now).max(1);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/json; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(
            serde_json::json!({
                "size": share.size,
                "bytesServed": share.bytes_served,
                "activeDownloaders": share.active_downloaders,
                "viewers": viewers,
                "serverNowMs": now
            })
            .to_string(),
        ))
        .unwrap()
}

async fn handle_same_origin_rpc(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let Some(share) = state.get_share_by_token(&token) else {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Not found" }))).into_response();
    };
    if share.status != "active" {
        return (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "Not found" }))).into_response();
    }

    let cf_ip = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let xff_ip = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let client_ip = cf_ip.or(xff_ip);

    let from_host = match client_ip {
        None => addr.ip().is_loopback(),
        Some(ref ip) => {
            let host_ip = get_host_public_ip(&state).await;
            host_ip.as_deref() == Some(ip.as_str())
        }
    };

    if !from_host {
        return Json(serde_json::json!({ "ok": true, "accepted": false })).into_response();
    }
    let Ok(json_body) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": "Invalid JSON" }))).into_response();
    };
    match ingest_rpc_payload(&state, &json_body, "same-origin") {
        Ok(()) => Json(serde_json::json!({ "ok": true, "accepted": true })).into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": e }))).into_response(),
    }
}

fn normalize_rel_zip_path(raw: &str) -> Option<String> {
    let cleaned = raw.replace('\\', "/");
    let trimmed = cleaned.trim_start_matches('/').trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let parts: Vec<&str> = trimmed.split('/').collect();
    if parts.iter().any(|p| p.is_empty() || *p == "." || *p == "..") {
        return None;
    }
    Some(parts.join("/"))
}

async fn handle_download_entry(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    method: Method,
    headers: HeaderMap,
) -> Response {
    if method == Method::OPTIONS {
        return Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            .header("Access-Control-Allow-Headers", "Range, Content-Type")
            .body(Body::empty())
            .unwrap();
    }
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (StatusCode::from_u16(code).unwrap_or(StatusCode::GONE), msg).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return (StatusCode::UNAUTHORIZED, "PIN required").into_response();
    }
    let Some(rel_path) = query.get("path").and_then(|p| normalize_rel_zip_path(p)) else {
        return (StatusCode::BAD_REQUEST, "Ruta inválida.").into_response();
    };
    let Some(ref folder_str) = share.folder_path else {
        return (StatusCode::NOT_FOUND, "Descarga individual disponible solo para carpetas.").into_response();
    };
    let root = Path::new(folder_str);
    let root_name = root.file_name().and_then(|s| s.to_str()).unwrap_or("carpeta");
    let prefix = format!("{}/", root_name);
    let sub_rel = rel_path.strip_prefix(&prefix).unwrap_or(&rel_path);
    let mut abs = root.to_path_buf();
    for seg in sub_rel.split('/') {
        abs.push(seg);
    }
    let Ok(canon_root) = std::fs::canonicalize(root) else {
        return (StatusCode::NOT_FOUND, "Carpeta no disponible.").into_response();
    };
    let Ok(canon_abs) = std::fs::canonicalize(&abs) else {
        return (StatusCode::NOT_FOUND, "Archivo no encontrado.").into_response();
    };
    if !canon_abs.starts_with(&canon_root) || !canon_abs.is_file() {
        return (StatusCode::FORBIDDEN, "Ruta no permitida.").into_response();
    }
    let Ok(meta) = tokio::fs::metadata(&canon_abs).await else {
        return (StatusCode::NOT_FOUND, "Archivo no encontrado.").into_response();
    };
    let total_size = meta.len();
    let filename = rel_path.rsplit('/').next().unwrap_or("archivo");
    let encoded_name = encode_uri_component(filename);
    let ascii_name: String = filename
        .chars()
        .map(|c| if c.is_ascii() && c != '"' && !c.is_control() { c } else { '_' })
        .collect();
    let mime = infer_mime_type(filename);

    let (start, end, partial) = if total_size == 0 {
        (0, 0, false)
    } else {
        let range_hdr = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
        match parse_byte_range(range_hdr, total_size) {
            Ok(r) => r,
            Err(()) => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{}", total_size))
                    .body(Body::empty())
                    .unwrap();
            }
        }
    };
    let content_len = if total_size == 0 { 0 } else { end - start + 1 };
    let is_inline = query.get("inline").map(|v| v == "1").unwrap_or(false)
        && (mime.starts_with("video/") || mime.starts_with("audio/") || mime.starts_with("image/") || mime.starts_with("text/") || mime == "application/pdf");
    let disp = if is_inline { "inline" } else { "attachment" };
    let mut builder = Response::builder()
        .status(if partial { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, content_len.to_string())
        .header(
            header::CONTENT_DISPOSITION,
            format!("{}; filename=\"{}\"; filename*=UTF-8''{}", disp, ascii_name, encoded_name),
        )
        .header("Access-Control-Allow-Origin", "*")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if partial {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {}-{}/{}", start, end, total_size));
    }
    if method == Method::HEAD || total_size == 0 {
        return builder.body(Body::empty()).unwrap();
    }
    let Ok(mut file) = tokio::fs::File::open(&canon_abs).await else {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Error abriendo archivo.").into_response();
    };
    if start > 0 && file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Error posicionando archivo.").into_response();
    }
    let share_id = share.id.clone();
    state.inc_active_downloader(&share_id, false);
    let limited = file.take(content_len);
    let reader_stream = ReaderStream::with_capacity(limited, 256 * 1024);
    let guard = ActiveTransferGuard { state: Arc::clone(&state), id: share_id.clone() };
    let state_clone = Arc::clone(&state);
    let mapped = reader_stream.map(move |res| {
        let _keep = &guard;
        if let Ok(ref b) = res {
            state_clone.add_bytes_served(&share_id, b.len() as u64);
        }
        res
    });
    builder.body(Body::from_stream(mapped)).unwrap()
}

async fn handle_download_selective_zip(
    State(state): State<Arc<AppState>>,
    AxumPath(token): AxumPath<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let share = match state.check_share_availability(&token) {
        Ok(s) => s,
        Err((code, msg)) => {
            return (StatusCode::from_u16(code).unwrap_or(StatusCode::GONE), msg).into_response();
        }
    };
    if !verify_share_auth(&state, &headers, &query, &share) {
        return (StatusCode::UNAUTHORIZED, "PIN required").into_response();
    }
    let Some(ref folder_str) = share.folder_path else {
        return (StatusCode::NOT_FOUND, "Carpeta no disponible.").into_response();
    };
    let raw_body = String::from_utf8_lossy(&body);
    let mut selected: std::collections::HashSet<String> = std::collections::HashSet::new();
    let json_val: Option<serde_json::Value> = serde_json::from_str(&raw_body).ok().or_else(|| {
        for pair in raw_body.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "paths" {
                    let dec = percent_encoding::percent_decode_str(&v.replace('+', " ")).decode_utf8_lossy().to_string();
                    if let Ok(arr) = serde_json::from_str::<serde_json::Value>(&dec) {
                        return Some(serde_json::json!({ "paths": arr }));
                    }
                }
            }
        }
        None
    });
    if let Some(arr) = json_val.as_ref().and_then(|v| v.get("paths")).and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(p) = item.as_str().and_then(normalize_rel_zip_path) {
                selected.insert(p);
            }
        }
    }
    if selected.is_empty() {
        return (StatusCode::BAD_REQUEST, "Selecciona al menos un archivo.").into_response();
    }
    let Ok(mut plan) = scan_directory_for_zip(Path::new(folder_str)) else {
        return (StatusCode::NOT_FOUND, "Carpeta no disponible.").into_response();
    };
    plan.entries.retain(|e| selected.contains(&e.rel_path));
    if plan.entries.is_empty() {
        return (StatusCode::NOT_FOUND, "Ningún archivo coincide.").into_response();
    }
    let mut total_raw = 0u64;
    let mut std_sum = 22u64;
    let mut need64 = plan.entries.len() >= 65535;
    for e in &plan.entries {
        total_raw = total_raw.saturating_add(e.size);
        if e.size >= 0xffff_ffff { need64 = true; }
        let n = e.rel_bytes.len() as u64;
        std_sum = std_sum.saturating_add(30 + n + e.size + 16 + 46 + n);
    }
    if std_sum >= 0xffff_ffff { need64 = true; }
    plan.is_zip64 = need64;
    plan.total_raw_bytes = total_raw;
    plan.file_count = plan.entries.len();
    plan.total_zip_bytes = if !need64 {
        std_sum
    } else {
        let mut z64 = 56u64 + 20 + 22;
        for e in &plan.entries {
            let n = e.rel_bytes.len() as u64;
            z64 = z64.saturating_add((30 + n + 20) + e.size + 24 + (46 + n + 28));
        }
        z64
    };

    let base_name = share.filename.strip_suffix(".zip").unwrap_or(&share.filename);
    let dl_name = format!("{}-seleccion.zip", base_name);
    let encoded_name = encode_uri_component(&dl_name);
    let ascii_name: String = dl_name
        .chars()
        .map(|c| if c.is_ascii() && c != '"' && !c.is_control() { c } else { '_' })
        .collect();
    let total_len = plan.total_zip_bytes;
    let share_id = share.id.clone();
    state.inc_active_downloader(&share_id, false);
    let rx = create_zip_channel_stream(plan);
    let guard = ActiveTransferGuard { state: Arc::clone(&state), id: share_id.clone() };
    let state_clone = Arc::clone(&state);
    let stream = futures_util::stream::unfold(rx, |mut r| async move { r.recv().await.map(|item| (item, r)) }).map(move |res| {
        let _keep = &guard;
        if let Ok(ref b) = res {
            state_clone.add_bytes_served(&share_id, b.len() as u64);
        }
        res
    });
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "application/zip")
        .header(header::CONTENT_LENGTH, total_len.to_string())
        .header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{}\"; filename*=UTF-8''{}", ascii_name, encoded_name),
        )
        .header("Access-Control-Allow-Origin", "*")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
        .body(Body::from_stream(stream))
        .unwrap()
}

pub async fn start_streaming_server(state: Arc<AppState>) -> u16 {
    let app = Router::new()
        .route("/health", get(handle_health))
        .route("/watch.js", any(handle_watch_js))
        .route("/watch/{token}", any(handle_watch_page))
        .route("/watch/{token}/{*name}", any(handle_watch_page_named))
        .route("/auth/{token}", any(handle_auth))
        .route("/preview/{token}", get(handle_preview))
        .route("/dl/{token}", any(handle_download))
        .route("/dl/{token}/{*name}", any(handle_download_named))
        .route("/dl-entry/{token}", any(handle_download_entry))
        .route("/dl-zip/{token}", post(handle_download_selective_zip))
        .route("/m3u/{token}", any(handle_m3u))
        .route("/m3u/{token}/{*name}", any(handle_m3u_named))
        .route("/meta/{token}", get(handle_meta))
        .route("/stream/{token}", get(handle_stream))
        .route("/osubs/{token}", get(handle_osubs_list))
        .route("/subs/{token}", get(handle_subs_list))
        .route("/sub/{token}/{file}", any(handle_sub_vtt))
        .route("/room/{token}", any(handle_room))
        .route("/stats/{token}", get(handle_stats))
        .route("/rpc-local/{token}", post(handle_same_origin_rpc))
        .with_state(Arc::clone(&state));

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind stream server");
    let port = listener.local_addr().unwrap().port();
    state.stream_port.store(port, Ordering::Relaxed);
    tokio::spawn(async move {
        let _ = axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await;
    });
    port
}

// ============================================================
// LOOPBACK RPC BRIDGE SERVER (127.0.0.1:6489)
// ============================================================

async fn handle_loopback_rpc(
    State(state): State<Arc<AppState>>,
    method: Method,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("*");
    let cors = |b: axum::http::response::Builder| {
        b.header("Access-Control-Allow-Origin", origin)
            .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            .header("Access-Control-Allow-Headers", "Content-Type")
            .header("Access-Control-Allow-Private-Network", "true")
            .header("Vary", "Origin")
            .header(header::CACHE_CONTROL, "no-store")
    };

    if method == Method::OPTIONS {
        return cors(Response::builder().status(StatusCode::NO_CONTENT))
            .body(Body::empty())
            .unwrap();
    }
    if method == Method::GET {
        let active = get_active_rpc_state(&state);
        return cors(Response::builder().status(StatusCode::OK))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "ok": true, "active": active.is_some(), "state": active }).to_string(),
            ))
            .unwrap();
    }
    let Ok(json_body) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return cors(Response::builder().status(StatusCode::BAD_REQUEST))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"error":"Invalid JSON"}"#))
            .unwrap();
    };
    match ingest_rpc_payload(&state, &json_body, "loopback") {
        Ok(()) => cors(Response::builder().status(StatusCode::OK))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"ok":true}"#))
            .unwrap(),
        Err(e) => cors(Response::builder().status(StatusCode::BAD_REQUEST))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::json!({ "error": e }).to_string()))
            .unwrap(),
    }
}

pub async fn start_rpc_bridge_server(state: Arc<AppState>) {
    let app = Router::new()
        .route("/rpc", any(handle_loopback_rpc))
        .with_state(state);
    if let Ok(listener) = tokio::net::TcpListener::bind(("127.0.0.1", RPC_BRIDGE_PORT)).await {
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
    }
}

// ============================================================
// SHARE LOGIC & DASHBOARD UI SERVER (127.0.0.1:17842)
// ============================================================

pub async fn share_disk_paths(
    state: &Arc<AppState>,
    file_paths: Vec<String>,
    provider: &str,
    litterbox_expiry: &str,
) -> Result<Vec<ShareRecord>, String> {
    share_disk_paths_with_security(state, file_paths, provider, litterbox_expiry, None, None, None).await
}

pub async fn share_disk_paths_with_security(
    state: &Arc<AppState>,
    file_paths: Vec<String>,
    provider: &str,
    litterbox_expiry: &str,
    pin: Option<String>,
    max_downloads: Option<u64>,
    ttl_minutes: Option<u64>,
) -> Result<Vec<ShareRecord>, String> {
    let valid: Vec<String> = file_paths
        .into_iter()
        .filter(|fp| Path::new(fp).is_file() || Path::new(fp).is_dir())
        .collect();
    if valid.is_empty() {
        return Ok(Vec::new());
    }

    let prov = normalize_provider(Some(provider), "cloudflare");
    let expiry = normalize_expiry(Some(litterbox_expiry), "24h");
    let clean_pin = pin.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let clean_max_dl = max_downloads.filter(|&n| n > 0);
    let cf_expires_at = ttl_minutes
        .filter(|&m| m > 0)
        .map(|m| now_ms() + m.saturating_mul(60_000));

    let mut tunnel_public_url: Option<String> = None;
    if prov == "cloudflare" {
        let mut t = get_tunnel_state(state);
        if !t.cloudflared_installed {
            install_cloudflared(state).await?;
        }
        t = start_quick_tunnel(state).await;
        if !t.running || t.public_url.is_none() {
            return Err(t.last_error.unwrap_or_else(|| "No se pudo iniciar el Túnel Cloudflare.".to_string()));
        }
        tunnel_public_url = t.public_url;
    }

    let mut records = Vec::new();
    for fp in valid {
        let is_dir = Path::new(&fp).is_dir();
        let (filename, size, mime_type, file_path_opt, folder_path_opt, file_count_opt, sample_files_opt) = if is_dir {
            let plan = scan_directory_for_zip(Path::new(&fp))?;
            (
                plan.zip_filename,
                plan.total_zip_bytes,
                "application/zip".to_string(),
                None,
                Some(fp.clone()),
                Some(plan.file_count),
                Some(plan.sample_files),
            )
        } else {
            let meta = tokio::fs::metadata(&fp)
                .await
                .map_err(|e| format!("Error leyendo archivo: {}", e))?;
            let fname = Path::new(&fp)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("archivo")
                .to_string();
            let mime = infer_mime_type(&fname);
            (fname, meta.len(), mime, Some(fp.clone()), None, None, None)
        };

        if prov == "cloudflare" {
            let token = generate_token(18);
            let viewer_kind = classify_viewer_kind(&filename, is_dir);
            let route = if viewer_kind == "binary" { "dl" } else { "watch" };
            let url = format!(
                "{}/{}/{}/{}",
                tunnel_public_url.as_deref().unwrap_or(""),
                route,
                token,
                encode_uri_component(&filename)
            );
            let rec = state.register_share(ShareRecord {
                id: generate_token(10),
                token,
                filename,
                size,
                mime_type,
                file_path: file_path_opt,
                folder_path: folder_path_opt,
                file_count: file_count_opt,
                sample_files: sample_files_opt,
                provider: "cloudflare".to_string(),
                url: url.clone(),
                created_at: now_ms(),
                expires_at: cf_expires_at,
                pin: clean_pin.clone(),
                has_pin: clean_pin.is_some(),
                max_downloads: clean_max_dl,
                bytes_served: 0,
                downloads_count: 0,
                active_downloaders: 0,
                status: "active".to_string(),
            });
            if is_video_filename(&rec.filename) {
                let st_bg = Arc::clone(state);
                let rec_bg = rec.clone();
                tokio::spawn(async move {
                    let _ = probe_media_meta(&st_bg, &rec_bg).await;
                    let _ = fetch_opensubtitles_for_share(&st_bg, &rec_bg).await;
                });
            }
            let ready = wait_for_url_ready(state, &rec.url, 25_000).await;
            if !ready {
                return Err("El enlace de Cloudflare tardó demasiado en responder. Inténtalo de nuevo.".to_string());
            }
            records.push(rec);
        } else if prov == "litterbox" {
            let (url, expires_at) =
                upload_to_litterbox(state, Path::new(&fp), &filename, size, &expiry).await?;
            let rec = state.register_share(ShareRecord {
                id: generate_token(10),
                token: generate_token(18),
                filename,
                size,
                mime_type,
                file_path: file_path_opt,
                folder_path: folder_path_opt,
                file_count: file_count_opt,
                sample_files: sample_files_opt,
                provider: "litterbox".to_string(),
                url,
                created_at: now_ms(),
                expires_at: Some(expires_at),
                pin: None,
                has_pin: false,
                max_downloads: None,
                bytes_served: 0,
                downloads_count: 0,
                active_downloaders: 0,
                status: "active".to_string(),
            });
            records.push(rec);
        } else {
            let url = upload_to_gofile(state, Path::new(&fp), &filename, size).await?;
            let rec = state.register_share(ShareRecord {
                id: generate_token(10),
                token: generate_token(18),
                filename,
                size,
                mime_type,
                file_path: file_path_opt,
                folder_path: folder_path_opt,
                file_count: file_count_opt,
                sample_files: sample_files_opt,
                provider: "gofile".to_string(),
                url,
                created_at: now_ms(),
                expires_at: None,
                pin: None,
                has_pin: false,
                max_downloads: None,
                bytes_served: 0,
                downloads_count: 0,
                active_downloaders: 0,
                status: "active".to_string(),
            });
            records.push(rec);
        }
    }

    let urls = records
        .iter()
        .map(|r| r.url.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if !urls.is_empty() {
        crate::win_native::copy_to_clipboard(&urls);
    }
    Ok(records)
}

async fn ui_index() -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(DASHBOARD_HTML))
        .unwrap()
}

async fn ui_ping() -> impl IntoResponse {
    Json(serde_json::json!({ "ok": true }))
}

async fn ui_status(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let tunnel = get_tunnel_state(&state);
    let shares = state.list_shares();
    let rpc = state.rpc_ipc_status.lock().unwrap().clone();
    let config = state.config_snapshot();
    let update = state.latest_update.lock().unwrap().clone();
    Json(serde_json::json!({
        "tunnel": tunnel,
        "shares": shares,
        "rpc": rpc,
        "config": config,
        "update": update
    }))
}

async fn ui_config(
    State(state): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let exp = body.get("litterboxExpiry").and_then(|v| v.as_str());
    let prov = body.get("defaultProvider").and_then(|v| v.as_str());
    let updated = state.update_config(exp, prov);
    Json(serde_json::json!({ "ok": true, "config": updated }))
}

async fn ui_copy(Json(body): Json<serde_json::Value>) -> impl IntoResponse {
    if let Some(txt) = body.get("text").and_then(|v| v.as_str()) {
        crate::win_native::copy_to_clipboard(txt);
    }
    Json(serde_json::json!({ "ok": true }))
}

async fn ui_install_cf(State(state): State<Arc<AppState>>) -> Response {
    match install_cloudflared(&state).await {
        Ok(_) => {
            let tunnel = start_quick_tunnel(&state).await;
            Json(serde_json::json!({ "ok": true, "tunnel": tunnel })).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": e }))).into_response(),
    }
}

async fn ui_regen_tunnel(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let tunnel = regenerate_quick_tunnel(&state).await;
    let shares = state.list_shares();
    Json(serde_json::json!({ "ok": true, "tunnel": tunnel, "shares": shares }))
}

async fn ui_share_status(
    State(state): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let id = body.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let status = body.get("status").and_then(|v| v.as_str()).unwrap_or("");
    state.update_share_status(id, status);
    Json(serde_json::json!({ "ok": true }))
}

async fn ui_share_policy(
    State(state): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let id = body.get("id").and_then(|v| v.as_str()).unwrap_or("");
    let exp_opt = if body.get("ttlMinutes").is_some() {
        let m = body.get("ttlMinutes").and_then(|v| v.as_u64()).unwrap_or(0);
        Some(if m > 0 { Some(now_ms() + m.saturating_mul(60_000)) } else { None })
    } else {
        None
    };
    let max_opt = if body.get("maxDownloads").is_some() {
        let n = body.get("maxDownloads").and_then(|v| v.as_u64()).unwrap_or(0);
        Some(if n > 0 { Some(n) } else { None })
    } else {
        None
    };
    let pin_opt = if body.get("pin").is_some() {
        Some(body.get("pin").and_then(|v| v.as_str()).map(String::from))
    } else {
        None
    };
    let updated = state.update_share_policy(id, exp_opt, max_opt, pin_opt);
    Json(serde_json::json!({ "ok": updated.is_some(), "share": updated }))
}

async fn ui_share_paths(
    State(state): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let cfg = state.config_snapshot();
    let paths: Vec<String> = body
        .get("paths")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let prov = body
        .get("provider")
        .and_then(|v| v.as_str())
        .unwrap_or(&cfg.default_provider);
    let exp = body
        .get("expiry")
        .and_then(|v| v.as_str())
        .unwrap_or(&cfg.litterbox_expiry);
    let pin = body.get("pin").and_then(|v| v.as_str()).map(String::from);
    let max_dl = body.get("maxDownloads").and_then(|v| v.as_u64());
    let ttl_min = body.get("ttlMinutes").and_then(|v| v.as_u64());

    match share_disk_paths_with_security(&state, paths, prov, exp, pin, max_dl, ttl_min).await {
        Ok(records) => {
            if !records.is_empty() {
                crate::win_native::show_tray_balloon(
                    "Enlace copiado al portapapeles",
                    "Pégalo en Discord con Ctrl + V",
                );
            }
            Json(serde_json::json!({ "ok": true, "records": records })).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": e }))).into_response(),
    }
}

async fn ui_pick_and_share(
    State(state): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let cfg = state.config_snapshot();
    let prov = body
        .get("provider")
        .and_then(|v| v.as_str())
        .unwrap_or(&cfg.default_provider)
        .to_string();
    let exp = body
        .get("expiry")
        .and_then(|v| v.as_str())
        .unwrap_or(&cfg.litterbox_expiry)
        .to_string();
    let pin = body.get("pin").and_then(|v| v.as_str()).map(String::from);
    let max_dl = body.get("maxDownloads").and_then(|v| v.as_u64());
    let ttl_min = body.get("ttlMinutes").and_then(|v| v.as_u64());

    let files = tokio::task::spawn_blocking(crate::win_native::pick_files_native)
        .await
        .unwrap_or_default();
    if files.is_empty() {
        return Json(serde_json::json!({ "ok": true, "canceled": true, "records": [] })).into_response();
    }
    match share_disk_paths_with_security(&state, files, &prov, &exp, pin, max_dl, ttl_min).await {
        Ok(records) => Json(serde_json::json!({ "ok": true, "records": records })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": e }))).into_response(),
    }
}

async fn ui_pick_folder_and_share(
    State(state): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let cfg = state.config_snapshot();
    let prov = body
        .get("provider")
        .and_then(|v| v.as_str())
        .unwrap_or(&cfg.default_provider)
        .to_string();
    let exp = body
        .get("expiry")
        .and_then(|v| v.as_str())
        .unwrap_or(&cfg.litterbox_expiry)
        .to_string();
    let pin = body.get("pin").and_then(|v| v.as_str()).map(String::from);
    let max_dl = body.get("maxDownloads").and_then(|v| v.as_u64());
    let ttl_min = body.get("ttlMinutes").and_then(|v| v.as_u64());

    let folder = tokio::task::spawn_blocking(crate::win_native::pick_folder_native)
        .await
        .ok()
        .flatten();
    let Some(folder_path) = folder else {
        return Json(serde_json::json!({ "ok": true, "canceled": true, "records": [] })).into_response();
    };
    match share_disk_paths_with_security(&state, vec![folder_path], &prov, &exp, pin, max_dl, ttl_min).await {
        Ok(records) => Json(serde_json::json!({ "ok": true, "records": records })).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, Json(serde_json::json!({ "error": e }))).into_response(),
    }
}

async fn ui_upload(
    State(state): State<Arc<AppState>>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let task_id = body
        .get("taskId")
        .and_then(|v| v.as_str())
        .map(String::from)
        .unwrap_or_else(|| generate_token(12));
    let provider = body
        .get("provider")
        .and_then(|v| v.as_str())
        .unwrap_or("litterbox");
    let expiry = body
        .get("expiry")
        .and_then(|v| v.as_str())
        .unwrap_or("24h");
    let src_path_str = body
        .get("folderPath")
        .or_else(|| body.get("filePath"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if src_path_str.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Falta filePath o folderPath" })),
        )
            .into_response();
    }
    let src_path = Path::new(src_path_str);
    if !src_path.exists() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "El archivo o carpeta ya no existe en disco." })),
        )
            .into_response();
    }
    let filename = body
        .get("filename")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
        .unwrap_or_else(|| {
            src_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("archivo")
                .to_string()
        });
    let size = tokio::fs::metadata(src_path).await.map(|m| m.len()).unwrap_or(0);

    let (cancel_tx, cancel_rx) = tokio::sync::oneshot::channel::<()>();
    state
        .upload_cancels
        .lock()
        .unwrap()
        .insert(task_id.clone(), cancel_tx);

    let upload_fut = async {
        if provider == "litterbox" {
            let (url, exp_at) = upload_to_litterbox_with_progress(
                &state,
                src_path,
                &filename,
                size,
                expiry,
                Some(&task_id),
            )
            .await?;
            Ok::<(String, Option<u64>), String>((url, Some(exp_at)))
        } else {
            let url = upload_to_gofile_with_progress(
                &state,
                src_path,
                &filename,
                size,
                Some(&task_id),
            )
            .await?;
            Ok((url, None))
        }
    };

    let result = tokio::select! {
        res = upload_fut => res,
        _ = cancel_rx => Err("Subida cancelada por el usuario.".to_string()),
    };

    state.upload_cancels.lock().unwrap().remove(&task_id);

    match result {
        Ok((url, expires_at)) => Json(serde_json::json!({
            "ok": true,
            "url": url,
            "expiresAt": expires_at
        }))
        .into_response(),
        Err(e) => {
            state.set_upload_progress(crate::state::UploadProgressRecord {
                task_id: task_id.clone(),
                provider: provider.to_string(),
                filename,
                loaded: 0,
                total: size,
                speed_bps: 0,
                stage: "error".to_string(),
                url: None,
                error: Some(e.clone()),
            });
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": e })),
            )
                .into_response()
        }
    }
}

async fn ui_upload_progress(
    State(state): State<Arc<AppState>>,
    AxumPath(task_id): AxumPath<String>,
) -> Response {
    match state.get_upload_progress(&task_id) {
        Some(rec) => Json(rec).into_response(),
        None => (StatusCode::NOT_FOUND, Json(serde_json::json!({ "error": "not found" }))).into_response(),
    }
}

async fn ui_upload_cancel(
    State(state): State<Arc<AppState>>,
    AxumPath(task_id): AxumPath<String>,
) -> impl IntoResponse {
    let tx = state.upload_cancels.lock().unwrap().remove(&task_id);
    if let Some(sender) = tx {
        let _ = sender.send(());
        Json(serde_json::json!({ "ok": true }))
    } else {
        Json(serde_json::json!({ "ok": false }))
    }
}

async fn ui_run_update(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    let existing = state.latest_update.lock().unwrap().clone();
    let info = match existing {
        Some(i) => i,
        None => check_latest_release(&state).await,
    };
    let (launched, path) =
        download_and_launch_updater(&state, &info.installer_url, &info.release_url).await;
    Json(serde_json::json!({ "ok": true, "launched": launched, "path": path }))
}

pub async fn start_dashboard_server(state: Arc<AppState>) -> Result<(), String> {
    let app = Router::new()
        .route("/", get(ui_index))
        .route("/app", get(ui_index))
        .route("/api/ping", get(ui_ping))
        .route("/api/status", get(ui_status))
        .route("/api/config", post(ui_config))
        .route("/api/copy", post(ui_copy))
        .route("/api/install-cf", post(ui_install_cf))
        .route("/api/tunnel/regen", post(ui_regen_tunnel))
        .route("/api/share/status", post(ui_share_status))
        .route("/api/share/policy", post(ui_share_policy))
        .route("/api/share-paths", post(ui_share_paths))
        .route("/api/pick-and-share", post(ui_pick_and_share))
        .route("/api/pick-folder-and-share", post(ui_pick_folder_and_share))
        .route("/api/upload", post(ui_upload))
        .route("/api/upload/{task_id}", get(ui_upload_progress))
        .route("/api/upload/{task_id}/cancel", post(ui_upload_cancel))
        .route("/api/update/run", post(ui_run_update))
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", UI_PORT))
        .await
        .map_err(|e| e.to_string())?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(())
}
