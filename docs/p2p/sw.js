const APP_BASE_RE = /^(.*?\/p2p\/app)(?:\/|$)/i;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});

let ownerClientId = null;
const pendingHttp = new Map();
const pendingStreams = new Map();

function guessMimeFromPath(pathname, fallback) {
  if (fallback && fallback !== "application/octet-stream") return fallback;
  const clean = (pathname || "").toLowerCase().split("?")[0];
  if (clean.endsWith(".mp4") || clean.endsWith(".m4v")) return "video/mp4";
  if (clean.endsWith(".webm")) return "video/webm";
  if (clean.endsWith(".mkv")) return "video/x-matroska";
  if (clean.endsWith(".mov")) return "video/quicktime";
  if (clean.endsWith(".ogv")) return "video/ogg";
  if (clean.endsWith(".avi")) return "video/x-msvideo";
  if (clean.endsWith(".ts") || clean.endsWith(".m2ts")) return "video/mp2t";
  return fallback || "application/octet-stream";
}

function clearPendingHttp(reqSeq) {
  const entry = pendingHttp.get(reqSeq);
  if (entry && entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  pendingHttp.delete(reqSeq);
}

function clearPendingStream(reqId) {
  const entry = pendingStreams.get(reqId);
  if (entry && entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  pendingStreams.delete(reqId);
}

function sanitizeResponseHeaders(rawHeaders, appPrefix, isHtmlRewrite) {
  const headers = new Headers();
  if (rawHeaders && typeof rawHeaders === "object") {
    for (const [k, v] of Object.entries(rawHeaders)) {
      const lower = k.toLowerCase();
      if (
        lower === "x-frame-options" ||
        lower === "content-encoding" ||
        lower === "transfer-encoding" ||
        lower === "connection" ||
        lower === "keep-alive"
      ) {
        continue;
      }
      if (isHtmlRewrite && lower === "content-length") {
        continue;
      }
      if (lower === "content-security-policy") {
        const cleaned = String(v)
          .replace(/frame-ancestors\s+[^;]*(?:;|$)/gi, "")
          .replace(/;;+/g, ";")
          .replace(/^\s*;|;\s*$/g, "")
          .trim();
        if (cleaned) headers.set("Content-Security-Policy", cleaned);
        continue;
      }
      if (lower === "location") {
        const loc = String(v);
        if (loc.startsWith("/") && !loc.startsWith(appPrefix + "/")) {
          headers.set("Location", appPrefix + loc);
        } else {
          headers.set("Location", loc);
        }
        continue;
      }
      headers.set(k, String(v));
    }
  }
  return headers;
}

function rewriteHtmlPaths(html, appPrefix) {
  const esc = appPrefix.replace(/\$/g, "$$$$");
  return html
    .replace(/\b(src|href|action)="\/(watch\.js|hls\.min\.js|dl\/|dl-entry\/|dl-zip\/|watch\/|auth\/)/gi, `$1="${esc}/$2`)
    .replace(/\b(src|href|action)='\/(watch\.js|hls\.min\.js|dl\/|dl-entry\/|dl-zip\/|watch\/|auth\/)/gi, `$1='${esc}/$2`);
}

function concatUint8Arrays(chunks) {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

async function getOwnerClient(fallbackClientId) {
  if (ownerClientId) {
    const owned = await self.clients.get(ownerClientId);
    if (owned && !owned.url.includes("/p2p/app/")) return owned;
    ownerClientId = null;
  }
  const list = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  for (const c of list) {
    if (c.url && c.url.includes("/p2p/") && !c.url.includes("/p2p/app/")) {
      ownerClientId = c.id;
      return c;
    }
  }
  if (fallbackClientId) {
    const fb = await self.clients.get(fallbackClientId);
    if (fb && !fb.url.includes("/p2p/app/")) return fb;
  }
  return null;
}

self.addEventListener("message", event => {
  const data = event.data;
  if (!data || !data.type) return;

  if (data.type === "SW_OWNER_READY") {
    if (event.source && event.source.id) {
      ownerClientId = event.source.id;
    }
    if (event.ports && event.ports[0]) {
      event.ports[0].postMessage({ ok: true });
    }
    return;
  }

  if (data.type === "SW_CLEANUP") {
    for (const [reqSeq, entry] of pendingHttp.entries()) {
      entry.closed = true;
      if (entry.timer) clearTimeout(entry.timer);
      try {
        if (!entry.resolved) entry.resolve(new Response("Cerrado", { status: 499 }));
        else if (entry.controller) entry.controller.close();
      } catch {}
      pendingHttp.delete(reqSeq);
    }
    for (const [reqId, entry] of pendingStreams.entries()) {
      entry.closed = true;
      if (entry.timer) clearTimeout(entry.timer);
      try {
        if (!entry.resolved) entry.resolve(new Response("Cerrado", { status: 499 }));
        else if (entry.controller) entry.controller.close();
      } catch {}
      pendingStreams.delete(reqId);
    }
    return;
  }

  // ---- HTTP-over-WebRTC Tunnel Messages ----
  if (data.type === "HTTP_RES_HEAD") {
    const entry = pendingHttp.get(data.reqSeq);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.status = Number(data.status) || 200;
    entry.rawHeaders = data.headers || {};
    const ctype = String(entry.rawHeaders["content-type"] || entry.rawHeaders["Content-Type"] || "").toLowerCase();
    entry.bufferHtml = ctype.includes("text/html") && !entry.isHead && entry.status >= 200 && entry.status < 300;
    if (entry.isHead || entry.status === 204 || entry.status === 304) {
      entry.closed = true;
      const headers = sanitizeResponseHeaders(entry.rawHeaders, entry.appPrefix, false);
      clearPendingHttp(data.reqSeq);
      entry.resolve(new Response(null, { status: entry.status, headers }));
      return;
    }
    if (!entry.bufferHtml) {
      const headers = sanitizeResponseHeaders(entry.rawHeaders, entry.appPrefix, false);
      entry.resolve(new Response(entry.stream, { status: entry.status, headers }));
    }
    return;
  }

  if (data.type === "HTTP_RES_CHUNK") {
    const entry = pendingHttp.get(data.reqSeq);
    if (!entry || entry.closed) return;
    try {
      const bytes = data.chunk instanceof Uint8Array ? data.chunk : new Uint8Array(data.chunk);
      if (entry.bufferHtml) {
        entry.htmlChunks.push(bytes);
      } else if (entry.controller) {
        entry.controller.enqueue(bytes);
      }
    } catch {
      entry.closed = true;
      clearPendingHttp(data.reqSeq);
    }
    return;
  }

  if (data.type === "HTTP_RES_END") {
    const entry = pendingHttp.get(data.reqSeq);
    if (!entry) return;
    entry.closed = true;
    if (entry.bufferHtml) {
      const merged = concatUint8Arrays(entry.htmlChunks);
      entry.htmlChunks = [];
      const text = new TextDecoder("utf-8").decode(merged);
      const rewritten = rewriteHtmlPaths(text, entry.appPrefix);
      const headers = sanitizeResponseHeaders(entry.rawHeaders, entry.appPrefix, true);
      clearPendingHttp(data.reqSeq);
      entry.resolve(new Response(rewritten, { status: entry.status, headers }));
      return;
    }
    try { if (entry.controller) entry.controller.close(); } catch {}
    clearPendingHttp(data.reqSeq);
    return;
  }

  if (data.type === "HTTP_RES_ERR") {
    const entry = pendingHttp.get(data.reqSeq);
    if (!entry) return;
    entry.closed = true;
    try {
      if (!entry.resolved) {
        entry.resolve(new Response(data.message || "Error WebRTC", { status: Number(data.status) || 502 }));
      } else if (entry.controller) {
        entry.controller.error(new Error(data.message || "Error WebRTC"));
      }
    } catch {}
    clearPendingHttp(data.reqSeq);
    return;
  }

  // ---- Legacy /__stream/ Range Messages ----
  if (data.type === "RANGE_META") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry) return;
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    const contentLength = Math.max(0, data.end - data.start + 1);
    const headers = {
      "Accept-Ranges": "bytes",
      "Content-Type": guessMimeFromPath(entry.pathname, data.mimeType),
      "Content-Length": String(contentLength),
      "Content-Range": `bytes ${data.start}-${data.end}/${data.total}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    };
    if (entry.isHead) {
      entry.closed = true;
      clearPendingStream(data.reqId);
      entry.resolve(new Response(null, { status: 206, headers }));
      return;
    }
    entry.resolve(new Response(entry.stream, { status: 206, headers }));
  } else if (data.type === "RANGE_CHUNK") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry || entry.closed) return;
    try {
      const bytes = data.chunk instanceof Uint8Array ? data.chunk : new Uint8Array(data.chunk);
      entry.controller.enqueue(bytes);
    } catch {
      entry.closed = true;
      clearPendingStream(data.reqId);
    }
  } else if (data.type === "RANGE_END") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry) return;
    entry.closed = true;
    try { entry.controller.close(); } catch {}
    clearPendingStream(data.reqId);
  } else if (data.type === "RANGE_ERROR") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry) return;
    entry.closed = true;
    try {
      if (!entry.resolved) entry.resolve(new Response(data.message || "Error", { status: 502 }));
      else entry.controller.error(new Error(data.message || "Error"));
    } catch {}
    clearPendingStream(data.reqId);
  }
});

let nextHttpSeq = 1;

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);

  // 1) Full HTTP-over-WebRTC tunnel under /p2p/app/
  const appMatch = APP_BASE_RE.exec(url.pathname);
  if (appMatch) {
    const appPrefix = appMatch[1];
    const upstreamPath = (url.pathname.slice(appPrefix.length) || "/") + url.search;
    const method = event.request.method.toUpperCase();
    const isHead = method === "HEAD";
    const reqSeq = nextHttpSeq++;

    const fwdHeaders = {};
    for (const name of ["range", "content-type", "accept", "if-range", "if-none-match", "if-modified-since"]) {
      const val = event.request.headers.get(name);
      if (val) fwdHeaders[name] = val;
    }

    event.respondWith(
      (async () => {
        const client = await getOwnerClient(event.clientId);
        if (!client) {
          return new Response("Sesión WebRTC no activa. Vuelve a abrir el enlace.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
        }

        let bodyBuffer = null;
        if (method === "POST") {
          try {
            bodyBuffer = await event.request.arrayBuffer();
          } catch {
            bodyBuffer = null;
          }
        }

        return new Promise(resolve => {
          let controllerRef = null;
          let resolved = false;
          const stream = isHead ? null : new ReadableStream({
            start(controller) {
              controllerRef = controller;
            },
            cancel() {
              const entry = pendingHttp.get(reqSeq);
              if (entry) entry.closed = true;
              clearPendingHttp(reqSeq);
              client.postMessage({ type: "SW_HTTP_ABORT", reqSeq });
            }
          });

          const timer = setTimeout(() => {
            const entry = pendingHttp.get(reqSeq);
            if (entry && !entry.resolved) {
              entry.closed = true;
              clearPendingHttp(reqSeq);
              client.postMessage({ type: "SW_HTTP_ABORT", reqSeq });
              entry.resolve(new Response("Timeout esperando respuesta del emisor WebRTC.", { status: 504 }));
            }
          }, 30000);

          pendingHttp.set(reqSeq, {
            stream,
            controller: controllerRef,
            appPrefix,
            isHead,
            timer,
            status: 200,
            rawHeaders: {},
            bufferHtml: false,
            htmlChunks: [],
            closed: false,
            get resolved() { return resolved; },
            resolve(resp) {
              if (resolved) return;
              resolved = true;
              resolve(resp);
            }
          });

          const msg = {
            type: "SW_HTTP_REQ",
            reqSeq,
            method,
            path: upstreamPath,
            headers: fwdHeaders,
            body: bodyBuffer
          };
          if (bodyBuffer && bodyBuffer.byteLength > 0) {
            client.postMessage(msg, [bodyBuffer]);
          } else {
            client.postMessage(msg);
          }
        });
      })()
    );
    return;
  }

  // 2) Legacy /__stream/ fallback
  if (!url.pathname.includes("/__stream/")) return;

  const parts = url.pathname.split("/__stream/")[1]?.split("/") || [];
  const clientId = event.clientId;
  const isHead = event.request.method === "HEAD";
  const reqId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const rangeHeader = event.request.headers.get("range") || "";
  let start = 0;
  let end = 2 * 1024 * 1024 - 1;
  const m = /bytes=(\d*)-(\d*)/i.exec(rangeHeader);
  if (m) {
    start = m[1] ? parseInt(m[1], 10) : 0;
    if (m[2]) {
      end = parseInt(m[2], 10);
    } else {
      const windowSize = start === 0 ? 2 * 1024 * 1024 : 4 * 1024 * 1024;
      end = start + windowSize - 1;
    }
  }
  if (isHead) {
    end = start;
  }

  event.respondWith(
    (async () => {
      const client = await getOwnerClient(clientId);
      if (!client) {
        return new Response("Emisor WebRTC no disponible", { status: 503 });
      }

      return new Promise(resolve => {
        let controllerRef = null;
        let resolved = false;
        const stream = isHead ? null : new ReadableStream({
          start(controller) {
            controllerRef = controller;
          },
          cancel() {
            const entry = pendingStreams.get(reqId);
            if (entry) entry.closed = true;
            clearPendingStream(reqId);
            client.postMessage({ type: "SW_ABORT_RANGE", reqId });
          }
        });

        const timer = setTimeout(() => {
          const entry = pendingStreams.get(reqId);
          if (entry && !entry.resolved) {
            entry.closed = true;
            clearPendingStream(reqId);
            entry.resolve(new Response("Timeout WebRTC", { status: 504 }));
          }
        }, 15000);

        pendingStreams.set(reqId, {
          stream,
          controller: controllerRef,
          pathname: url.pathname,
          isHead,
          timer,
          closed: false,
          get resolved() { return resolved; },
          resolve(resp) {
            if (resolved) return;
            resolved = true;
            resolve(resp);
          }
        });

        client.postMessage({
          type: "SW_RANGE_REQ",
          reqId,
          streamKey: parts[0] || "",
          start,
          end,
          isHead
        });
      });
    })()
  );
});
