use std::collections::HashMap;
use std::io::Write;
use std::net::SocketAddr;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use dashmap::DashMap;
use futures_util::StreamExt;
use iroh::endpoint::{presets, Connection};
use iroh::{Endpoint, EndpointId};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;

const IROH_ALPN: &[u8] = b"discordp2p/http/1";
const MAX_HEADER_JSON: usize = 64 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IrohHttpReq {
    method: String,
    path: String,
    token: String,
    #[serde(default)]
    range: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IrohHttpResp {
    status: u16,
    headers: HashMap<String, String>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Deserialize)]
struct ProxyQuery {
    node: String,
    token: String,
    path: String,
}

struct AppState {
    endpoint: Endpoint,
    node_id: String,
    local_port: u16,
    http_client: reqwest::Client,
    peer_conns: DashMap<String, Connection>,
}

fn is_allowed_path(raw_path: &str, token: &str) -> bool {
    if raw_path.is_empty()
        || token.is_empty()
        || !raw_path.starts_with('/')
        || raw_path.starts_with("//")
        || raw_path.contains('\0')
        || raw_path.contains('\\')
        || raw_path.contains("..")
    {
        return false;
    }
    let path_only = raw_path.split('?').next().unwrap_or(raw_path);
    if path_only.starts_with("/rpc")
        || path_only.starts_with("/api/")
        || path_only == "/api"
        || path_only.starts_with("/p2p-proxy")
        || path_only.starts_with("/remote-stream")
        || path_only.starts_with("/remote-probe")
    {
        return false;
    }
    if path_only == "/health" || path_only == "/watch.js" || path_only == "/hls.min.js" {
        return true;
    }
    let mut parts = path_only.split('/').filter(|s| !s.is_empty());
    let Some(prefix) = parts.next() else {
        return false;
    };
    let Some(seg_token) = parts.next() else {
        return false;
    };
    let allowed_prefix = matches!(
        prefix,
        "watch"
            | "meta"
            | "osubs"
            | "subs"
            | "sub"
            | "preview"
            | "stream"
            | "hls"
            | "dl"
            | "dl-entry"
            | "dl-zip"
            | "room"
            | "stats"
            | "auth"
            | "m3u"
    );
    allowed_prefix && seg_token == token
}

fn is_safe_response_header(name: &str) -> bool {
    matches!(
        name,
        "content-type"
            | "content-length"
            | "content-range"
            | "accept-ranges"
            | "content-disposition"
            | "cache-control"
            | "etag"
            | "last-modified"
    )
}

async fn write_len_json<T: Serialize>(
    send: &mut iroh::endpoint::SendStream,
    val: &T,
) -> Result<(), String> {
    let bytes = serde_json::to_vec(val).map_err(|e| format!("json encode: {e}"))?;
    let len = (bytes.len() as u32).to_le_bytes();
    send.write_all(&len).await.map_err(|e| format!("write len: {e}"))?;
    send.write_all(&bytes).await.map_err(|e| format!("write json: {e}"))?;
    Ok(())
}

async fn read_len_json<T: for<'de> Deserialize<'de>>(
    recv: &mut iroh::endpoint::RecvStream,
) -> Result<T, String> {
    let mut len_buf = [0u8; 4];
    recv.read_exact(&mut len_buf)
        .await
        .map_err(|e| format!("read len: {e}"))?;
    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 || len > MAX_HEADER_JSON {
        return Err(format!("invalid json len: {len}"));
    }
    let mut buf = vec![0u8; len];
    recv.read_exact(&mut buf)
        .await
        .map_err(|e| format!("read json: {e}"))?;
    serde_json::from_slice(&buf).map_err(|e| format!("json decode: {e}"))
}

