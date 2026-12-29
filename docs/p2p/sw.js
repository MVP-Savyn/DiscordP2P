self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});

const pendingStreams = new Map();

self.addEventListener("message", event => {
  const data = event.data;
  if (!data || !data.type) return;
  if (data.type === "RANGE_META") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry) return;
    const headers = {
      "Accept-Ranges": "bytes",
      "Content-Type": data.mimeType || "application/octet-stream",
      "Content-Length": String(data.end - data.start + 1),
      "Content-Range": `bytes ${data.start}-${data.end}/${data.total}`
    };
    entry.resolve(new Response(entry.stream, { status: 206, headers }));
  } else if (data.type === "RANGE_CHUNK") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry || entry.closed) return;
    try {
      entry.controller.enqueue(new Uint8Array(data.chunk));
    } catch {
      entry.closed = true;
    }
  } else if (data.type === "RANGE_END") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry) return;
    entry.closed = true;
    try { entry.controller.close(); } catch {}
    pendingStreams.delete(data.reqId);
  } else if (data.type === "RANGE_ERROR") {
    const entry = pendingStreams.get(data.reqId);
    if (!entry) return;
    entry.closed = true;
    try {
      if (!entry.resolved) entry.resolve(new Response(data.message || "Error", { status: 502 }));
      else entry.controller.error(new Error(data.message || "Error"));
    } catch {}
    pendingStreams.delete(data.reqId);
  }
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (!url.pathname.includes("/__stream/")) return;

  const parts = url.pathname.split("/__stream/")[1]?.split("/") || [];
  const clientId = event.clientId;
  const reqId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const rangeHeader = event.request.headers.get("range") || "";
  let start = 0;
  let end = 1024 * 1024 - 1;
  const m = /bytes=(\d*)-(\d*)/i.exec(rangeHeader);
  if (m) {
    start = m[1] ? parseInt(m[1], 10) : 0;
    end = m[2] ? parseInt(m[2], 10) : start + 2 * 1024 * 1024 - 1;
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
        const stream = new ReadableStream({
          start(controller) {
            controllerRef = controller;
          },
          cancel() {
            const entry = pendingStreams.get(reqId);
            if (entry) entry.closed = true;
            pendingStreams.delete(reqId);
            client.postMessage({ type: "SW_ABORT_RANGE", reqId });
          }
        });

        pendingStreams.set(reqId, {
          stream,
          controller: controllerRef,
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
          end
        });

        setTimeout(() => {
          const entry = pendingStreams.get(reqId);
          if (entry && !entry.resolved) {
            entry.closed = true;
            pendingStreams.delete(reqId);
            entry.resolve(new Response("Timeout WebRTC", { status: 504 }));
          }
        }, 15000);
      });
    })()
  );
});
