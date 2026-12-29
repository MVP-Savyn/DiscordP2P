export const P2P_RECEIVER_HTML = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DiscordP2P — Descarga directa P2P</title>
<style>
  :root {
    --bg: #1e1f22;
    --card: #2b2d31;
    --border: #3f4147;
    --text: #f2f3f5;
    --muted: #b5bac1;
    --accent: #5865f2;
    --accent-hover: #4752c4;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    background: radial-gradient(circle at top, #282b38 0%, var(--bg) 65%);
    color: var(--text);
    font-family: "gg sans", "Segoe UI", system-ui, -apple-system, sans-serif;
    display: grid;
    place-items: center;
    padding: 20px;
  }
  .card {
    width: 100%;
    max-width: 480px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 14px;
    padding: 24px;
    box-shadow: 0 20px 50px rgba(0,0,0,0.45);
  }
  .badge {
    display: inline-block;
    font-size: 12px;
    font-weight: 700;
    padding: 4px 10px;
    border-radius: 999px;
    background: rgba(88, 101, 242, 0.2);
    color: #9aa4ff;
    margin-bottom: 12px;
  }
  h1 { margin: 0 0 6px; font-size: 20px; word-break: break-word; }
  .meta { color: var(--muted); font-size: 14px; margin-bottom: 18px; }
  .warn {
    background: rgba(240, 178, 50, 0.12);
    border: 1px solid rgba(240, 178, 50, 0.35);
    color: #ffd98a;
    border-radius: 8px;
    padding: 10px 12px;
    font-size: 13px;
    margin-bottom: 16px;
  }
  .status { font-size: 14px; color: var(--muted); margin-bottom: 12px; min-height: 20px; }
  .status.ok { color: #5ce08d; }
  .status.err { color: #ff7c7f; }
  .bar-wrap {
    width: 100%;
    height: 10px;
    background: #1a1b1e;
    border-radius: 999px;
    overflow: hidden;
    margin-bottom: 10px;
  }
  .bar {
    height: 100%;
    width: 0%;
    background: linear-gradient(90deg, var(--accent), #7c87ff);
    transition: width 120ms linear;
  }
  .stats {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    color: var(--muted);
    margin-bottom: 18px;
  }
  button {
    width: 100%;
    border: 0;
    border-radius: 8px;
    padding: 12px 16px;
    font-size: 15px;
    font-weight: 600;
    color: #fff;
    background: var(--accent);
    cursor: pointer;
    transition: background 140ms ease, opacity 140ms ease;
  }
  button:hover:not(:disabled) { background: var(--accent-hover); }
  button:disabled { opacity: 0.55; cursor: not-allowed; }
</style>
</head>
<body>
  <main class="card">
    <span class="badge">DiscordP2P • WebRTC Directo</span>
    <h1 id="filename">Cargando archivo...</h1>
    <div class="meta" id="filesize">Preparando conexión punto a punto</div>
    <div class="warn">
      Conexión P2P directa con el PC del remitente. El remitente debe mantener Discord abierto hasta que finalice la descarga.
    </div>
    <div class="status" id="status">Conectando al servidor de señalización...</div>
    <div class="bar-wrap"><div class="bar" id="bar"></div></div>
    <div class="stats">
      <span id="pct">0%</span>
      <span id="speed">—</span>
    </div>
    <button id="btn" disabled>Conectando...</button>
  </main>
<script>
(() => {
  const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
  const params = new URLSearchParams(hash);
  const targetPeer = params.get("peer");
  const token = params.get("key");
  const fallbackName = params.get("name") || "archivo";
  const fallbackSize = Number(params.get("size") || 0);
  const sigBase = params.get("sig") || "wss://0.peerjs.com/peerjs";

  const elName = document.getElementById("filename");
  const elSize = document.getElementById("filesize");
  const elStatus = document.getElementById("status");
  const elBar = document.getElementById("bar");
  const elPct = document.getElementById("pct");
  const elSpeed = document.getElementById("speed");
  const btn = document.getElementById("btn");

  const fmtBytes = b => {
    if (!b) return "0 B";
    const u = ["B", "KB", "MB", "GB", "TB"];
    let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return \`\${b.toFixed(i === 0 ? 0 : 2)} \${u[i]}\`;
  };

  elName.textContent = fallbackName;
  elSize.textContent = fallbackSize ? \`Tamaño: \${fmtBytes(fallbackSize)}\` : "";

  if (!targetPeer || !token) {
    elStatus.className = "status err";
    elStatus.textContent = "Enlace inválido o incompleto.";
    btn.textContent = "Enlace inválido";
    return;
  }

  const randId = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), x => "abcdefghijklmnopqrstuvwxyz0123456789"[x % 36]).join("");
  const myId = \`dp2p_rx_\${randId(12)}\`;
  const wsToken = randId(10);
  const connId = \`dc_\${randId(10)}\`;

  const wsUrl = new URL(sigBase);
  if (wsUrl.hostname.endsWith("peerjs.com") || wsUrl.pathname.endsWith("/peerjs")) {
    wsUrl.searchParams.set("key", wsUrl.searchParams.get("key") || "peerjs");
    wsUrl.searchParams.set("id", myId);
    wsUrl.searchParams.set("token", wsToken);
    wsUrl.searchParams.set("version", "1.5.4");
  } else {
    wsUrl.searchParams.set("id", myId);
    wsUrl.searchParams.set("token", wsToken);
  }

  let pc = null;
  let dc = null;
  let ws = null;
  let negTimer = null;
  let pendingCandidates = [];
  let connected = false;
  let failed = false;
  let fileMeta = { filename: fallbackName, size: fallbackSize, mimeType: "application/octet-stream" };
  let writable = null;
  let chunks = [];
  let received = 0;
  let startedAt = 0;
  let writeQueue = Promise.resolve();

  const clearNegTimer = () => {
    if (negTimer) { clearTimeout(negTimer); negTimer = null; }
  };

  const cleanupConn = () => {
    clearNegTimer();
    try { if (dc) dc.close(); } catch {}
    try { if (pc) pc.close(); } catch {}
    try { if (ws) ws.close(); } catch {}
    dc = null;
    pc = null;
    ws = null;
    pendingCandidates = [];
  };

  const showConnError = msg => {
    if (failed) return;
    failed = true;
    cleanupConn();
    elStatus.className = "status err";
    elStatus.textContent = msg;
    btn.disabled = false;
    btn.textContent = "Reintentar conexión";
  };

  const startNegotiation = () => {
    cleanupConn();
    failed = false;
    connected = false;
    btn.disabled = true;
    btn.textContent = "Conectando...";
    elStatus.className = "status";
    elStatus.textContent = "Conectando al servidor de señalización...";

    const connId = \`dc_\${randId(10)}\`;
    pc = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.cloudflare.com:3478" },
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" }
      ]
    });
    dc = pc.createDataChannel("discordp2p", { ordered: true });
    dc.binaryType = "arraybuffer";

    ws = new WebSocket(wsUrl.toString());
    const sendSig = obj => ws && ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(obj));

    negTimer = setTimeout(() => {
      if (!connected) {
        showConnError("Sin respuesta del remitente. Verifica que Discord siga abierto y que el firewall permita P2P.");
      }
    }, 15000);

    pc.onicecandidate = ev => {
      if (ev.candidate) {
        sendSig({
          type: "CANDIDATE",
          dst: targetPeer,
          payload: { candidate: ev.candidate, connectionId: connId, type: "data" }
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (!pc) return;
      if (pc.iceConnectionState === "failed") {
        showConnError("Conexión P2P bloqueada por NAT o firewall. Usa Túnel Cloudflare o Gofile.");
      }
    };

    pc.onconnectionstatechange = () => {
      if (!pc) return;
      if (pc.connectionState === "failed") {
        showConnError("No se pudo establecer el enlace directo P2P con el remitente.");
      }
    };

    ws.onmessage = async ev => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "OPEN") {
        elStatus.textContent = "Negociando conexión P2P con el remitente...";
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const offerSdp = pc.localDescription && pc.localDescription.toJSON ? pc.localDescription.toJSON() : pc.localDescription;
        sendSig({
          type: "OFFER",
          dst: targetPeer,
          payload: {
            sdp: offerSdp,
            connectionId: connId,
            type: "data",
            label: "discordp2p",
            serialization: "binary",
            reliable: true,
            browser: "Chrome"
          }
        });
      } else if (msg.type === "ANSWER" && msg.payload?.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(msg.payload.sdp));
        if (pendingCandidates.length) {
          const list = pendingCandidates.splice(0);
          for (const c of list) {
            await pc.addIceCandidate(new RTCIceCandidate(c)).catch(() => {});
          }
        }
      } else if (msg.type === "CANDIDATE" && msg.payload?.candidate) {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(msg.payload.candidate)).catch(() => {});
        } else if (pendingCandidates.length < 64) {
          pendingCandidates.push(msg.payload.candidate);
        }
      } else if (msg.type === "ERROR" || msg.type === "EXPIRE" || msg.type === "LEAVE") {
        showConnError(msg.payload?.msg || "El remitente no está conectado o cerró Discord.");
      }
    };

    ws.onerror = () => {
      showConnError("No se pudo conectar al servidor de señalización.");
    };

    ws.onclose = () => {
      if (!connected && !failed) {
        showConnError("Se cerró la conexión con el servidor de señalización.");
      }
    };

    dc.onopen = () => {
      connected = true;
      clearNegTimer();
      elStatus.textContent = "Verificando enlace...";
      dc.send(JSON.stringify({ type: "AUTH", token }));
    };

    dc.onmessage = ev => {
      if (typeof ev.data === "string") {
        const msg = JSON.parse(ev.data);
        if (msg.type === "ERROR") {
          showConnError(msg.message || "Error del remitente.");
        } else if (msg.type === "META") {
          fileMeta = msg;
          elName.textContent = msg.filename;
          elSize.textContent = \`Tamaño: \${fmtBytes(msg.size)}\`;
          elStatus.className = "status ok";
          elStatus.textContent = "Listo para descargar directamente desde el remitente.";
          btn.disabled = false;
          btn.textContent = "Descargar archivo";
        } else if (msg.type === "EOF") {
          writeQueue = writeQueue.then(async () => {
            if (writable) {
              await writable.close();
            } else {
              const blob = new Blob(chunks, { type: fileMeta.mimeType || "application/octet-stream" });
              const a = document.createElement("a");
              a.href = URL.createObjectURL(blob);
              a.download = fileMeta.filename;
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 10000);
              chunks = [];
            }
            elBar.style.width = "100%";
            elPct.textContent = "100%";
            elStatus.className = "status ok";
            elStatus.textContent = "Descarga completada.";
            btn.disabled = true;
            btn.textContent = "Completado";
          });
        }
        return;
      }

      const buf = ev.data;
      received += buf.byteLength;
      const total = fileMeta.size || 1;
      const pct = Math.min(100, (received / total) * 100);
      elBar.style.width = \`\${pct.toFixed(1)}%\`;
      elPct.textContent = \`\${pct.toFixed(1)}% (\${fmtBytes(received)} / \${fmtBytes(total)})\`;
      const elapsed = Math.max(0.2, (Date.now() - startedAt) / 1000);
      elSpeed.textContent = \`\${fmtBytes(received / elapsed)}/s\`;

      if (writable) {
        writeQueue = writeQueue.then(() => writable.write(buf));
      } else {
        chunks.push(buf);
      }
    };
  };

  btn.onclick = async () => {
    if (failed || !connected) {
      startNegotiation();
      return;
    }
    btn.disabled = true;
    btn.textContent = "Descargando...";
    elStatus.className = "status";
    elStatus.textContent = "Transfiriendo datos P2P...";
    received = 0;
    chunks = [];
    startedAt = Date.now();

    if ("showSaveFilePicker" in window) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: fileMeta.filename });
        writable = await handle.createWritable();
      } catch (e) {
        if (e && e.name === "AbortError") {
          btn.disabled = false;
          btn.textContent = "Descargar archivo";
          elStatus.textContent = "Guardado cancelado.";
          return;
        }
        writable = null;
      }
    }

    dc.send(JSON.stringify({ type: "START", offset: 0 }));
  };

  startNegotiation();
})();
</script>
</body>
</html>`;