async fn handle_incoming_conn(state: Arc<AppState>, incoming: iroh::endpoint::Incoming) {
    let Ok(conn) = incoming.await else {
        return;
    };
    loop {
        let Ok((mut send, mut recv)) = conn.accept_bi().await else {
            break;
        };
        let state_c = state.clone();
        tokio::spawn(async move {
            let Ok(req) = read_len_json::<IrohHttpReq>(&mut recv).await else {
                return;
            };
            if !is_allowed_path(&req.path, &req.token) {
                let _ = write_len_json(
                    &mut send,
                    &IrohHttpResp {
                        status: 403,
                        headers: HashMap::new(),
                        error: Some("Ruta no permitida".to_string()),
                    },
                )
                .await;
                let _ = send.finish();
                return;
            }
            let target_url = format!("http://127.0.0.1:{}{}", state_c.local_port, req.path);
            let method = if req.method.eq_ignore_ascii_case("HEAD") {
                reqwest::Method::HEAD
            } else {
                reqwest::Method::GET
            };
            let mut builder = state_c.http_client.request(method, &target_url);
            if let Some(ref rng) = req.range {
                builder = builder.header("range", rng.as_str());
            }
            match builder.send().await {
                Ok(resp) => {
                    let status = resp.status().as_u16();
                    let mut headers = HashMap::new();
                    for (k, v) in resp.headers().iter() {
                        let k_lower = k.as_str().to_ascii_lowercase();
                        if is_safe_response_header(&k_lower) {
                            if let Ok(vs) = v.to_str() {
                                headers.insert(k_lower, vs.to_string());
                            }
                        }
                    }
                    if write_len_json(
                        &mut send,
                        &IrohHttpResp {
                            status,
                            headers,
                            error: None,
                        },
                    )
                    .await
                    .is_err()
                    {
                        return;
                    }
                    if !req.method.eq_ignore_ascii_case("HEAD") {
                        let mut stream = resp.bytes_stream();
                        while let Some(chunk_res) = stream.next().await {
                            match chunk_res {
                                Ok(chunk) => {
                                    if send.write_all(&chunk).await.is_err() {
                                        break;
                                    }
                                }
                                Err(_) => break,
                            }
                        }
                    }
                    let _ = send.finish();
                }
                Err(e) => {
                    let _ = write_len_json(
                        &mut send,
                        &IrohHttpResp {
                            status: 502,
                            headers: HashMap::new(),
                            error: Some(format!("local upstream error: {e}")),
                        },
                    )
                    .await;
                    let _ = send.finish();
                }
            }
        });
    }
}

async fn get_or_connect_peer(state: &AppState, node_str: &str) -> Result<Connection, String> {
    if let Some(existing) = state.peer_conns.get(node_str) {
        if existing.close_reason().is_none() {
            return Ok(existing.clone());
        }
    }
    state.peer_conns.remove(node_str);

    let endpoint_id =
        EndpointId::from_str(node_str.trim()).map_err(|e| format!("NodeId inválido: {e}"))?;
    let conn = tokio::time::timeout(
        Duration::from_secs(10),
        state.endpoint.connect(endpoint_id, IROH_ALPN),
    )
    .await
    .map_err(|_| "Tiempo agotado conectando por Iroh".to_string())?
    .map_err(|e| format!("Error conectando por Iroh: {e}"))?;
    state.peer_conns.insert(node_str.to_string(), conn.clone());
    Ok(conn)
}

async fn handle_status(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    Json(serde_json::json!({
        "ok": true,
        "nodeId": state.node_id,
        "localPort": state.local_port,
        "peers": state.peer_conns.len()
    }))
}

