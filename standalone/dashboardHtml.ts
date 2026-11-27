export const DASHBOARD_HTML = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>DiscordP2P Standalone — Sin Vencord</title>
<style>
  :root {
    --bg: #05080a;
    --card: rgba(13, 17, 23, 0.9);
    --card-in: rgba(8, 12, 18, 0.95);
    --border: rgba(255, 255, 255, 0.09);
    --text: #f8fafc;
    --muted: #94a3b8;
    --cyan: #00d4ff;
    --blue: #5865f2;
    --amber: #f59e0b;
    --ok: #22c55e;
    --err: #ef4444;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    background:
      radial-gradient(circle at 12% 10%, rgba(88, 101, 242, 0.16), transparent 42%),
      radial-gradient(circle at 88% 30%, rgba(0, 212, 255, 0.14), transparent 44%),
      linear-gradient(180deg, #05080a 0%, #090e16 100%);
    color: var(--text);
    min-height: 100vh;
    padding: 26px 20px 60px;
  }
  .wrap { max-width: 960px; margin: 0 auto; display: flex; flex-direction: column; gap: 18px; }
  .top {
    display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;
    background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 16px 22px;
  }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand-ico {
    width: 38px; height: 38px; border-radius: 50%;
    background: linear-gradient(135deg, var(--blue), var(--cyan));
    display: flex; align-items: center; justify-content: center; color: #fff;
  }
  .brand h1 { font-size: 1.18rem; font-weight: 800; }
  .brand p { font-size: 0.78rem; color: var(--muted); }
  .pills { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  .pill {
    font-size: 0.76rem; font-weight: 700; padding: 5px 11px; border-radius: 999px;
    background: rgba(255,255,255,0.06); border: 1px solid var(--border); color: var(--muted);
  }
  .pill.ok { color: #86efac; border-color: rgba(34,197,94,0.35); background: rgba(34,197,94,0.12); }
  .pill.warn { color: #fde68a; border-color: rgba(245,158,11,0.35); background: rgba(245,158,11,0.12); }

  .card {
    background: var(--card); border: 1px solid var(--border); border-radius: 18px; padding: 22px;
  }
  .controls-row {
    display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 16px;
  }
  .method-select {
    display: flex; gap: 8px; flex-wrap: wrap;
  }
  .m-btn {
    padding: 8px 14px; border-radius: 10px; border: 1px solid var(--border);
    background: var(--card-in); color: var(--muted); font-family: inherit; font-size: 0.85rem; font-weight: 700;
    cursor: pointer; transition: all 0.2s ease;
  }
  .m-btn:hover { color: #fff; border-color: rgba(255,255,255,0.25); }
  .m-btn.active { color: var(--cyan); border-color: var(--cyan); background: rgba(0,212,255,0.1); }

  .expiry-bar {
    display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px;
    margin-bottom: 14px; padding: 10px 14px; border-radius: 12px;
    background: var(--card-in); border: 1px solid rgba(0, 212, 255, 0.22);
  }
  .sec-row {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
  }
  .sec-pin {
    width: 110px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--border);
    background: rgba(255,255,255,0.05); color: #fff; font-family: inherit; font-size: 0.8rem; font-weight: 700; outline: none;
  }
  .sec-pin:focus { border-color: var(--cyan); }
  .expiry-label { font-size: 0.82rem; font-weight: 700; color: var(--muted); }
  .expiry-pills { display: flex; gap: 6px; flex-wrap: wrap; }
  .e-btn, .s-btn {
    padding: 6px 11px; border-radius: 8px; border: 1px solid var(--border);
    background: rgba(255,255,255,0.04); color: var(--muted); font-family: inherit;
    font-size: 0.78rem; font-weight: 700; cursor: pointer; transition: all 0.16s ease;
  }
  .e-btn:hover, .s-btn:hover { color: #fff; border-color: rgba(255,255,255,0.25); }
  .e-btn.active, .s-btn.active { color: var(--cyan); border-color: var(--cyan); background: rgba(0,212,255,0.14); }

  .dropzone {
    border: 2px dashed rgba(0, 212, 255, 0.35);
    border-radius: 16px;
    background: rgba(0, 212, 255, 0.04);
    padding: 36px 20px;
    text-align: center;
    cursor: pointer;
    transition: all 0.2s ease;
  }
  .dropzone:hover, .dropzone.dragover {
    border-color: var(--cyan);
    background: rgba(0, 212, 255, 0.1);
  }
  .dropzone h2 { font-size: 1.15rem; margin-bottom: 6px; }
  .dropzone p { font-size: 0.88rem; color: var(--muted); margin-bottom: 16px; }
  .btn {
    display: inline-flex; align-items: center; gap: 7px;
    padding: 9px 16px; border-radius: 10px; border: 1px solid var(--border);
    background: rgba(255,255,255,0.08); color: #fff; font-family: inherit; font-size: 0.85rem; font-weight: 700;
    cursor: pointer; text-decoration: none; transition: all 0.18s ease;
  }
  .btn:hover { background: rgba(255,255,255,0.15); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn-primary {
    background: linear-gradient(135deg, var(--blue), var(--cyan)); border-color: transparent;
  }
  .btn-primary:hover { filter: brightness(1.08); }
  .btn-amber { background: rgba(245,158,11,0.16); color: #fbbf24; border-color: rgba(245,158,11,0.35); }
  .btn-danger { background: rgba(239,68,68,0.14); color: #fca5a5; border-color: rgba(239,68,68,0.35); }

  .status-banner {
    margin-top: 14px; padding: 11px 14px; border-radius: 10px;
    background: rgba(0, 212, 255, 0.1); border: 1px solid rgba(0, 212, 255, 0.3);
    font-size: 0.88rem; color: #e0f2fe; display: none;
  }
  .status-banner.show { display: block; }
  .status-banner.err { background: rgba(239, 68, 68, 0.12); border-color: rgba(239, 68, 68, 0.4); color: #fecaca; }

  .update-banner {
    display: none; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px;
    padding: 13px 18px; border-radius: 14px;
    background: linear-gradient(135deg, rgba(88, 101, 242, 0.2), rgba(0, 212, 255, 0.16));
    border: 1px solid rgba(0, 212, 255, 0.45);
  }
  .update-banner.show { display: flex; }
  .update-banner span { font-size: 0.9rem; font-weight: 700; color: #e0f2fe; }

  .shares-head {
    display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px;
  }
  .shares-head h3 { font-size: 1.02rem; font-weight: 800; }
  .shares-list { display: flex; flex-direction: column; gap: 10px; }
  .share-row {
    background: var(--card-in); border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px;
    display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap;
  }
  .share-info { min-width: 220px; flex: 1; }
  .share-name { font-weight: 700; font-size: 0.95rem; word-break: break-all; }
  .share-meta { font-size: 0.78rem; color: var(--muted); margin-top: 3px; }
  .share-url {
    font-family: Consolas, monospace; font-size: 0.76rem; color: var(--cyan);
    margin-top: 5px; word-break: break-all;
  }
  .share-actions { display: flex; gap: 8px; flex-wrap: wrap; }
  .empty { text-align: center; padding: 26px; color: var(--muted); font-size: 0.9rem; }
  .footer-tip { text-align: center; font-size: 0.8rem; color: var(--muted); }
</style>
</head>
<body>
  <div class="wrap">
    <div class="top">
      <div class="brand">
        <div class="brand-ico">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 1 0 10 10A10.01 10.01 0 0 0 12 2Zm4.7 10.7a1 1 0 0 1-1.4 0L13 10.4V17a1 1 0 0 1-2 0v-6.6l-2.3 2.3a1 1 0 0 1-1.4-1.4l4-4a1 1 0 0 1 1.4 0l4 4a1 1 0 0 1 0 1.4Z"/></svg>
        </div>
        <div>
          <h1>DiscordP2P Standalone</h1>
          <p>Sin Vencord · Streaming 1:1 estilo mpv · Watch Together! · Rich Presence directo</p>
        </div>
      </div>
      <div class="pills">
        <span class="pill" id="cfPill">cloudflared: ...</span>
        <span class="pill" id="tunnelPill">Túnel: ...</span>
        <span class="pill" id="rpcPill">Discord RPC: ...</span>
      </div>
    </div>

    <div class="update-banner" id="updateBanner">
      <span id="updateText">Nueva versión de DiscordP2P disponible</span>
      <button type="button" class="btn btn-primary" id="updateBtn">Actualizar ahora</button>
    </div>

    <div class="card">
      <div class="controls-row">
        <div class="method-select" id="methodSelect">
          <button type="button" class="m-btn active" data-method="cloudflare">Túnel Cloudflare (Sin límite)</button>
          <button type="button" class="m-btn" data-method="litterbox">Litterbox (1 GB)</button>
          <button type="button" class="m-btn" data-method="gofile">Gofile</button>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn btn-amber" id="installCfBtn" style="display:none">Instalar cloudflared</button>
          <button type="button" class="btn" id="regenTunnelBtn">Regenerar URL</button>
        </div>
      </div>

      <div class="expiry-bar" id="cfSecurityBar">
        <div class="sec-row">
          <span class="expiry-label">PIN:</span>
          <input type="password" class="sec-pin" id="pinInput" placeholder="Sin PIN" maxlength="32" />
        </div>
        <div class="sec-row">
          <span class="expiry-label">Límite:</span>
          <div class="expiry-pills" id="maxDlPills">
            <button type="button" class="s-btn active" data-maxdl="0">∞</button>
            <button type="button" class="s-btn" data-maxdl="1">1x</button>
            <button type="button" class="s-btn" data-maxdl="3">3x</button>
            <button type="button" class="s-btn" data-maxdl="5">5x</button>
            <button type="button" class="s-btn" data-maxdl="10">10x</button>
          </div>
        </div>
        <div class="sec-row">
          <span class="expiry-label">Caduca:</span>
          <div class="expiry-pills" id="ttlPills">
            <button type="button" class="s-btn active" data-ttl="0">∞</button>
            <button type="button" class="s-btn" data-ttl="15">15m</button>
            <button type="button" class="s-btn" data-ttl="60">1h</button>
            <button type="button" class="s-btn" data-ttl="360">6h</button>
            <button type="button" class="s-btn" data-ttl="1440">24h</button>
          </div>
        </div>
      </div>

      <div class="expiry-bar" id="expiryBar" style="display:none">
        <span class="expiry-label">Caducidad en Litterbox (se borra automáticamente):</span>
        <div class="expiry-pills" id="expiryPills">
          <button type="button" class="e-btn" data-expiry="1h">1 hora</button>
          <button type="button" class="e-btn" data-expiry="12h">12 horas</button>
          <button type="button" class="e-btn active" data-expiry="24h">24 horas</button>
          <button type="button" class="e-btn" data-expiry="72h">72 horas</button>
        </div>
      </div>

      <div class="dropzone" id="dropzone">
        <h2>Elegir películas, archivos o carpetas enteras</h2>
        <p>El enlace se verifica antes de copiarse automáticamente al portapapeles. Las carpetas se envían como .zip en tiempo real sin crear temporales.</p>
        <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
          <button type="button" class="btn btn-primary" id="pickBtn">Elegir archivo(s) del PC</button>
          <button type="button" class="btn" id="pickFolderBtn">Elegir carpeta (.zip)</button>
        </div>
      </div>

      <div class="status-banner" id="statusBanner"></div>
    </div>

    <div class="card">
      <div class="shares-head">
        <h3>Archivos compartidos activos (<span id="shareCount">0</span>)</h3>
        <button type="button" class="btn" id="refreshBtn">Actualizar</button>
      </div>
      <div class="shares-list" id="sharesList">
        <div class="empty">Todavía no has compartido ningún archivo en esta sesión.</div>
      </div>
    </div>

    <div class="footer-tip">
      Mantén esta app abierta mientras tus amigos descargan o ven vídeos por Túnel Cloudflare. Puedes cerrar esta pestaña y volver a abrir <code>http://127.0.0.1:17842</code> cuando quieras.
    </div>
  </div>

<script>
(() => {
  let method = "cloudflare";
  let litterboxExpiry = "24h";
  let maxDownloads = 0;
  let ttlMinutes = 0;
  let expiryLoaded = false;
  let lastSharesSig = "";
  const prevBytesMap = new Map();
  const speedMap = new Map();
  const cfPill = document.getElementById("cfPill");
  const tunnelPill = document.getElementById("tunnelPill");
  const rpcPill = document.getElementById("rpcPill");
  const installCfBtn = document.getElementById("installCfBtn");
  const regenTunnelBtn = document.getElementById("regenTunnelBtn");
  const cfSecurityBar = document.getElementById("cfSecurityBar");
  const expiryBar = document.getElementById("expiryBar");
  const pinInput = document.getElementById("pinInput");
  const pickBtn = document.getElementById("pickBtn");
  const pickFolderBtn = document.getElementById("pickFolderBtn");
  const dropzone = document.getElementById("dropzone");
  const statusBanner = document.getElementById("statusBanner");
  const sharesList = document.getElementById("sharesList");
  const shareCount = document.getElementById("shareCount");
  const refreshBtn = document.getElementById("refreshBtn");
  const updateBanner = document.getElementById("updateBanner");
  const updateText = document.getElementById("updateText");
  const updateBtn = document.getElementById("updateBtn");

  const showStatus = (msg, isErr = false) => {
    statusBanner.textContent = msg;
    statusBanner.className = "status-banner show" + (isErr ? " err" : "");
  };

  const fmtBytes = b => {
    if (!b) return "0 B";
    const u = ["B", "KB", "MB", "GB", "TB"];
    let i = 0, v = b;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return v.toFixed(i === 0 ? 0 : 2) + " " + u[i];
  };

  const syncExpiryButtons = () => {
    document.querySelectorAll(".e-btn").forEach(b => b.classList.toggle("active", b.dataset.expiry === litterboxExpiry));
  };

  document.querySelectorAll(".m-btn").forEach(btn => {
    btn.onclick = () => {
      method = btn.dataset.method;
      document.querySelectorAll(".m-btn").forEach(b => b.classList.toggle("active", b === btn));
      expiryBar.style.display = method === "litterbox" ? "flex" : "none";
      cfSecurityBar.style.display = method === "cloudflare" ? "flex" : "none";
    };
  });

  document.querySelectorAll("#maxDlPills .s-btn").forEach(btn => {
    btn.onclick = () => {
      maxDownloads = Number(btn.dataset.maxdl) || 0;
      document.querySelectorAll("#maxDlPills .s-btn").forEach(b => b.classList.toggle("active", b === btn));
    };
  });

  document.querySelectorAll("#ttlPills .s-btn").forEach(btn => {
    btn.onclick = () => {
      ttlMinutes = Number(btn.dataset.ttl) || 0;
      document.querySelectorAll("#ttlPills .s-btn").forEach(b => b.classList.toggle("active", b === btn));
    };
  });

  document.querySelectorAll(".e-btn").forEach(btn => {
    btn.onclick = async () => {
      litterboxExpiry = btn.dataset.expiry;
      expiryLoaded = true;
      syncExpiryButtons();
      try {
        await fetch("/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ litterboxExpiry })
        });
      } catch {}
    };
  });

  const renderState = data => {
    const t = data.tunnel || {};
    cfPill.textContent = t.cloudflaredInstalled ? "cloudflared: Listo" : "cloudflared: No instalado";
    cfPill.className = "pill " + (t.cloudflaredInstalled ? "ok" : "warn");
    installCfBtn.style.display = t.cloudflaredInstalled ? "none" : "inline-flex";

    tunnelPill.textContent = t.running ? "Túnel: Activo" : (t.starting ? "Túnel: Iniciando..." : "Túnel: Detenido");
    tunnelPill.className = "pill " + (t.running ? "ok" : "warn");

    const rpc = data.rpc || {};
    rpcPill.textContent = rpc.activityTitle
      ? ("RPC: " + rpc.activityTitle)
      : (rpc.connected ? "Discord RPC: Conectado" : "Discord RPC: Esperando Discord");
    rpcPill.className = "pill " + (rpc.connected ? "ok" : "warn");

    if (!expiryLoaded && data.config && data.config.litterboxExpiry) {
      litterboxExpiry = data.config.litterboxExpiry;
      expiryLoaded = true;
      syncExpiryButtons();
    }

    if (data.update && data.update.hasUpdate) {
      updateText.textContent = "Nueva versión disponible: v" + data.update.latestVersion + " (actual: v" + data.update.currentVersion + ")";
      updateBanner.classList.add("show");
    } else {
      updateBanner.classList.remove("show");
    }

    const shares = Array.isArray(data.shares) ? data.shares : [];
    const nowMs = Date.now();
    shares.forEach(s => {
      const prev = prevBytesMap.get(s.id);
      const cur = s.bytesServed || 0;
      if (prev && nowMs > prev.at && cur >= prev.bytes) {
        const spd = (cur - prev.bytes) / ((nowMs - prev.at) / 1000);
        if (spd >= 1024) speedMap.set(s.id, spd);
        else speedMap.delete(s.id);
      }
      prevBytesMap.set(s.id, { bytes: cur, at: nowMs });
    });

    shareCount.textContent = String(shares.length);
    const sharesSig = JSON.stringify(shares.map(s => [s.id, s.status, s.bytesServed || 0, s.downloadsCount || 0, s.maxDownloads || 0, s.hasPin || false, s.url, s.expiresAt || 0, Math.round(speedMap.get(s.id) || 0)]));
    if (sharesSig === lastSharesSig) return;
    lastSharesSig = sharesSig;
    if (!shares.length) {
      sharesList.innerHTML = '<div class="empty">Todavía no has compartido ningún archivo en esta sesión.</div>';
      return;
    }

    const MAX_DL_CYCLE = [0, 1, 3, 5, 10];
    const TTL_CYCLE = [0, 15, 60, 360, 1440];

    sharesList.innerHTML = "";
    shares.forEach(s => {
      const row = document.createElement("div");
      row.className = "share-row";
      row.innerHTML = \`
        <div class="share-info">
          <div class="share-name"></div>
          <div class="share-meta"></div>
          <div class="share-url"></div>
        </div>
        <div class="share-actions"></div>
      \`;
      row.querySelector(".share-name").textContent = s.filename + (s.fileCount ? " (" + s.fileCount + " archivos)" : "");
      const spd = speedMap.get(s.id);
      const spdText = spd ? (" • " + fmtBytes(spd) + "/s") : "";
      const dlText = s.provider === "cloudflare" ? (" • " + (s.downloadsCount || 0) + (s.maxDownloads ? ("/" + s.maxDownloads) : "") + " dl") : "";
      const pinText = s.hasPin ? " • PIN" : "";
      const expText = s.expiresAt ? (" • Expira: " + new Date(s.expiresAt).toLocaleString()) : "";
      row.querySelector(".share-meta").textContent =
        fmtBytes(s.size) + " • " + s.provider + dlText + " • Servido: " + fmtBytes(s.bytesServed || 0) + spdText + pinText + expText + (s.status === "paused" ? " • PAUSADO" : "");
      row.querySelector(".share-url").textContent = s.url;

      const actions = row.querySelector(".share-actions");

      const copyB = document.createElement("button");
      copyB.className = "btn btn-primary";
      copyB.textContent = "Copiar enlace";
      copyB.onclick = async () => {
        try { await navigator.clipboard.writeText(s.url); } catch {}
        await fetch("/api/copy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: s.url }) });
        showStatus("Enlace copiado al portapapeles: " + s.url);
      };
      actions.appendChild(copyB);

      const openA = document.createElement("a");
      openA.className = "btn";
      openA.href = s.url;
      openA.target = "_blank";
      openA.rel = "noopener";
      openA.textContent = "Abrir";
      actions.appendChild(openA);

      if (s.provider === "cloudflare") {
        const limitB = document.createElement("button");
        limitB.className = "btn";
        limitB.textContent = s.maxDownloads ? ("Límite: " + s.maxDownloads + "x") : "Límite: ∞";
        limitB.onclick = async () => {
          const cur = s.maxDownloads || 0;
          const idx = MAX_DL_CYCLE.indexOf(cur);
          const next = MAX_DL_CYCLE[(idx + 1) % MAX_DL_CYCLE.length];
          await fetch("/api/share/policy", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: s.id, maxDownloads: next })
          });
          await refresh();
        };
        actions.appendChild(limitB);

        const ttlB = document.createElement("button");
        ttlB.className = "btn";
        ttlB.textContent = s.expiresAt ? ("Caduca: " + Math.max(1, Math.round((s.expiresAt - Date.now()) / 60000)) + "m") : "Caduca: ∞";
        ttlB.onclick = async () => {
          const curM = s.expiresAt ? Math.max(1, Math.round((s.expiresAt - Date.now()) / 60000)) : 0;
          let next = TTL_CYCLE[0];
          for (let i = 1; i < TTL_CYCLE.length; i++) {
            if (curM < TTL_CYCLE[i]) { next = TTL_CYCLE[i]; break; }
          }
          await fetch("/api/share/policy", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: s.id, ttlMinutes: next })
          });
          await refresh();
        };
        actions.appendChild(ttlB);
      }

      const pauseB = document.createElement("button");
      pauseB.className = "btn";
      pauseB.textContent = s.status === "paused" ? "Reanudar" : "Pausar";
      pauseB.onclick = async () => {
        await fetch("/api/share/status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: s.id, status: s.status === "paused" ? "active" : "paused" })
        });
        await refresh();
      };
      actions.appendChild(pauseB);

      const revB = document.createElement("button");
      revB.className = "btn btn-danger";
      revB.textContent = "Quitar";
      revB.onclick = async () => {
        await fetch("/api/share/status", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: s.id, status: "revoked" })
        });
        await refresh();
      };
      actions.appendChild(revB);

      sharesList.appendChild(row);
    });
  };

  const refresh = async () => {
    try {
      const r = await fetch("/api/status", { cache: "no-store" });
      if (r.ok) renderState(await r.json());
    } catch {}
  };

  const buildSharePayload = () => {
    const payload = { provider: method, expiry: litterboxExpiry };
    if (method === "cloudflare") {
      const pinVal = (pinInput.value || "").trim();
      if (pinVal) payload.pin = pinVal;
      if (maxDownloads > 0) payload.maxDownloads = maxDownloads;
      if (ttlMinutes > 0) payload.ttlMinutes = ttlMinutes;
    }
    return payload;
  };

  const triggerPickEndpoint = async (endpoint, label) => {
    pickBtn.disabled = true;
    pickFolderBtn.disabled = true;
    showStatus(label);
    try {
      const r = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildSharePayload())
      });
      const data = await r.json();
      if (!r.ok) {
        showStatus(data.error || "No se pudo compartir.", true);
      } else if (data.canceled) {
        statusBanner.className = "status-banner";
      } else {
        const urls = (data.records || []).map(x => x.url).join("\\n");
        try { await navigator.clipboard.writeText(urls); } catch {}
        pinInput.value = "";
        showStatus("¡Listo! Enlace verificado y copiado al portapapeles — pégalo en Discord (Ctrl+V).");
        await refresh();
      }
    } catch (err) {
      showStatus("Error: " + (err.message || err), true);
    } finally {
      pickBtn.disabled = false;
      pickFolderBtn.disabled = false;
    }
  };

  pickBtn.onclick = e => { e.stopPropagation(); void triggerPickEndpoint("/api/pick-and-share", "Abriendo selector de archivos..."); };
  pickFolderBtn.onclick = e => { e.stopPropagation(); void triggerPickEndpoint("/api/pick-folder-and-share", "Abriendo selector de carpeta..."); };
  dropzone.onclick = () => { void triggerPickEndpoint("/api/pick-and-share", "Abriendo selector de archivos..."); };
  refreshBtn.onclick = () => { void refresh(); };

  installCfBtn.onclick = async () => {
    installCfBtn.disabled = true;
    showStatus("Descargando cloudflared oficial desde GitHub...");
    try {
      const r = await fetch("/api/install-cf", { method: "POST" });
      const data = await r.json();
      if (!r.ok) showStatus(data.error || "Error instalando cloudflared", true);
      else showStatus("cloudflared instalado correctamente.");
      await refresh();
    } finally {
      installCfBtn.disabled = false;
    }
  };

  regenTunnelBtn.onclick = async () => {
    regenTunnelBtn.disabled = true;
    showStatus("Regenerando Túnel Cloudflare y verificando DNS...");
    try {
      const r = await fetch("/api/tunnel/regen", { method: "POST" });
      const data = await r.json();
      if (!r.ok) showStatus(data.error || "Error regenerando túnel", true);
      else showStatus("Nuevo túnel activo y verificado: " + (data.tunnel?.publicUrl || ""));
      await refresh();
    } finally {
      regenTunnelBtn.disabled = false;
    }
  };

  updateBtn.onclick = async () => {
    updateBtn.disabled = true;
    showStatus("Descargando instalador de la nueva versión...");
    try {
      const r = await fetch("/api/update/run", { method: "POST" });
      const data = await r.json();
      if (!r.ok) showStatus(data.error || "No se pudo lanzar el actualizador", true);
      else showStatus(data.launched ? "Instalador abierto. Sigue los pasos en la ventana." : "Página de actualización abierta en tu navegador.");
    } finally {
      updateBtn.disabled = false;
    }
  };

  void refresh();
  setInterval(() => {
    if (!document.hidden) void refresh();
  }, 3000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refresh();
  });
})();
</script>
</body>
</html>`;
