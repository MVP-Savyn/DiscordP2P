self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});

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

function clearPending(reqId) {
  const entry = pendingStreams.get(reqId);
  if (entry && entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  pendingStreams.delete(reqId);
}

self.addEventListener("message", event => {
  const data = event.data;
  if (!data || !data.type) return;

  if (data.type === "SW_CLEANUP") {
    for (const [reqId, entry] of pendingStreams.entries()) {
      entry.closed = true;
      if (entry.timer) clearTimeout(entry.timer);
      try {
        if (!entry.resolved) entry.resolve(new Response("Cerrado", { status: 499 }));
        else entry.controller.close();
      } catch {}
      pendingStreams.delete(reqId);
    }
    return;
  }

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
      clearPending(data.reqId);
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
      clearPending(data.reqId);
    }
  } else if (data.type === "RANGE_END") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry) return;
    entry.closed = true;
    try { entry.controller.close(); } catch {}
    clearPending(data.reqId);
  } else if (data.type === "RANGE_ERROR") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry) return;
    entry.closed = true;
    try {
      if (!entry.resolved) entry.resolve(new Response(data.message || "Error", { status: 502 }));
      else entry.controller.error(new Error(data.message || "Error"));
    } catch {}
    clearPending(data.reqId);
  }
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (!url.pathname.includes("/__stream/")) return;

  const parts = url.pathname.split("/__stream/")[1]?.split("/") || [];
  const clientId = event.clientId;
  const isHead = event.request.method === "HEAD";
  const reqId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const rangeHeader = event.request.headers.get("range") || "";
  let start = 0;
  let end = 2 * 1024 * 1024 - 1; // Fast initial probe (2 MB)
  const m = /bytes=(\d*)-(\d*)/i.exec(rangeHeader);
  if (m) {
    start = m[1] ? parseInt(m[1], 10) : 0;
    if (m[2]) {
      end = parseInt(m[2], 10);
    } else {
      // Open-ended streaming range: 2 MB at start for quick first frame, 4 MB after for fewer round-trips
      const windowSize = start === 0 ? 2 * 1024 * 1024 : 4 * 1024 * 1024;
      end = start + windowSize - 1;
    }
  }
  if (isHead) {
    end = start;
  }

  event.respondWith(
    (async () => {
      let client = clientId ? await self.clients.get(clientId) : null;
      if (!client) {
        const list = await self.clients.matchAll({ type: "window" });
        client = list[0] || null;
      }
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
            clearPending(reqId);
            client.postMessage({ type: "SW_ABORT_RANGE", reqId });
          }
        });

        const timer = setTimeout(() => {
          const entry = pendingStreams.get(reqId);
          if (entry && !entry.resolved) {
            entry.closed = true;
            clearPending(reqId);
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