async fn handle_iroh_proxy(
    State(state): State<Arc<AppState>>,
    method: Method,
    req_headers: HeaderMap,
    Query(q): Query<ProxyQuery>,
) -> Response {
    if !is_allowed_path(&q.path, &q.token) {
        return (StatusCode::FORBIDDEN, "Ruta no permitida").into_response();
    }

    let range_hdr = req_headers
        .get("range")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    // Fast path: if target is this own node, proxy directly to local HTTP server
    if q.node.trim() == state.node_id {
        let target_url = format!("http://127.0.0.1:{}{}", state.local_port, q.path);
        let req_method = if method == Method::HEAD {
            reqwest::Method::HEAD
        } else {
            reqwest::Method::GET
        };
        let mut builder = state.http_client.request(req_method, &target_url);
        if let Some(ref rng) = range_hdr {
            builder = builder.header("range", rng.as_str());
        }
        return match builder.send().await {
            Ok(resp) => {
                let status =
                    StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
                let mut builder = Response::builder().status(status);
                for (k, v) in resp.headers().iter() {
                    let k_lower = k.as_str().to_ascii_lowercase();
                    if is_safe_response_header(&k_lower) {
                        if let (Ok(hn), Ok(hv)) = (
                            HeaderName::from_bytes(k_lower.as_bytes()),
                            HeaderValue::from_bytes(v.as_bytes()),
                        ) {
                            builder = builder.header(hn, hv);
                        }
                    }
                }
                builder = builder
                    .header("access-control-allow-origin", "*")
                    .header(
                        "access-control-expose-headers",
                        "Content-Disposition, Content-Length, Content-Range",
                    )
                    .header("x-dp2p-transport", "iroh-local");
                let body = if method == Method::HEAD {
                    Body::empty()
                } else {
                    Body::from_stream(resp.bytes_stream())
                };
                builder.body(body).unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
            }
            Err(e) => (StatusCode::BAD_GATEWAY, format!("Local error: {e}")).into_response(),
        };
    }

    // Remote peer over Iroh QUIC
    let mut attempt = 0;
    let (mut send, mut recv) = loop {
        attempt += 1;
        let conn = match get_or_connect_peer(&state, &q.node).await {
            Ok(c) => c,
            Err(e) => return (StatusCode::BAD_GATEWAY, e).into_response(),
        };
        match conn.open_bi().await {
            Ok(streams) => break streams,
            Err(e) => {
                state.peer_conns.remove(&q.node);
                if attempt >= 2 {
                    return (StatusCode::BAD_GATEWAY, format!("Iroh stream error: {e}"))
                        .into_response();
                }
            }
        }
    };

    let iroh_req = IrohHttpReq {
        method: if method == Method::HEAD {
            "HEAD".to_string()
        } else {
            "GET".to_string()
        },
        path: q.path.clone(),
        token: q.token.clone(),
        range: range_hdr,
    };
    if let Err(e) = write_len_json(&mut send, &iroh_req).await {
        state.peer_conns.remove(&q.node);
        return (StatusCode::BAD_GATEWAY, e).into_response();
    }
    let _ = send.finish();

    let iroh_resp: IrohHttpResp = match read_len_json(&mut recv).await {
        Ok(r) => r,
        Err(e) => {
            state.peer_conns.remove(&q.node);
            return (StatusCode::BAD_GATEWAY, e).into_response();
        }
    };

    let status = StatusCode::from_u16(iroh_resp.status).unwrap_or(StatusCode::BAD_GATEWAY);
    let mut builder = Response::builder().status(status);
    for (k, v) in iroh_resp.headers {
        if is_safe_response_header(&k) {
            if let (Ok(hn), Ok(hv)) = (
                HeaderName::from_bytes(k.as_bytes()),
                HeaderValue::from_str(&v),
            ) {
                builder = builder.header(hn, hv);
            }
        }
    }
    builder = builder
        .header("access-control-allow-origin", "*")
        .header(
            "access-control-expose-headers",
            "Content-Disposition, Content-Length, Content-Range",
        )
        .header("x-dp2p-transport", "iroh-quic");

    if method == Method::HEAD {
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }

    let stream = futures_util::stream::unfold(recv, |mut r| async move {
        let mut buf = vec![0u8; 64 * 1024];
        match r.read(&mut buf).await {
            Ok(Some(n)) if n > 0 => {
                buf.truncate(n);
                Some((Ok::<Vec<u8>, std::io::Error>(buf), r))
            }
            Ok(Some(_)) => Some((Ok(Vec::new()), r)),
            Ok(None) => None,
            Err(e) => Some((Err(std::io::Error::new(std::io::ErrorKind::Other, e)), r)),
        }
    });

    builder
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn parse_local_port() -> u16 {
    let args: Vec<String> = std::env::args().collect();
    for i in 0..args.len() {
        if args[i] == "--local-port" {
            if let Some(v) = args.get(i + 1) {
                if let Ok(p) = v.parse::<u16>() {
                    return p;
                }
            }
        }
    }
    std::env::var("DP2P_LOCAL_PORT")
        .ok()
        .and_then(|v| v.parse::<u16>().ok())
        .unwrap_or(0)
}

#[tokio::main]
async fn main() {
    let local_port = parse_local_port();
    if local_port == 0 {
        eprintln!("Missing --local-port");
        std::process::exit(2);
    }

    // Watch stdin EOF so the helper exits immediately if parent Discord/Electron dies
    tokio::spawn(async move {
        let mut stdin = tokio::io::stdin();
        let mut buf = [0u8; 64];
        loop {
            match stdin.read(&mut buf).await {
                Ok(0) | Err(_) => std::process::exit(0),
                Ok(_) => {}
            }
        }
    });

    let endpoint = match Endpoint::builder(presets::N0)
        .alpns(vec![IROH_ALPN.to_vec()])
        .bind()
        .await
    {
        Ok(ep) => ep,
        Err(e) => {
            eprintln!("iroh bind failed: {e}");
            std::process::exit(1);
        }
    };

    let _ = tokio::time::timeout(Duration::from_secs(4), endpoint.online()).await;
    let node_id = endpoint.id().to_string();

    let http_client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .build()
        .expect("reqwest client");

    let state = Arc::new(AppState {
        endpoint: endpoint.clone(),
        node_id: node_id.clone(),
        local_port,
        http_client,
        peer_conns: DashMap::new(),
    });

    // Accept incoming Iroh QUIC connections
    let accept_state = state.clone();
    tokio::spawn(async move {
        while let Some(incoming) = accept_state.endpoint.accept().await {
            let st = accept_state.clone();
            tokio::spawn(async move {
                handle_incoming_conn(st, incoming).await;
            });
        }
    });

    // Localhost HTTP bridge for DiscordP2P receiver
    let app = Router::new()
        .route("/status", get(handle_status))
        .route("/iroh-stream", get(handle_iroh_proxy).head(handle_iroh_proxy))
        .with_state(state);

    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .expect("bind loopback");
    let bridge_port = listener.local_addr().expect("local addr").port();

    println!(
        "{}",
        serde_json::json!({
            "ready": true,
            "nodeId": node_id,
            "bridgePort": bridge_port
        })
    );
    let _ = std::io::stdout().flush();

    if let Err(e) = axum::serve(listener, app).await {
        eprintln!("bridge server error: {e}");
        std::process::exit(1);
    }
}
