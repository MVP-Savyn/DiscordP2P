import { escapeHtml, formatBytes } from "./nativeUtils";

export const WATCH_PLAYER_JS = `(() => {
  const root = document.getElementById("watchApp");
  if (!root) return;
  const TOKEN = root.dataset.token || "";
  const FILENAME = root.dataset.filename || "video";
  const FILE_SIZE = root.dataset.filesize || "";

  const encodedName = encodeURIComponent(FILENAME);
  const encodedToken = encodeURIComponent(TOKEN);
  const DIRECT_URL = "/dl/" + encodedToken + "/" + encodedName + "?inline=1";
  const META_URL = "/meta/" + encodedToken;
  const STREAM_BASE = "/stream/" + encodedToken;
  const ROOM_URL = "/room/" + encodedToken;
  const STATS_URL = "/stats/" + encodedToken;
  const M3U_URL = "/m3u/" + encodedToken + "/" + encodedName + ".m3u";
  const RPC_BRIDGE_URL = "http://127.0.0.1:6489/rpc";
  const RPC_SAME_ORIGIN_URL = "/rpc-local/" + encodedToken;

  const getOrCreateViewerId = () => {
    const valid = /^[A-Za-z0-9_-]{8,48}$/;
    try {
      const existing = sessionStorage.getItem("dp2p_vid");
      if (existing && valid.test(existing)) return existing;
    } catch {}
    let generated = "";
    try {
      if (window.crypto && typeof window.crypto.randomUUID === "function") {
        generated = window.crypto.randomUUID().replace(/-/g, "");
      }
    } catch {}
    if (!valid.test(generated)) {
      generated = "v" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    }
    try { sessionStorage.setItem("dp2p_vid", generated); } catch {}
    return generated;
  };
  const VIEWER_ID = getOrCreateViewerId();

  const parsePartyCodeFromUrl = () => {
    try {
      const raw = new URLSearchParams(window.location.search).get("party") || "";
      const clean = raw.trim().toUpperCase();
      return /^[A-Z0-9]{4,12}$/.test(clean) ? clean : "";
    } catch {
      return "";
    }
  };
  const initialPartyCode = parsePartyCodeFromUrl();

  const stage = document.getElementById("stage");
  const player = document.getElementById("player");
  const subOverlay = document.getElementById("subOverlay");
  const osc = document.getElementById("osc");
  const oscTitle = document.getElementById("oscTitle");
  const statusPill = document.getElementById("statusPill");
  const hoverTime = document.getElementById("hoverTime");
  const seekWrap = document.getElementById("seekWrap");
  const seekFill = document.getElementById("seekFill");
  const seekThumb = document.getElementById("seekThumb");
  const timeText = document.getElementById("timeText");
  const playBtn = document.getElementById("playBtn");
  const centerPlay = document.getElementById("centerPlay");
  const iconPlay = document.getElementById("iconPlay");
  const iconPause = document.getElementById("iconPause");
  const prevBtn = document.getElementById("prevBtn");
  const back5Btn = document.getElementById("back5Btn");
  const fwd5Btn = document.getElementById("fwd5Btn");
  const muteBtn = document.getElementById("muteBtn");
  const volSlider = document.getElementById("volSlider");
  const chapterBtn = document.getElementById("chapterBtn");
  const audioBtn = document.getElementById("audioBtn");
  const subBtn = document.getElementById("subBtn");
  const partyBtn = document.getElementById("partyBtn");
  const viewerCountEl = document.getElementById("viewerCount");
  const statsBtn = document.getElementById("statsBtn");
  const aspectBtn = document.getElementById("aspectBtn");
  const nativeBtn = document.getElementById("nativeBtn");
  const pipBtn = document.getElementById("pipBtn");
  const fsBtn = document.getElementById("fsBtn");
  const syncBar = document.getElementById("syncBar");
  const syncMinus = document.getElementById("syncMinus");
  const syncVal = document.getElementById("syncVal");
  const syncPlus = document.getElementById("syncPlus");
  const syncDone = document.getElementById("syncDone");
  const skipFloat = document.getElementById("skipFloat");
  const popover = document.getElementById("popover");
  const infoText = document.getElementById("infoText");

  const IS_NON_NATIVE_CONTAINER = /\\.(mkv|avi|ts|m2ts|wmv|flv)$/i.test(FILENAME);
  let meta = null;
  let metaResolved = false;
  let metaReadyPromise = null;
  let totalDuration = 0;
  let streamOffset = 0;
  let useStreamEndpoint = IS_NON_NATIVE_CONTAINER;
  let forceCompatH264 = false;
  let hwDecodeActive = false;
  let currentAudioIdx = 0;
  let currentSubIdx = -1;
  let subOffsetSec = 0;
  let subSizePct = 100;
  let subPosPx = 0;
  let syncModeActive = false;
  let displayModeIdx = 0;
  let statsTimer = null;
  let prevStatsBytes = null;
  let prevStatsAt = 0;
  let subLoadGen = 0;
  let activeSubCues = [];
  let lastRenderedSubKey = "";
  const subCuesCache = new Map();
  let currentRate = 1;
  let isSeeking = false;
  let hideTimer = null;
  let activeMenu = null;

  let viewerTotal = 1;
  let currentRoom = null;
  let lastSeenRoomRev = 0;
  let availableRooms = [];
  let isApplyingRemoteSync = false;
  let lastSyncSeekAt = 0;
  let waitingForSoundGesture = false;
  let desiredVolume = 0.5;
  let announcedLiveRoomId = "";
  let heartbeatTimer = null;
  let roomPollingStopped = false;
  let hasStartedPlayback = false;
  let rpcBridgeConnected = false;
  let rpcSameOriginAccepted = false;
  let rpcSameOriginRejected = false;
  let rpcRetryAfterMs = 0;
  let rpcTimer = null;

  const INTRO_CHAPTER_RE = /(\\bop\\b|opening|intro|recap|prologue|avant|cabecera|apertura)/i;
  const OUTRO_CHAPTER_RE = /(\\bed\\b|ending|outro|credits|créditos|next\\s*episode|preview|epilogue|cierre|final)/i;

  const fmtTime = sec => {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = n => String(n).padStart(2, "0");
    return h > 0 ? h + ":" + pad(m) + ":" + pad(r) : pad(m) + ":" + pad(r);
  };

  const fmtOffset = sec => {
    const rounded = Math.round(sec * 10) / 10;
    if (Math.abs(rounded) < 0.05) return "0.0s";
    return (rounded > 0 ? "+" : "") + rounded.toFixed(1) + "s";
  };

  const showOsd = (msg, autoHideMs = 0) => {
    if (!msg) {
      statusPill.classList.remove("visible");
      return;
    }
    statusPill.textContent = msg;
    statusPill.classList.add("visible");
    if (autoHideMs > 0) {
      setTimeout(() => {
        if (statusPill.textContent === msg) statusPill.classList.remove("visible");
      }, autoHideMs);
    }
  };

  const revealOsc = () => {
    stage.classList.remove("idle");
    if (hideTimer) clearTimeout(hideTimer);
    if (!player.paused && !activeMenu && !isSeeking) {
      hideTimer = setTimeout(() => {
        stage.classList.add("idle");
      }, 2400);
    }
  };

  const initVolume = () => {
    try {
      const savedRaw = localStorage.getItem("dp2p_vol");
      if (savedRaw !== null) {
        const parsed = Number(savedRaw);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
          desiredVolume = parsed;
        }
      }
    } catch {}
    player.muted = false;
    player.volume = desiredVolume;
    volSlider.value = String(desiredVolume);
  };

  const syncVolumeUI = () => {
    const v = player.muted ? 0 : player.volume;
    volSlider.value = String(v);
    volSlider.style.setProperty("--vol-pct", Math.round(v * 100) + "%");
    muteBtn.dataset.muted = (player.muted || player.volume === 0) ? "1" : "0";
    muteBtn.style.opacity = (player.muted || player.volume === 0) ? "0.55" : "1";
  };

  initVolume();
  syncVolumeUI();

  const attachSoundUnlockGesture = () => {
    if (!waitingForSoundGesture) return;
    const unlock = () => {
      if (!waitingForSoundGesture) return;
      waitingForSoundGesture = false;
      player.muted = false;
      player.volume = desiredVolume > 0 ? desiredVolume : 0.5;
      syncVolumeUI();
      showOsd("Sonido activado (" + Math.round(player.volume * 100) + "%)", 1100);
    };
    ["pointerdown", "keydown", "touchstart"].forEach(evt => {
      document.addEventListener(evt, unlock, { capture: true, once: true });
    });
  };

  const syncPlayUI = () => {
    const paused = player.paused;
    iconPlay.style.display = paused ? "block" : "none";
    iconPause.style.display = paused ? "none" : "block";
    revealOsc();
  };

  const currentAbsTime = () => {
    const t = useStreamEndpoint ? streamOffset + (player.currentTime || 0) : (player.currentTime || 0);
    return totalDuration > 0 ? Math.min(totalDuration, Math.max(0, t)) : Math.max(0, t);
  };

  const findSkipChapter = cur => {
    if (!meta || !Array.isArray(meta.chapters)) return null;
    for (let i = 0; i < meta.chapters.length; i++) {
      const c = meta.chapters[i];
      if (cur >= Math.max(0, c.start) && cur < Math.max(c.start, c.end - 0.8)) {
        if (OUTRO_CHAPTER_RE.test(c.title)) {
          return { kind: "outro", chapter: c, label: "Saltar Outro" };
        }
        if (INTRO_CHAPTER_RE.test(c.title)) {
          return { kind: "intro", chapter: c, label: "Saltar Intro" };
        }
      }
    }
    return null;
  };

  const disableNativeTextTracks = () => {
    for (let i = 0; i < player.textTracks.length; i++) {
      player.textTracks[i].mode = "disabled";
    }
  };

  const parseVttTime = str => {
    const match = /^(?:(\\d+):)?(\\d{2}):(\\d{2})[.,](\\d{3})/.exec(str.trim());
    if (!match) return NaN;
    const h = Number(match[1] || 0);
    const m = Number(match[2]);
    const s = Number(match[3]);
    const ms = Number(match[4]);
    return h * 3600 + m * 60 + s + ms / 1000;
  };

  const parseVttCues = rawText => {
    const normalized = String(rawText || "").replace(/^\\uFEFF/, "").replace(/\\r\\n/g, "\\n").replace(/\\r/g, "\\n");
    const blocks = normalized.split(/\\n{2,}/);
    const cues = [];
    for (let i = 0; i < blocks.length; i++) {
      const lines = blocks[i].split("\\n");
      let timeLineIdx = -1;
      for (let j = 0; j < lines.length; j++) {
        if (lines[j].includes("-->")) {
          timeLineIdx = j;
          break;
        }
      }
      if (timeLineIdx < 0) continue;
      const parts = lines[timeLineIdx].split("-->");
      if (parts.length < 2) continue;
      const start = parseVttTime(parts[0]);
      const end = parseVttTime(parts[1]);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;

      const textLines = lines
        .slice(timeLineIdx + 1)
        .map(l => l.replace(/<[^>]+>/g, "").replace(/\\{\\\\[^}]+\\}/g, "").trim())
        .filter(Boolean);
      if (textLines.length > 0) {
        cues.push({ start, end, lines: textLines });
      }
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  };

  const renderCurrentSubtitle = () => {
    if (player.textTracks.length > 0) disableNativeTextTracks();
    if (currentSubIdx < 0 || !activeSubCues.length) {
      if (lastRenderedSubKey !== "") {
        lastRenderedSubKey = "";
        subOverlay.textContent = "";
        subOverlay.style.display = "none";
      }
      return;
    }

    const t = currentAbsTime() + subOffsetSec;
    // Binary search for the first cue whose start > t, then scan a tight local window backwards
    let lo = 0;
    let hi = activeSubCues.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (activeSubCues[mid].start <= t) lo = mid + 1;
      else hi = mid;
    }
    const matchedIndices = [];
    const lines = [];
    const scanStart = Math.max(0, lo - 12);
    for (let i = scanStart; i < lo; i++) {
      const cue = activeSubCues[i];
      if (t <= cue.end) {
        matchedIndices.push(i);
        for (let k = 0; k < cue.lines.length; k++) {
          lines.push(cue.lines[k]);
        }
      }
    }

    const key = currentSubIdx + ":" + matchedIndices.join(",");
    if (key === lastRenderedSubKey) return;
    lastRenderedSubKey = key;

    if (!lines.length) {
      subOverlay.textContent = "";
      subOverlay.style.display = "none";
      return;
    }

    subOverlay.textContent = "";
    lines.forEach((lineText, idx) => {
      const span = document.createElement("span");
      span.className = "sub-line";
      span.textContent = lineText;
      subOverlay.appendChild(span);
      if (idx < lines.length - 1) {
        subOverlay.appendChild(document.createElement("br"));
      }
    });
    subOverlay.style.display = "block";
  };

  const fetchAndParseSubtitle = async sub => {
    const cached = subCuesCache.get(sub.index);
    if (cached) return cached;
    const resp = await fetch(sub.url);
    if (!resp.ok) throw new Error("Sub fetch failed");
    const raw = await resp.text();
    const cues = parseVttCues(raw);
    subCuesCache.set(sub.index, cues);
    return cues;
  };

  const selectSubtitleTrack = async (idx, silent = false) => {
    const gen = ++subLoadGen;
    currentSubIdx = idx;
    lastRenderedSubKey = "";
    subBtn.classList.toggle("accent", idx >= 0);

    if (idx < 0 || !meta) {
      activeSubCues = [];
      renderCurrentSubtitle();
      if (!silent) showOsd("Subtítulos desactivados", 1100);
      return;
    }

    const sub = (meta.subtitleTracks || []).find(t => t.index === idx);
    if (!sub || typeof sub.url !== "string" || !sub.url.startsWith("/sub/")) {
      activeSubCues = [];
      renderCurrentSubtitle();
      return;
    }

    const cached = subCuesCache.get(sub.index);
    if (cached) {
      activeSubCues = cached;
      renderCurrentSubtitle();
      if (!silent) showOsd("Subtítulos: " + sub.label, 1200);
      return;
    }

    if (!silent) showOsd("Cargando subtítulos...");
    try {
      const cues = await fetchAndParseSubtitle(sub);
      if (gen !== subLoadGen || currentSubIdx !== idx) return;
      activeSubCues = cues;
      renderCurrentSubtitle();
      if (!silent) showOsd("Subtítulos: " + sub.label, 1200);
    } catch {
      if (gen === subLoadGen) showOsd("Error cargando subtítulos", 1400);
    }
  };

  const prefetchOtherSubtitles = () => {
    const list = meta?.subtitleTracks || [];
    list.forEach(t => {
      if (typeof t.url === "string" && t.url.startsWith("/sub/") && !subCuesCache.has(t.index)) {
        void fetchAndParseSubtitle(t).catch(() => {});
      }
    });
  };

  const applySubAppearance = () => {
    subOverlay.style.setProperty("--sub-scale", String(subSizePct / 100));
    subOverlay.style.setProperty("--sub-pos", subPosPx + "px");
  };
  try {
    const savedSize = Number(localStorage.getItem("dp2p_sub_size"));
    if (Number.isFinite(savedSize) && savedSize >= 60 && savedSize <= 220) subSizePct = savedSize;
    const savedPos = Number(localStorage.getItem("dp2p_sub_pos"));
    if (Number.isFinite(savedPos) && savedPos >= -40 && savedPos <= 280) subPosPx = savedPos;
  } catch {}
  applySubAppearance();

  const adjustSubOffset = (delta, reset = false, silent = false) => {
    if (reset) subOffsetSec = 0;
    else subOffsetSec = Math.max(-180, Math.min(180, Math.round((subOffsetSec + delta) * 10) / 10));
    if (syncVal) syncVal.textContent = fmtOffset(subOffsetSec);
    lastRenderedSubKey = "";
    renderCurrentSubtitle();
    if (!silent) showOsd("Sincronía subtítulos: " + fmtOffset(subOffsetSec), 1300);
  };

  const updateTimeUI = () => {
    const cur = currentAbsTime();
    const dur = totalDuration || (Number.isFinite(player.duration) ? player.duration : 0);
    timeText.textContent = fmtTime(cur) + " / " + fmtTime(dur);
    if (!isSeeking && dur > 0) {
      const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
      seekFill.style.width = pct + "%";
      seekThumb.style.left = pct + "%";
    }
    const skip = findSkipChapter(cur);
    if (skip) {
      skipFloat.textContent = skip.label;
      skipFloat.classList.add("visible");
    } else {
      skipFloat.classList.remove("visible");
    }
    renderCurrentSubtitle();
  };

  const probeBrowserCodecAndHardware = async (videoCodec, width, height) => {
    const c = (videoCodec || "").toLowerCase();
    let codecStrings = [];
    if (!c || c === "h264" || c === "avc1") codecStrings = ["avc1.640028", "avc1.4D401F"];
    else if (c === "hevc" || c === "h265" || c === "hev1" || c === "hvc1") codecStrings = ["hvc1.1.6.L120.90", "hev1.1.6.L93.B0", "hvc1.2.4.L120.90"];
    else if (c === "vp9") codecStrings = ["vp09.00.41.08", "vp9"];
    else if (c === "vp8") codecStrings = ["vp8"];
    else if (c === "av1" || c === "av01") codecStrings = ["av01.0.08M.08", "av01.0.04M.08"];
    else return { supported: false, powerEfficient: false };

    let supported = false;
    let powerEfficient = false;

    for (let i = 0; i < codecStrings.length; i++) {
      const mime = 'video/mp4; codecs="' + codecStrings[i] + '"';
      const mseOk = typeof MediaSource !== "undefined" && typeof MediaSource.isTypeSupported === "function"
        ? MediaSource.isTypeSupported(mime)
        : false;
      const vidOk = player.canPlayType(mime) !== "";
      if (mseOk || vidOk) supported = true;

      if (navigator.mediaCapabilities && typeof navigator.mediaCapabilities.decodingInfo === "function") {
        try {
          const info = await navigator.mediaCapabilities.decodingInfo({
            type: "media-source",
            video: {
              contentType: mime,
              width: width || 1920,
              height: height || 1080,
              bitrate: 15000000,
              framerate: 30
            }
          });
          if (info.supported) supported = true;
          if (info.powerEfficient) powerEfficient = true;
        } catch {}
      }
      if (supported && powerEfficient) break;
    }

    return { supported, powerEfficient };
  };

  const updateInfoSummary = () => {};

  const setPartyUrlParam = roomId => {
    try {
      const url = new URL(window.location.href);
      if (roomId) url.searchParams.set("party", roomId);
      else url.searchParams.delete("party");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    } catch {}
  };

  const buildPartyShareUrl = roomId => {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("party", roomId);
      return url.toString();
    } catch {
      return window.location.origin + window.location.pathname + "?party=" + encodeURIComponent(roomId);
    }
  };

  const canControlRoom = () => !currentRoom || currentRoom.isHost || Boolean(currentRoom.allowAllControl);

  const computeRoomTargetTime = (room, reqStartMs) => {
    const latencySec = room.paused ? 0 : Math.min(1.5, Math.max(0, Date.now() - reqStartMs) / 2000);
    const t = (Number(room.expectedTime) || 0) + latencySec * (Number(room.playbackRate) || 1);
    return totalDuration > 0 ? Math.min(Math.max(0, t), Math.max(0, totalDuration - 0.5)) : Math.max(0, t);
  };

  const playWithAutoplayFallback = async () => {
    if (!waitingForSoundGesture) {
      player.volume = desiredVolume;
    }
    try {
      await player.play();
      waitingForSoundGesture = false;
    } catch {
      if (!player.muted) {
        player.muted = true;
        waitingForSoundGesture = true;
        syncVolumeUI();
        attachSoundUnlockGesture();
        try {
          await player.play();
          showOsd("Clic o pulsa una tecla para activar sonido (" + Math.round(desiredVolume * 100) + "%)", 4000);
        } catch {}
      }
    }
  };

  const loadSourceAt = async (sec, keepPaused = false) => {
    const targetSec = Math.max(0, totalDuration > 0 ? Math.min(totalDuration - 0.5, sec) : sec);

    if (!useStreamEndpoint && !forceCompatH264 && currentAudioIdx === 0) {
      streamOffset = 0;
      if (!player.getAttribute("src") || !player.src.includes("/dl/")) {
        showOsd("Cargando...");
        player.src = DIRECT_URL;
      }
      if (targetSec > 0 && Number.isFinite(player.duration)) {
        player.currentTime = targetSec;
      }
      player.playbackRate = currentRate;
      if (!keepPaused) await playWithAutoplayFallback();
      else player.pause();
      renderCurrentSubtitle();
      updateInfoSummary();
      return;
    }

    useStreamEndpoint = true;
    streamOffset = targetSec;
    const compatFlag = forceCompatH264 ? "&compat=1" : "";
    const url = STREAM_BASE + "?a=" + currentAudioIdx + "&t=" + targetSec.toFixed(2) + compatFlag;
    showOsd(forceCompatH264 ? "Transcodificando H.264 HQ..." : "Sincronizando stream...");
    player.src = url;
    player.playbackRate = currentRate;
    if (!keepPaused) await playWithAutoplayFallback();
    else player.pause();
    renderCurrentSubtitle();
    updateInfoSummary();
  };

  const seekTo = async (sec, opts = {}) => {
    const fromRemote = Boolean(opts.fromRemote);
    const keepPaused = typeof opts.keepPaused === "boolean" ? opts.keepPaused : player.paused;
    const target = Math.max(0, totalDuration > 0 ? Math.min(totalDuration - 0.5, sec) : sec);

    if (!fromRemote && currentRoom && !canControlRoom()) {
      showOsd("Controlado por el anfitrión (sal de Watch Together! para ir libre)", 1800);
      return;
    }

    if (!fromRemote && !hasStartedPlayback) {
      hasStartedPlayback = true;
      if (centerPlay) centerPlay.classList.add("hidden");
    }

    const isTargetInBufferedRange = relSec => {
      if (!Number.isFinite(relSec) || relSec < 0 || !player.buffered || player.buffered.length === 0) return false;
      for (let i = 0; i < player.buffered.length; i++) {
        const start = player.buffered.start(i);
        const end = player.buffered.end(i);
        if (relSec >= start && relSec <= Math.max(start, end - 0.35)) {
          return true;
        }
      }
      return false;
    };

    if (!useStreamEndpoint && !forceCompatH264 && currentAudioIdx === 0 && Number.isFinite(player.duration)) {
      player.currentTime = target;
      updateTimeUI();
    } else if (player.getAttribute("src") && isTargetInBufferedRange(target - streamOffset)) {
      player.currentTime = target - streamOffset;
      if (!keepPaused && player.paused) await playWithAutoplayFallback();
      else if (keepPaused && !player.paused) player.pause();
      updateTimeUI();
    } else {
      await loadSourceAt(target, keepPaused);
      updateTimeUI();
    }

    if (!fromRemote && currentRoom && canControlRoom()) {
      void roomAction("sync", {
        roomId: currentRoom.roomId,
        time: target,
        paused: player.paused,
        rate: currentRate
      });
    }
    void pushLocalRpc(false);
  };

  const applyRemoteRoomState = async (room, reqStartMs, forceSeek = false) => {
    currentRoom = room;
    if (!hasStartedPlayback) {
      updateTimeUI();
      return;
    }
    const targetTime = computeRoomTargetTime(room, reqStartMs);
    const targetPaused = Boolean(room.paused);
    const targetRate = Number(room.playbackRate) || 1;
    const drift = Math.abs(currentAbsTime() - targetTime);
    const seekThreshold = useStreamEndpoint ? 3.2 : (targetPaused ? 0.6 : 1.5);
    const seekCooldown = useStreamEndpoint ? 4200 : 1500;
    const canSeekNow = forceSeek || (drift > seekThreshold && (Date.now() - lastSyncSeekAt > seekCooldown));

    isApplyingRemoteSync = true;
    try {
      if (Math.abs(currentRate - targetRate) > 0.01) {
        currentRate = targetRate;
        player.playbackRate = targetRate;
      }
      if (canSeekNow) {
        lastSyncSeekAt = Date.now();
        await seekTo(targetTime, { fromRemote: true, keepPaused: targetPaused });
      }
      if (targetPaused && !player.paused) {
        player.pause();
      } else if (!targetPaused && player.paused) {
        await playWithAutoplayFallback();
      }
    } finally {
      setTimeout(() => { isApplyingRemoteSync = false; }, 260);
    }
  };

  const updatePresenceUI = data => {
    viewerTotal = Math.max(1, Number(data.viewers) || 1);
    availableRooms = Array.isArray(data.availableRooms) ? data.availableRooms : [];
    viewerCountEl.textContent = String(viewerTotal);
    partyBtn.classList.toggle("accent", Boolean(data.room));
    partyBtn.classList.toggle("has-live", !data.room && availableRooms.length > 0);
  };

  const pushLocalRpc = async (force = false) => {
    if (roomPollingStopped) return;
    if (!force && !rpcBridgeConnected && !rpcSameOriginAccepted) return;

    const tmdb = meta?.tmdb || null;
    const dur = totalDuration || (Number.isFinite(player.duration) ? player.duration : 0);
    const payloadStr = JSON.stringify({
      action: "update",
      sessionId: VIEWER_ID,
      title: (tmdb && tmdb.title) ? tmdb.title : FILENAME,
      epInfo: (tmdb && tmdb.epInfo) ? tmdb.epInfo : null,
      posterUrl: (tmdb && tmdb.posterUrl) ? tmdb.posterUrl : null,
      tmdbUrl: (tmdb && tmdb.tmdbUrl) ? tmdb.tmdbUrl : null,
      currentTime: currentAbsTime(),
      duration: dur,
      paused: Boolean(player.paused),
      partyActive: Boolean(currentRoom),
      partyMembers: currentRoom ? (Number(currentRoom.members) || 1) : 0,
      viewers: viewerTotal
    });

    if (Date.now() >= rpcRetryAfterMs) {
      try {
        const resp = await fetch(RPC_BRIDGE_URL, {
          method: "POST",
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          body: payloadStr
        });
        if (resp.ok) {
          rpcBridgeConnected = true;
          rpcRetryAfterMs = 0;
          return;
        }
      } catch {}
      rpcBridgeConnected = false;
      rpcRetryAfterMs = Date.now() + 60000;
    }

    // Fallback: same-origin host RPC endpoint (works in Brave/Firefox/Chrome even when loopback PNA is blocked)
    if (!rpcSameOriginRejected) {
      try {
        const fallbackResp = await fetch(RPC_SAME_ORIGIN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payloadStr
        });
        const fbData = await fallbackResp.json().catch(() => null);
        if (fallbackResp.ok && fbData && fbData.accepted) {
          rpcSameOriginAccepted = true;
        } else {
          rpcSameOriginAccepted = false;
          rpcSameOriginRejected = true;
        }
      } catch {}
    }
  };

  const scheduleRpcUpdates = () => {
    if (rpcTimer) clearInterval(rpcTimer);
    rpcTimer = setInterval(() => {
      if (rpcBridgeConnected || rpcSameOriginAccepted) void pushLocalRpc(false);
    }, 5000);
  };

  const roomAction = async (action, extra = {}) => {
    const reqStartMs = Date.now();
    try {
      const prevViewers = viewerTotal;
      const prevInRoom = Boolean(currentRoom);
      const resp = await fetch(ROOM_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, viewerId: VIEWER_ID, ...extra })
      });
      const data = await resp.json().catch(() => null);
      if (!data) return null;

      updatePresenceUI(data);

      if (!resp.ok) {
        if (action === "join" && data.error) showOsd(data.error, 2200);
        return data;
      }

      const wasInRoom = Boolean(currentRoom);
      if (!data.room && wasInRoom) {
        currentRoom = null;
        lastSeenRoomRev = 0;
        setPartyUrlParam(null);
        if (action !== "leave") showOsd("Watch Together! ha finalizado", 2200);
      }

      if (data.room) {
        const nextRev = Number(data.room.revision) || 0;
        const revChangedByOther = Boolean(
          nextRev &&
          nextRev !== lastSeenRoomRev &&
          data.room.lastControllerId !== VIEWER_ID
        );
        lastSeenRoomRev = nextRev || lastSeenRoomRev;

        if (action === "create") {
          currentRoom = data.room;
          setPartyUrlParam(data.room.roomId);
        } else if (action === "join" || revChangedByOther || !data.room.isHost) {
          if (action === "join") setPartyUrlParam(data.room.roomId);
          await applyRemoteRoomState(data.room, reqStartMs, action === "join" || revChangedByOther);
          if (revChangedByOther && action !== "join") {
            showOsd("Sincronizado (" + fmtTime(data.room.expectedTime) + ")", 1200);
          }
        } else {
          currentRoom = data.room;
        }
      } else if (!currentRoom && availableRooms.length > 0 && announcedLiveRoomId !== availableRooms[0].roomId) {
        announcedLiveRoomId = availableRooms[0].roomId;
        showOsd("Watch Together! activo", 3200);
      }

      if (
        prevViewers !== viewerTotal ||
        prevInRoom !== Boolean(currentRoom) ||
        action === "create" ||
        action === "join" ||
        action === "leave"
      ) {
        void pushLocalRpc(true);
      }

      return data;
    } catch {
      return null;
    }
  };

  const scheduleHeartbeat = () => {
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    if (roomPollingStopped) return;
    const intervalMs = (currentRoom || viewerTotal > 1) ? 1500 : 3500;
    heartbeatTimer = setTimeout(async () => {
      if (currentRoom && currentRoom.isHost) {
        await roomAction("heartbeat", {
          roomId: currentRoom.roomId,
          time: currentAbsTime(),
          paused: player.paused,
          rate: currentRate,
          knownRevision: lastSeenRoomRev
        });
      } else {
        await roomAction("heartbeat");
      }
      scheduleHeartbeat();
    }, intervalMs);
  };

  const createSvgEl = (paths, size = 18) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "currentColor");
    paths.forEach(d => {
      const p = document.createElementNS(ns, "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    });
    return svg;
  };

  const closePopover = () => {
    activeMenu = null;
    if (statsTimer) {
      clearInterval(statsTimer);
      statsTimer = null;
    }
    popover.classList.remove("open", "wide");
    popover.innerHTML = "";
    revealOsc();
  };

  const openPopover = (name, anchorEl, items, toggle = true) => {
    if (toggle && activeMenu === name) {
      closePopover();
      return;
    }
    if (statsTimer) {
      clearInterval(statsTimer);
      statsTimer = null;
    }
    activeMenu = name;
    popover.innerHTML = "";
    popover.classList.toggle("wide", name === "sub" || name === "stats");

    items.forEach(item => {
      if (item.customEl) {
        popover.appendChild(item.customEl);
        return;
      }
      if (item.header) {
        const h = document.createElement("div");
        h.className = "pop-head";
        h.textContent = item.header;
        popover.appendChild(h);
        return;
      }
      if (item.iconBar) {
        const bar = document.createElement("div");
        bar.className = "pop-icon-bar";
        item.iconBar.forEach(entry => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = entry.active ? "pop-icon-tile active" : "pop-icon-tile";
          b.title = entry.title || entry.label || "";
          b.appendChild(createSvgEl(entry.paths, 18));
          if (entry.label) {
            const cap = document.createElement("span");
            cap.textContent = entry.label;
            b.appendChild(cap);
          }
          b.onclick = () => {
            entry.onClick();
            if (!entry.keepOpen) closePopover();
          };
          bar.appendChild(b);
        });
        popover.appendChild(bar);
        return;
      }
      if (item.syncRow) {
        const row = document.createElement("div");
        row.className = "pop-sync";

        const valEl = document.createElement("span");
        valEl.className = "pop-sync-val";
        valEl.textContent = "Sincronía " + fmtOffset(subOffsetSec);
        row.appendChild(valEl);

        const controls = document.createElement("div");
        controls.className = "pop-sync-btns";
        [
          { label: "-0.5s", delta: -0.5, reset: false },
          { label: "-0.1s", delta: -0.1, reset: false },
          { label: "0s", delta: 0, reset: true },
          { label: "+0.1s", delta: 0.1, reset: false },
          { label: "+0.5s", delta: 0.5, reset: false }
        ].forEach(spec => {
          const sb = document.createElement("button");
          sb.type = "button";
          sb.className = "pop-sync-btn";
          sb.textContent = spec.label;
          sb.onclick = e => {
            e.stopPropagation();
            adjustSubOffset(spec.delta, spec.reset);
            valEl.textContent = "Sincronía " + fmtOffset(subOffsetSec);
          };
          controls.appendChild(sb);
        });
        row.appendChild(controls);
        popover.appendChild(row);
        return;
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = item.active ? "pop-item active" : "pop-item";
      const left = document.createElement("span");
      left.className = "pop-item-left";
      if (item.paths) {
        left.appendChild(createSvgEl(item.paths, 16));
      }
      const lbl = document.createElement("span");
      lbl.textContent = item.label;
      left.appendChild(lbl);
      btn.appendChild(left);
      if (item.badge) {
        const b = document.createElement("span");
        b.className = "pop-badge";
        b.textContent = item.badge;
        btn.appendChild(b);
      }
      btn.onclick = () => {
        item.onClick();
        if (!item.keepOpen) closePopover();
      };
      popover.appendChild(btn);
    });

    const rect = anchorEl.getBoundingClientRect();
    const fromRight = window.innerWidth - rect.right;
    popover.style.right = Math.max(12, Math.min(window.innerWidth - 280, fromRight)) + "px";
    popover.style.left = "auto";
    if (rect.left < window.innerWidth / 2) {
      popover.style.left = Math.max(12, rect.left) + "px";
      popover.style.right = "auto";
    }
    if (rect.top < window.innerHeight / 2) {
      popover.style.top = (rect.bottom + 8) + "px";
      popover.style.bottom = "auto";
    } else {
      popover.style.bottom = "66px";
      popover.style.top = "auto";
    }
    popover.classList.add("open");
    if (hideTimer) clearTimeout(hideTimer);
  };

  player.textTracks.addEventListener("addtrack", disableNativeTextTracks);
  player.addEventListener("timeupdate", updateTimeUI);
  player.addEventListener("loadedmetadata", () => {
    disableNativeTextTracks();
    if (!totalDuration && Number.isFinite(player.duration)) totalDuration = player.duration;
    showOsd("");
    updateTimeUI();
    updateInfoSummary();
  });
  player.addEventListener("canplay", () => showOsd(""));
  player.addEventListener("waiting", () => showOsd("Cargando..."));
  player.addEventListener("play", () => {
    syncPlayUI();
    showOsd("");
    void pushLocalRpc(false);
    if (!isApplyingRemoteSync && currentRoom) {
      if (canControlRoom()) {
        void roomAction("sync", {
          roomId: currentRoom.roomId,
          time: currentAbsTime(),
          paused: false,
          rate: currentRate
        });
      } else {
        showOsd("Controlado por el anfitrión", 1400);
      }
    }
  });
  player.addEventListener("pause", () => {
    syncPlayUI();
    void pushLocalRpc(false);
    if (!isApplyingRemoteSync && currentRoom && !player.ended) {
      if (canControlRoom()) {
        void roomAction("sync", {
          roomId: currentRoom.roomId,
          time: currentAbsTime(),
          paused: true,
          rate: currentRate
        });
      } else {
        showOsd("Controlado por el anfitrión", 1400);
      }
    }
  });
  player.addEventListener("error", () => {
    if (!forceCompatH264) {
      const resumeAt = currentAbsTime();
      forceCompatH264 = true;
      useStreamEndpoint = true;
      void loadSourceAt(resumeAt, currentRoom ? Boolean(currentRoom.paused) : false);
    } else {
      showOsd("Error reproduciendo. Usa Descargar.");
    }
  });

  const startFirstPlayback = async () => {
    if (hasStartedPlayback) return;
    hasStartedPlayback = true;
    if (centerPlay) centerPlay.classList.add("hidden");
    waitingForSoundGesture = false;
    player.muted = false;
    player.volume = desiredVolume > 0 ? desiredVolume : 0.5;
    syncVolumeUI();

    if (!metaResolved && metaReadyPromise) {
      showOsd("Preparando vídeo...");
      try { await metaReadyPromise; } catch {}
    }

    if (currentRoom) {
      const data = await roomAction("join", { roomId: currentRoom.roomId });
      if (data && data.room) return;
    }

    if (!player.getAttribute("src")) {
      await loadSourceAt(streamOffset > 0 ? streamOffset : 0, false);
    } else {
      await playWithAutoplayFallback();
    }
  };

  const togglePlay = () => {
    if (!hasStartedPlayback) {
      void startFirstPlayback();
      return;
    }
    if (waitingForSoundGesture) {
      waitingForSoundGesture = false;
      player.muted = false;
      player.volume = desiredVolume > 0 ? desiredVolume : 0.5;
      syncVolumeUI();
    }
    if (currentRoom && !canControlRoom()) {
      showOsd("Controlado por el anfitrión (sal de Watch Together! para pausar)", 1800);
      return;
    }
    if (player.paused) void playWithAutoplayFallback();
    else player.pause();
  };
  if (centerPlay) centerPlay.onclick = () => { void startFirstPlayback(); };
  playBtn.onclick = togglePlay;
  player.onclick = () => {
    if (waitingForSoundGesture) {
      waitingForSoundGesture = false;
      player.muted = false;
      player.volume = desiredVolume > 0 ? desiredVolume : 0.5;
      syncVolumeUI();
      showOsd("Sonido activado", 1000);
      return;
    }
    if (activeMenu) closePopover();
    else togglePlay();
  };
  player.ondblclick = () => fsBtn.click();

  back5Btn.onclick = () => { void seekTo(currentAbsTime() - 5); showOsd("-5s", 900); };
  fwd5Btn.onclick = () => { void seekTo(currentAbsTime() + 5); showOsd("+5s", 900); };
  prevBtn.onclick = () => {
    const cur = currentAbsTime();
    if (meta && Array.isArray(meta.chapters) && meta.chapters.length) {
      const prev = [...meta.chapters].reverse().find(c => c.start < cur - 2);
      if (prev) { void seekTo(prev.start); showOsd(prev.title, 1100); return; }
    }
    void seekTo(0);
    showOsd("Inicio", 900);
  };

  skipFloat.onclick = () => {
    const skip = findSkipChapter(currentAbsTime());
    if (!skip) return;
    const target = totalDuration > 0
      ? Math.min(totalDuration - 0.5, skip.chapter.end)
      : skip.chapter.end;
    void seekTo(target);
    showOsd(skip.kind === "outro" ? "Outro saltada" : "Intro saltada", 1200);
  };

  volSlider.oninput = () => {
    waitingForSoundGesture = false;
    player.muted = false;
    desiredVolume = Number(volSlider.value);
    player.volume = desiredVolume;
    try { localStorage.setItem("dp2p_vol", String(desiredVolume)); } catch {}
    syncVolumeUI();
    showOsd("Volumen: " + Math.round(desiredVolume * 100) + "%", 900);
  };
  muteBtn.onclick = () => {
    waitingForSoundGesture = false;
    player.muted = !player.muted;
    syncVolumeUI();
    showOsd(player.muted ? "Silenciado" : "Volumen: " + Math.round(player.volume * 100) + "%", 900);
  };

  const posToTime = clientX => {
    const rect = seekWrap.getBoundingClientRect();
    const dur = totalDuration || (Number.isFinite(player.duration) ? player.duration : 0);
    if (!dur || rect.width <= 0) return 0;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return ratio * dur;
  };

  seekWrap.addEventListener("mousemove", e => {
    const dur = totalDuration || (Number.isFinite(player.duration) ? player.duration : 0);
    if (!dur) return;
    const rect = seekWrap.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    hoverTime.textContent = fmtTime(ratio * dur);
    hoverTime.style.left = (ratio * 100) + "%";
    hoverTime.style.display = "block";
    if (isSeeking) {
      seekFill.style.width = (ratio * 100) + "%";
      seekThumb.style.left = (ratio * 100) + "%";
      timeText.textContent = fmtTime(ratio * dur) + " / " + fmtTime(dur);
    }
  });
  seekWrap.addEventListener("mouseleave", () => {
    if (!isSeeking) hoverTime.style.display = "none";
  });
  seekWrap.addEventListener("mousedown", e => {
    if (currentRoom && !canControlRoom()) {
      showOsd("Controlado por el anfitrión", 1500);
      return;
    }
    isSeeking = true;
    const t = posToTime(e.clientX);
    const dur = totalDuration || (Number.isFinite(player.duration) ? player.duration : 1);
    const pct = Math.min(100, (t / dur) * 100);
    seekFill.style.width = pct + "%";
    seekThumb.style.left = pct + "%";
  });
  window.addEventListener("mouseup", e => {
    if (!isSeeking) return;
    isSeeking = false;
    hoverTime.style.display = "none";
    void seekTo(posToTime(e.clientX));
  });

  audioBtn.onclick = () => {
    const list = meta?.audioTracks || [];
    if (!list.length) { showOsd("Sin pistas de audio adicionales", 1200); return; }
    openPopover("audio", audioBtn, [
      { header: "Audio" },
      ...list.map(t => ({
        label: t.label,
        active: t.index === currentAudioIdx,
        onClick: async () => {
          if (t.index === currentAudioIdx) return;
          currentAudioIdx = t.index;
          useStreamEndpoint = true;
          isApplyingRemoteSync = true;
          try {
            await loadSourceAt(currentAbsTime(), player.paused);
          } finally {
            setTimeout(() => { isApplyingRemoteSync = false; }, 400);
          }
          showOsd("Audio: " + t.label, 1200);
        }
      }))
    ]);
  };

  const enterSyncMode = () => {
    closePopover();
    syncModeActive = true;
    stage.classList.add("sync-mode");
    if (syncVal) syncVal.textContent = fmtOffset(subOffsetSec);
  };

  const exitSyncMode = () => {
    if (!syncModeActive) return;
    syncModeActive = false;
    stage.classList.remove("sync-mode");
    revealOsc();
  };

  const bindHoldSyncButton = (btn, dir) => {
    if (!btn) return;
    let holdTimer = null;
    let heldStart = 0;
    let holding = false;

    const stopHold = () => {
      holding = false;
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
    };

    const tickHold = () => {
      if (!holding) return;
      const elapsed = Date.now() - heldStart;
      let step = 0.1;
      let nextDelay = 110;
      if (elapsed >= 3800) { step = 1.0; nextDelay = 65; }
      else if (elapsed >= 2300) { step = 0.5; nextDelay = 70; }
      else if (elapsed >= 1100) { step = 0.2; nextDelay = 80; }
      adjustSubOffset(dir * step, false, true);
      holdTimer = setTimeout(tickHold, nextDelay);
    };

    btn.addEventListener("pointerdown", e => {
      e.preventDefault();
      e.stopPropagation();
      stopHold();
      holding = true;
      heldStart = Date.now();
      adjustSubOffset(dir * 0.1, false, true);
      holdTimer = setTimeout(tickHold, 280);
    });
    btn.addEventListener("pointerup", stopHold);
    btn.addEventListener("pointercancel", stopHold);
    btn.addEventListener("pointerleave", stopHold);
    window.addEventListener("blur", stopHold);
  };

  bindHoldSyncButton(syncMinus, -1);
  bindHoldSyncButton(syncPlus, 1);
  if (syncVal) {
    syncVal.onclick = e => {
      e.stopPropagation();
      adjustSubOffset(0, true, true);
    };
  }
  if (syncDone) {
    syncDone.onclick = e => {
      e.stopPropagation();
      exitSyncMode();
    };
  }

  subBtn.onclick = () => {
    const list = meta?.subtitleTracks || [];
    if (!list.length) { showOsd("Sin subtítulos integrados", 1200); return; }

    const wrap = document.createElement("div");
    wrap.className = "pop-sub-grid";

    const leftCol = document.createElement("div");
    leftCol.className = "pop-sub-list";

    const head = document.createElement("div");
    head.className = "pop-head";
    head.textContent = "Subtítulos";
    leftCol.appendChild(head);

    const makeTrackBtn = (label, active, onPick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = active ? "pop-item active" : "pop-item";
      b.textContent = label;
      b.onclick = () => {
        onPick();
        closePopover();
      };
      return b;
    };

    leftCol.appendChild(makeTrackBtn("Desactivados", currentSubIdx < 0, () => {
      void selectSubtitleTrack(-1);
    }));
    list.forEach(t => {
      leftCol.appendChild(makeTrackBtn(t.label, t.index === currentSubIdx, () => {
        void selectSubtitleTrack(t.index);
      }));
    });

    const rightCol = document.createElement("div");
    rightCol.className = "pop-sub-controls";

    const syncTrigger = document.createElement("button");
    syncTrigger.type = "button";
    syncTrigger.className = "sub-sync-launch";
    syncTrigger.appendChild(createSvgEl(["M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8Zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7Z"], 15));
    const syncLbl = document.createElement("span");
    syncLbl.textContent = Math.abs(subOffsetSec) >= 0.05 ? ("Sync (" + fmtOffset(subOffsetSec) + ")") : "Sync";
    syncTrigger.appendChild(syncLbl);
    syncTrigger.onclick = e => {
      e.stopPropagation();
      enterSyncMode();
    };
    rightCol.appendChild(syncTrigger);

    const makeStepper = (titleText, getDisplay, onDec, onInc) => {
      const box = document.createElement("div");
      box.className = "sub-ctrl-group";
      const lbl = document.createElement("div");
      lbl.className = "sub-ctrl-label";
      lbl.textContent = titleText;
      box.appendChild(lbl);

      const row = document.createElement("div");
      row.className = "sub-ctrl-row";
      const valSpan = document.createElement("span");
      valSpan.className = "sub-ctrl-val";
      valSpan.textContent = getDisplay();

      const decBtn = document.createElement("button");
      decBtn.type = "button";
      decBtn.className = "sub-ctrl-btn";
      decBtn.textContent = "−";
      decBtn.onclick = e => {
        e.stopPropagation();
        onDec();
        valSpan.textContent = getDisplay();
      };

      const incBtn = document.createElement("button");
      incBtn.type = "button";
      incBtn.className = "sub-ctrl-btn";
      incBtn.textContent = "+";
      incBtn.onclick = e => {
        e.stopPropagation();
        onInc();
        valSpan.textContent = getDisplay();
      };

      row.appendChild(decBtn);
      row.appendChild(valSpan);
      row.appendChild(incBtn);
      box.appendChild(row);
      return box;
    };

    rightCol.appendChild(makeStepper(
      "Tamaño",
      () => subSizePct + "%",
      () => {
        subSizePct = Math.max(60, subSizePct - 10);
        try { localStorage.setItem("dp2p_sub_size", String(subSizePct)); } catch {}
        applySubAppearance();
      },
      () => {
        subSizePct = Math.min(220, subSizePct + 10);
        try { localStorage.setItem("dp2p_sub_size", String(subSizePct)); } catch {}
        applySubAppearance();
      }
    ));

    rightCol.appendChild(makeStepper(
      "Posición",
      () => (subPosPx >= 0 ? "+" : "") + subPosPx,
      () => {
        subPosPx = Math.max(-40, subPosPx - 14);
        try { localStorage.setItem("dp2p_sub_pos", String(subPosPx)); } catch {}
        applySubAppearance();
      },
      () => {
        subPosPx = Math.min(280, subPosPx + 14);
        try { localStorage.setItem("dp2p_sub_pos", String(subPosPx)); } catch {}
        applySubAppearance();
      }
    ));

    wrap.appendChild(leftCol);
    wrap.appendChild(rightCol);
    openPopover("sub", subBtn, [{ customEl: wrap }]);
  };

  const DISPLAY_MODES = [
    { name: "Original", fit: "contain", scale: 1 },
    { name: "Recortar (Llenar)", fit: "cover", scale: 1 },
    { name: "Estirar", fit: "fill", scale: 1 },
    { name: "Zoom 125%", fit: "contain", scale: 1.25 },
    { name: "Cine 21:9", fit: "contain", scale: 1.33 }
  ];

  const applyDisplayMode = () => {
    const m = DISPLAY_MODES[displayModeIdx] || DISPLAY_MODES[0];
    player.style.objectFit = m.fit;
    player.style.transform = m.scale === 1 ? "" : ("scale(" + m.scale + ")");
    if (aspectBtn) aspectBtn.classList.toggle("accent", displayModeIdx !== 0);
  };

  if (aspectBtn) {
    aspectBtn.onclick = () => {
      displayModeIdx = (displayModeIdx + 1) % DISPLAY_MODES.length;
      applyDisplayMode();
      showOsd("Pantalla: " + DISPLAY_MODES[displayModeIdx].name, 1400);
    };
  }

  const fmtSpeed = bytesPerSec => {
    if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return "0.00 MB/s";
    if (bytesPerSec >= 1024 * 1024) return (bytesPerSec / (1024 * 1024)).toFixed(2) + " MB/s";
    return (bytesPerSec / 1024).toFixed(0) + " KB/s";
  };

  const formatVideoRes = (w, h) => {
    const W = Number(w) || 0;
    const H = Number(h) || 0;
    if (!W && !H) return "Auto";
    if (W >= 3800 || H >= 2100) return "4K";
    if (W >= 2500 || H >= 1400) return "1440p";
    if (W >= 1800 || H >= 1000) return "1080p";
    if (W >= 1200 || H >= 700) return "720p";
    if (W >= 800 || H >= 460) return "480p";
    return (H || W) + "p";
  };

  if (statsBtn) {
    statsBtn.onclick = () => {
      if (activeMenu === "stats") {
        closePopover();
        return;
      }

      const card = document.createElement("div");
      card.className = "stats-card";

      const heading = document.createElement("div");
      heading.className = "stats-title";
      heading.textContent = "Estadísticas";
      card.appendChild(heading);

      const grid = document.createElement("div");
      grid.className = "stats-grid";

      const makeMetric = (label, initialVal) => {
        const cell = document.createElement("div");
        cell.className = "stats-cell";
        const l = document.createElement("div");
        l.className = "stats-label";
        l.textContent = label;
        const v = document.createElement("div");
        v.className = "stats-val";
        v.textContent = initialVal;
        cell.appendChild(l);
        cell.appendChild(v);
        grid.appendChild(cell);
        return v;
      };

      const vPeers = makeMetric("Espectadores", String(viewerTotal));
      const vSpeed = makeMetric("Velocidad", "—");
      const vDone = makeMetric("Completado", "0.0%");
      const vBuf = makeMetric("Buffer", "0s");
      const vPing = makeMetric("Latencia", "—");
      const vVideo = makeMetric("Vídeo", formatVideoRes(meta?.width, meta?.height) + (hwDecodeActive ? " • GPU" : ""));
      card.appendChild(grid);

      const idLabel = document.createElement("div");
      idLabel.className = "stats-label";
      idLabel.style.marginTop = "12px";
      idLabel.textContent = "ID del stream";
      card.appendChild(idLabel);

      const hashRow = document.createElement("div");
      hashRow.className = "stats-hash-row";
      const hashText = document.createElement("span");
      hashText.className = "stats-hash";
      hashText.textContent = TOKEN;
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "stats-copy";
      copyBtn.textContent = "Copiar";
      copyBtn.onclick = async e => {
        e.stopPropagation();
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(window.location.href);
            copyBtn.textContent = "Copiado";
            setTimeout(() => { copyBtn.textContent = "Copiar"; }, 1400);
          }
        } catch {}
      };
      hashRow.appendChild(hashText);
      hashRow.appendChild(copyBtn);
      card.appendChild(hashRow);

      openPopover("stats", statsBtn, [{ customEl: card }], false);

      const pollStats = async () => {
        if (activeMenu !== "stats") return;
        const t0 = performance.now();
        try {
          const resp = await fetch(STATS_URL, { cache: "no-store" });
          const rtt = Math.max(1, Math.round(performance.now() - t0));
          const data = await resp.json().catch(() => null);
          if (!data || activeMenu !== "stats") return;

          const now = Date.now();
          let speedMeasured = false;
          let speedBps = 0;
          if (prevStatsBytes !== null && now > prevStatsAt) {
            speedMeasured = true;
            const deltaBytes = Math.max(0, Number(data.bytesServed || 0) - prevStatsBytes);
            speedBps = (deltaBytes * 1000) / (now - prevStatsAt);
          }
          prevStatsBytes = Number(data.bytesServed || 0);
          prevStatsAt = now;

          let bufferedAhead = 0;
          let bufferedMax = 0;
          try {
            const curLocal = player.currentTime || 0;
            for (let i = 0; i < player.buffered.length; i++) {
              const s = player.buffered.start(i);
              const e = player.buffered.end(i);
              if (e > bufferedMax) bufferedMax = e;
              if (curLocal >= s - 1 && curLocal <= e + 1) {
                bufferedAhead = Math.max(bufferedAhead, e - curLocal);
              }
            }
          } catch {}

          const dur = totalDuration || (Number.isFinite(player.duration) ? player.duration : 0);
          const absBuffered = useStreamEndpoint ? (streamOffset + bufferedMax) : bufferedMax;
          const pct = dur > 0 ? Math.min(100, (absBuffered / dur) * 100) : 0;

          vPeers.textContent = String(Math.max(1, Number(data.viewers) || viewerTotal));
          if (speedMeasured) vSpeed.textContent = fmtSpeed(speedBps);
          vDone.textContent = pct.toFixed(1) + "%";
          vBuf.textContent = "+" + Math.round(bufferedAhead) + "s";
          vPing.textContent = rtt + " ms";
          const resTxt = formatVideoRes(meta?.width, meta?.height);
          const codecTxt = forceCompatH264 ? "H264" : (meta?.videoCodec ? meta.videoCodec.toUpperCase() : "Orig");
          vVideo.textContent = resTxt + " • " + codecTxt + (hwDecodeActive ? " HW" : "");
          vVideo.title = (meta?.width && meta?.height ? (meta.width + "×" + meta.height + " • ") : "")
            + (forceCompatH264 ? "Transcodificado HQ" : "Calidad original sin pérdida");
        } catch {}
      };

      void pollStats();
      statsTimer = setInterval(() => { void pollStats(); }, 1000);
    };
  }

  chapterBtn.onclick = () => {
    const chapters = meta?.chapters || [];
    const items = [];
    if (chapters.length) {
      items.push({ header: "Capítulos" });
      chapters.forEach(c => {
        items.push({
          label: c.title,
          badge: fmtTime(c.start),
          active: currentAbsTime() >= c.start && currentAbsTime() < c.end,
          onClick: () => { void seekTo(c.start); }
        });
      });
    }
    items.push({ header: "Velocidad" });
    [0.5, 0.75, 1, 1.25, 1.5, 2].forEach(r => {
      items.push({
        label: r + "x",
        active: currentRate === r,
        onClick: () => {
          if (currentRoom && !canControlRoom()) {
            showOsd("Controlado por el anfitrión", 1400);
            return;
          }
          currentRate = r;
          player.playbackRate = r;
          showOsd("Velocidad: " + r + "x", 900);
          if (currentRoom && canControlRoom()) {
            void roomAction("sync", {
              roomId: currentRoom.roomId,
              time: currentAbsTime(),
              paused: player.paused,
              rate: currentRate
            });
          }
        }
      });
    });
    openPopover("chapters", chapterBtn, items);
  };

  partyBtn.onclick = () => {
    const items = [
      {
        header: currentRoom
          ? (currentRoom.roomId + " • " + currentRoom.members + " / " + viewerTotal)
          : (viewerTotal + " viendo")
      }
    ];

    if (!currentRoom) {
      items.push({
        label: "Watch Together!",
        paths: [
          "M12 3a9 9 0 0 1 9 9h-2a7 7 0 0 0-7-7V3Zm0 4a5 5 0 0 1 5 5h-2a3 3 0 0 0-3-3V7Zm-4 7h8v2H8v-2Zm-3 4h14v2H5v-2Z"
        ],
        onClick: async () => {
          const data = await roomAction("create", {
            time: currentAbsTime(),
            paused: player.paused,
            rate: currentRate
          });
          if (data && data.room) {
            const shareUrl = buildPartyShareUrl(data.room.roomId);
            let copied = false;
            try {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(shareUrl);
                copied = true;
              }
            } catch {}
            showOsd(copied ? "Watch Together! (enlace copiado)" : "Watch Together!", 2200);
          }
        }
      });

      availableRooms.forEach(r => {
        items.push({
          label: "Unirse",
          badge: String(r.members),
          paths: ["M10 17l5-5-5-5v10Zm-6 2h12v2H4a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h12v2H4v14Z"],
          onClick: async () => {
            const data = await roomAction("join", { roomId: r.roomId });
            if (data && data.room) showOsd("Sincronizado", 1800);
          }
        });
      });
    } else {
      const iconBar = [
        {
          label: "Enlace",
          title: "Copiar enlace Watch Together!",
          paths: ["M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7a5 5 0 0 0 0 10h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1ZM8 13h8v-2H8v2Zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4a5 5 0 0 0 0-10Z"],
          onClick: async () => {
            const shareUrl = buildPartyShareUrl(currentRoom.roomId);
            try {
              if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(shareUrl);
                showOsd("Enlace copiado", 1600);
                return;
              }
            } catch {}
            showOsd("?party=" + currentRoom.roomId, 2400);
          }
        }
      ];

      if (currentRoom.isHost) {
        iconBar.push({
          label: currentRoom.allowAllControl ? "Todos" : "Host",
          title: currentRoom.allowAllControl ? "Todos pueden controlar" : "Solo anfitrión",
          active: Boolean(currentRoom.allowAllControl),
          paths: currentRoom.allowAllControl
            ? ["M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3Zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3Zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5Zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5Z"]
            : ["M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2Zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2Zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2Z"],
          onClick: () => {
            void roomAction("config", {
              roomId: currentRoom.roomId,
              allowAllControl: !currentRoom.allowAllControl
            });
            showOsd(!currentRoom.allowAllControl ? "Todos controlan" : "Solo anfitrión", 1600);
          }
        });
      } else {
        iconBar.push({
          label: "Sync",
          title: "Re-sincronizar",
          paths: ["M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46A7.93 7.93 0 0 0 20 12c0-4.42-3.58-8-8-8Zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74A7.93 7.93 0 0 0 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3Z"],
          onClick: () => {
            void roomAction("join", { roomId: currentRoom.roomId });
          }
        });
      }

      iconBar.push({
        label: "Salir",
        title: "Salir de Watch Together!",
        paths: ["M10.09 15.59 11.5 17l5-5-5-5-1.41 1.41L12.67 11H3v2h9.67l-2.58 2.59ZM19 3H5a2 2 0 0 0-2 2v4h2V5h14v14H5v-4H3v4a2 2 0 0 0 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2Z"],
        onClick: async () => {
          await roomAction("leave");
          currentRoom = null;
          lastSeenRoomRev = 0;
          setPartyUrlParam(null);
          showOsd("Sesión cerrada", 1400);
        }
      });

      items.push({ iconBar });
    }

    openPopover("party", partyBtn, items);
  };

  nativeBtn.onclick = () => {
    openPopover("native", nativeBtn, [
      { header: "Abrir en reproductor nativo" },
      {
        label: "Descargar .m3u (VLC / mpv / PotPlayer)",
        badge: ".m3u",
        onClick: () => {
          if (!player.paused && !(currentRoom && !canControlRoom())) {
            player.pause();
          }
          const a = document.createElement("a");
          a.href = M3U_URL;
          a.download = FILENAME.replace(/\\.[^.]+$/, "") + ".m3u";
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          showOsd("Lista .m3u descargada — ábrela con VLC, mpv o PotPlayer", 2800);
        }
      },
      {
        label: "Copiar enlace directo de stream",
        badge: "Ctrl+V / Ctrl+N",
        onClick: async () => {
          const directAbs = window.location.origin + DIRECT_URL;
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              await navigator.clipboard.writeText(directAbs);
              showOsd("URL directa copiada (pégala en mpv / VLC)", 2400);
              return;
            }
          } catch {}
          showOsd(directAbs, 3500);
        }
      }
    ]);
  };

  pipBtn.onclick = async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (player.requestPictureInPicture) await player.requestPictureInPicture();
    } catch {}
  };
  fsBtn.onclick = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.requestFullscreen?.();
  };

  stage.addEventListener("mousemove", revealOsc);
  stage.addEventListener("mouseleave", () => {
    if (!player.paused && !activeMenu && !isSeeking) stage.classList.add("idle");
  });
  document.addEventListener("mousedown", e => {
    if (activeMenu && !popover.contains(e.target) && !osc.contains(e.target)) {
      closePopover();
    }
  });

  const leaveViewerBeacon = () => {
    roomPollingStopped = true;
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    if (rpcTimer) clearInterval(rpcTimer);
    try {
      const payload = new Blob(
        [JSON.stringify({ action: "leave_viewer", viewerId: VIEWER_ID })],
        { type: "application/json" }
      );
      navigator.sendBeacon(ROOM_URL, payload);
    } catch {}
    if (rpcBridgeConnected) {
      try {
        const clearPayload = new Blob(
          [JSON.stringify({ action: "clear", sessionId: VIEWER_ID })],
          { type: "text/plain;charset=UTF-8" }
        );
        navigator.sendBeacon(RPC_BRIDGE_URL, clearPayload);
      } catch {}
    }
    if (rpcSameOriginAccepted) {
      try {
        const clearPayload = new Blob(
          [JSON.stringify({ action: "clear", sessionId: VIEWER_ID })],
          { type: "application/json" }
        );
        navigator.sendBeacon(RPC_SAME_ORIGIN_URL, clearPayload);
      } catch {}
    }
  };
  window.addEventListener("pagehide", leaveViewerBeacon);
  window.addEventListener("beforeunload", leaveViewerBeacon);

  document.addEventListener("keydown", e => {
    const key = e.key.toLowerCase();
    if (e.code === "Space" || key === "k") { e.preventDefault(); togglePlay(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); back5Btn.click(); }
    else if (e.key === "ArrowRight") { e.preventDefault(); fwd5Btn.click(); }
    else if (key === "j") { e.preventDefault(); void seekTo(currentAbsTime() - 10); showOsd("-10s", 900); }
    else if (key === "l") { e.preventDefault(); void seekTo(currentAbsTime() + 10); showOsd("+10s", 900); }
    else if (key === "s") {
      const skip = findSkipChapter(currentAbsTime());
      if (skip) { e.preventDefault(); skipFloat.click(); }
    } else if (key === "z") { e.preventDefault(); adjustSubOffset(e.shiftKey ? -0.5 : -0.1); }
    else if (key === "x") { e.preventDefault(); adjustSubOffset(e.shiftKey ? 0.5 : 0.1); }
    else if (key === "c") {
      e.preventDefault();
      const list = meta?.subtitleTracks || [];
      if (!list.length) return;
      if (currentSubIdx >= 0) void selectSubtitleTrack(-1);
      else void selectSubtitleTrack((list.find(t => t.isDefault) || list[0]).index);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      waitingForSoundGesture = false;
      player.muted = false;
      desiredVolume = Math.min(1, player.volume + 0.05);
      player.volume = desiredVolume;
      try { localStorage.setItem("dp2p_vol", String(desiredVolume)); } catch {}
      syncVolumeUI();
      showOsd("Volumen: " + Math.round(desiredVolume * 100) + "%", 900);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      waitingForSoundGesture = false;
      desiredVolume = Math.max(0, player.volume - 0.05);
      player.volume = desiredVolume;
      try { localStorage.setItem("dp2p_vol", String(desiredVolume)); } catch {}
      syncVolumeUI();
      showOsd("Volumen: " + Math.round(desiredVolume * 100) + "%", 900);
    } else if (key === "m") { e.preventDefault(); muteBtn.click(); }
    else if (key === "f") { e.preventDefault(); fsBtn.click(); }
    else if (e.key === "Escape") { if (syncModeActive) exitSyncMode(); else closePopover(); }
  });

  const initPlayback = async metaData => {
    meta = metaData;
    let initSubTrack = -1;

    if (meta) {
      totalDuration = Number(meta.duration) || 0;
      if (meta.tmdb && meta.tmdb.title) {
        const displayTitle = meta.tmdb.epInfo
          ? (meta.tmdb.title + " — " + meta.tmdb.epInfo)
          : meta.tmdb.title;
        if (oscTitle) oscTitle.textContent = displayTitle;
        document.title = displayTitle + " — mpv / DiscordP2P";
      }
      if (Array.isArray(meta.audioTracks) && meta.audioTracks.length > 0) {
        const defAudio = meta.audioTracks.find(t => t.isDefault) || meta.audioTracks[0];
        currentAudioIdx = defAudio.index;
        audioBtn.style.opacity = meta.audioTracks.length > 1 ? "1" : "0.65";
      }

      if (Array.isArray(meta.subtitleTracks) && meta.subtitleTracks.length > 0) {
        const defSub = meta.subtitleTracks.find(t => t.isDefault) || meta.subtitleTracks[0];
        initSubTrack = defSub.index;
      }

      const cap = await probeBrowserCodecAndHardware(meta.videoCodec, meta.width, meta.height);
      hwDecodeActive = cap.powerEfficient;
      useStreamEndpoint = !meta.directPlayable || currentAudioIdx !== 0;
      if (!cap.supported) {
        forceCompatH264 = true;
        useStreamEndpoint = true;
      }

      updateTimeUI();
      updateInfoSummary();
    }
    metaResolved = true;

    const reqStartMs = Date.now();
    let startAtSec = 0;
    let startPaused = false;

    if (initialPartyCode) {
      try {
        const resp = await fetch(ROOM_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "join", viewerId: VIEWER_ID, roomId: initialPartyCode })
        });
        const data = await resp.json().catch(() => null);
        if (data) updatePresenceUI(data);
        if (resp.ok && data && data.room) {
          currentRoom = data.room;
          lastSeenRoomRev = Number(data.room.revision) || 1;
          startAtSec = computeRoomTargetTime(data.room, reqStartMs);
          startPaused = Boolean(data.room.paused);
          currentRate = Number(data.room.playbackRate) || 1;
          lastSyncSeekAt = Date.now();
          showOsd("Watch Together! sincronizado", 2200);
        } else {
          setPartyUrlParam(null);
          showOsd("La sesión Watch Together! ha terminado", 2200);
        }
      } catch {}
    } else {
      await roomAction("heartbeat");
    }

    isApplyingRemoteSync = true;
    if (!useStreamEndpoint && !forceCompatH264 && currentAudioIdx === 0) {
      if (!hasStartedPlayback) {
        await loadSourceAt(startAtSec, true);
      }
    } else {
      streamOffset = startAtSec;
      if (hasStartedPlayback && player.src && player.src.includes("/dl/")) {
        await loadSourceAt(currentAbsTime(), player.paused);
      }
      updateTimeUI();
    }
    syncPlayUI();
    setTimeout(() => { isApplyingRemoteSync = false; }, 300);

    if (initSubTrack >= 0) {
      void selectSubtitleTrack(initSubTrack, true);
      setTimeout(prefetchOtherSubtitles, 500);
    }

    scheduleHeartbeat();
    void pushLocalRpc(true);
    scheduleRpcUpdates();
  };

  metaReadyPromise = fetch(META_URL)
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null)
    .then(data => initPlayback(data));
})();`;

export function renderWatchPlayerHtml(params: {
    token: string;
    filename: string;
    size: number;
}): string {
    const safeTitle = escapeHtml(params.filename);
    const safeToken = escapeHtml(params.token);
    const safeSize = escapeHtml(formatBytes(params.size));
    const encodedName = encodeURIComponent(params.filename);
    const rawDownloadUrl = `/dl/${encodeURIComponent(params.token)}/${encodedName}?download=1`;

    return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle} — mpv / DiscordP2P</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    background: #000;
    color: #f4f4f5;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    overflow: hidden;
    user-select: none;
  }
  .stage {
    position: relative;
    width: 100vw;
    height: 100vh;
    background: #000;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
  }
  .stage.idle { cursor: none; }
  video {
    width: 100%;
    height: 100%;
    object-fit: contain;
    background: #000;
    outline: none;
    transition: transform 180ms ease;
  }
  .sub-overlay {
    position: absolute;
    left: 6%;
    right: 6%;
    bottom: calc(112px + var(--sub-pos, 0px));
    text-align: center;
    font-size: calc(clamp(17px, 2.5vw, 29px) * var(--sub-scale, 1));
    font-weight: 600;
    line-height: 1.35;
    color: #fff;
    pointer-events: none;
    z-index: 4;
    display: none;
    transition: bottom 200ms ease;
    text-shadow:
      0 2px 6px rgba(0,0,0,0.95),
      -1.5px -1.5px 0 #000,
      1.5px -1.5px 0 #000,
      -1.5px 1.5px 0 #000,
      1.5px 1.5px 0 #000,
      0 0 12px rgba(0,0,0,0.85);
  }
  .stage.idle .sub-overlay,
  .stage.sync-mode .sub-overlay { bottom: calc(34px + var(--sub-pos, 0px)); }
  .stage.sync-mode .osc,
  .stage.sync-mode .top-actions,
  .stage.sync-mode .skip-float,
  .stage.sync-mode .osd,
  .stage.sync-mode .popover {
    opacity: 0 !important;
    pointer-events: none !important;
  }
  .sync-bar {
    position: absolute;
    top: 22px;
    left: 50%;
    transform: translateX(-50%);
    display: none;
    align-items: center;
    gap: 8px;
    padding: 8px 12px;
    border-radius: 999px;
    background: rgba(14, 15, 20, 0.9);
    backdrop-filter: blur(12px);
    box-shadow: 0 8px 28px rgba(0,0,0,0.65);
    z-index: 9;
  }
  .stage.sync-mode .sync-bar { display: flex; }
  .sync-step {
    width: 36px;
    height: 36px;
    border-radius: 999px;
    border: none;
    background: rgba(255,255,255,0.1);
    color: #fff;
    font-size: 20px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .sync-step:hover { background: rgba(245, 158, 11, 0.9); color: #111; }
  .sync-step:active { transform: scale(0.94); }
  .sync-val {
    min-width: 72px;
    padding: 6px 10px;
    border: none;
    border-radius: 999px;
    background: transparent;
    color: #f59e0b;
    font-size: 16px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
    font-family: inherit;
  }
  .sync-val:hover { background: rgba(255,255,255,0.08); }
  .sync-done {
    width: 30px;
    height: 30px;
    margin-left: 4px;
    border-radius: 999px;
    border: none;
    background: transparent;
    color: rgba(255,255,255,0.68);
    font-size: 14px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .sync-done:hover { background: rgba(255,255,255,0.12); color: #fff; }
  .osd {
    position: absolute;
    top: 22px;
    left: 26px;
    font-size: 16px;
    font-weight: 500;
    color: #fff;
    text-shadow: 0 2px 8px rgba(0,0,0,0.9);
    opacity: 0;
    transition: opacity 160ms ease;
    pointer-events: none;
    z-index: 6;
  }
  .osd.visible { opacity: 1; }
  .skip-float {
    position: absolute;
    right: 28px;
    bottom: 114px;
    padding: 13px 26px;
    border-radius: 10px;
    border: 1.5px solid rgba(255,255,255,0.45);
    background: rgba(14,15,20,0.86);
    backdrop-filter: blur(8px);
    color: #fff;
    font-size: 16px;
    font-weight: 700;
    letter-spacing: 0.01em;
    box-shadow: 0 8px 26px rgba(0,0,0,0.6);
    cursor: pointer;
    opacity: 0;
    transform: translateY(6px);
    pointer-events: none;
    transition: opacity 180ms ease, bottom 200ms ease, transform 180ms ease, background 120ms ease, border-color 120ms ease;
    z-index: 7;
  }
  .stage.idle .skip-float { bottom: 32px; }
  .skip-float.visible { opacity: 1; transform: translateY(0); pointer-events: auto; }
  .skip-float:hover { background: #f59e0b; color: #111; border-color: transparent; }
  .osc {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 56px 22px 14px;
    background: linear-gradient(to top, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.48) 55%, rgba(0,0,0,0) 100%);
    display: flex;
    flex-direction: column;
    gap: 10px;
    opacity: 1;
    transition: opacity 220ms ease;
    z-index: 5;
  }
  .stage.idle .osc {
    opacity: 0;
    pointer-events: none;
  }
  .osc-title {
    font-size: 16px;
    font-weight: 500;
    color: #fff;
    text-shadow: 0 1px 4px rgba(0,0,0,0.9);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .seek-wrap {
    position: relative;
    width: 100%;
    height: 16px;
    display: flex;
    align-items: center;
    cursor: pointer;
  }
  .seek-track {
    position: relative;
    width: 100%;
    height: 3px;
    border-radius: 999px;
    background: rgba(255,255,255,0.28);
    transition: height 120ms ease;
  }
  .seek-wrap:hover .seek-track { height: 5px; }
  .seek-fill {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 0%;
    border-radius: 999px;
    background: #f59e0b;
  }
  .seek-thumb {
    position: absolute;
    top: 50%;
    left: 0%;
    width: 13px;
    height: 13px;
    border-radius: 999px;
    background: #f59e0b;
    transform: translate(-50%, -50%) scale(0.85);
    box-shadow: 0 0 8px rgba(0,0,0,0.7);
    transition: transform 120ms ease;
  }
  .seek-wrap:hover .seek-thumb { transform: translate(-50%, -50%) scale(1.1); }
  .hover-time {
    position: absolute;
    bottom: 20px;
    transform: translateX(-50%);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: #fff;
    text-shadow: 0 1px 4px #000;
    display: none;
    pointer-events: none;
  }
  .osc-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .osc-group {
    display: flex;
    align-items: center;
    gap: 14px;
  }
  .osc-center {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 20px;
  }
  .icon-btn {
    background: transparent;
    border: none;
    padding: 4px;
    margin: 0;
    color: rgba(255,255,255,0.9);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    transition: color 120ms ease, transform 120ms ease;
  }
  .icon-btn:hover { color: #fff; transform: scale(1.08); }
  .icon-btn.accent { color: #f59e0b; }
  .party-btn { gap: 5px; }
  .viewer-count {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }
  .party-btn.has-live .viewer-count::after {
    content: "";
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-left: 4px;
    border-radius: 999px;
    background: #f59e0b;
    vertical-align: middle;
  }
  .vol-slider {
    width: 68px;
    height: 3px;
    appearance: none;
    -webkit-appearance: none;
    background: linear-gradient(to right, #fff var(--vol-pct, 50%), rgba(255,255,255,0.28) var(--vol-pct, 50%));
    border-radius: 999px;
    outline: none;
    cursor: pointer;
  }
  .vol-slider::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 11px;
    height: 11px;
    border-radius: 999px;
    background: #fff;
    cursor: pointer;
  }
  .vol-slider::-moz-range-thumb {
    width: 11px;
    height: 11px;
    border: none;
    border-radius: 999px;
    background: #fff;
    cursor: pointer;
  }
  .time-text {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: rgba(255,255,255,0.88);
    text-shadow: 0 1px 3px #000;
  }
  .info-line {
    font-size: 11px;
    color: rgba(255,255,255,0.55);
    display: none;
  }
  .popover {
    position: absolute;
    bottom: 66px;
    min-width: 245px;
    max-width: 340px;
    max-height: 55vh;
    overflow-y: auto;
    padding: 6px;
    border-radius: 8px;
    background: rgba(14, 15, 19, 0.92);
    backdrop-filter: blur(12px);
    display: none;
    flex-direction: column;
    gap: 2px;
    z-index: 8;
  }
  .popover.open { display: flex; }
  .popover.wide { max-width: 390px; }
  .pop-sub-grid {
    display: flex;
    align-items: stretch;
    gap: 8px;
    min-width: 320px;
  }
  .pop-sub-list {
    flex: 1.15;
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 46vh;
    overflow-y: auto;
  }
  .pop-sub-controls {
    width: 142px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-left: 8px;
    border-left: 1px solid rgba(255,255,255,0.08);
  }
  .sub-ctrl-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0 4px;
  }
  .sub-ctrl-label {
    font-size: 11px;
    color: rgba(255,255,255,0.58);
  }
  .sub-ctrl-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
  }
  .sub-ctrl-btn {
    width: 30px;
    height: 26px;
    border: none;
    border-radius: 5px;
    background: rgba(255,255,255,0.1);
    color: #fff;
    font-size: 16px;
    font-weight: 600;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    font-family: inherit;
  }
  .sub-ctrl-btn:hover { background: rgba(245,158,11,0.9); color: #111; }
  .sub-ctrl-val {
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    color: #f4f4f5;
    min-width: 38px;
    text-align: center;
  }
  .sub-sync-launch {
    margin: 4px 4px 2px;
    padding: 8px 10px;
    border: none;
    border-radius: 6px;
    background: rgba(245, 158, 11, 0.16);
    color: #f59e0b;
    font-size: 12px;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
  }
  .sub-sync-launch:hover { background: rgba(245, 158, 11, 0.92); color: #111; }
  .stats-card {
    padding: 10px 12px;
    min-width: 320px;
  }
  .stats-title {
    font-size: 15px;
    font-weight: 700;
    color: #fff;
    margin-bottom: 12px;
  }
  .stats-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 12px 10px;
  }
  .stats-cell {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .stats-label {
    font-size: 11px;
    color: rgba(255,255,255,0.52);
  }
  .stats-val {
    font-size: 14px;
    font-weight: 700;
    color: #fff;
    font-variant-numeric: tabular-nums;
  }
  .stats-hash-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid rgba(255,255,255,0.08);
  }
  .stats-hash {
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    font-size: 12px;
    color: rgba(255,255,255,0.84);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .stats-copy {
    border: none;
    background: transparent;
    color: rgba(255,255,255,0.72);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
    font-family: inherit;
  }
  .stats-copy:hover { color: #f59e0b; }
  .pop-head {
    padding: 6px 10px 4px;
    font-size: 11px;
    font-weight: 700;
    color: rgba(255,255,255,0.5);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .pop-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    padding: 7px 10px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: #e5e7eb;
    font-size: 13px;
    text-align: left;
    cursor: pointer;
    font-family: inherit;
  }
  .pop-item:hover { background: rgba(255,255,255,0.1); }
  .pop-item.active { color: #f59e0b; font-weight: 600; }
  .pop-item-left {
    display: inline-flex;
    align-items: center;
    gap: 8px;
  }
  .pop-badge {
    font-size: 11px;
    color: rgba(255,255,255,0.5);
    flex-shrink: 0;
  }
  .pop-icon-bar {
    display: flex;
    align-items: stretch;
    gap: 4px;
    padding: 4px 2px 2px;
  }
  .pop-icon-tile {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-width: 54px;
    padding: 8px 6px;
    border: none;
    border-radius: 6px;
    background: rgba(255,255,255,0.06);
    color: #e5e7eb;
    font-size: 11px;
    font-family: inherit;
    cursor: pointer;
  }
  .pop-icon-tile:hover { background: rgba(255,255,255,0.14); color: #fff; }
  .pop-icon-tile.active { color: #f59e0b; background: rgba(245,158,11,0.16); }
  .top-actions {
    position: absolute;
    top: 18px;
    right: 22px;
    display: flex;
    align-items: center;
    gap: 14px;
    z-index: 6;
    opacity: 1;
    transition: opacity 220ms ease;
    filter: drop-shadow(0 1px 4px rgba(0,0,0,0.85));
  }
  .stage.idle .top-actions {
    opacity: 0;
    pointer-events: none;
  }
  .center-play {
    position: absolute;
    left: 50%;
    top: 50%;
    transform: translate(-50%, -50%);
    width: 82px;
    height: 82px;
    border-radius: 999px;
    border: 2px solid rgba(255,255,255,0.45);
    background: rgba(14, 15, 20, 0.72);
    backdrop-filter: blur(8px);
    color: #fff;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    z-index: 7;
    box-shadow: 0 12px 36px rgba(0,0,0,0.65);
    transition: transform 150ms ease, background 150ms ease, border-color 150ms ease, opacity 180ms ease;
  }
  .center-play:hover {
    transform: translate(-50%, -50%) scale(1.08);
    background: rgba(245, 158, 11, 0.92);
    border-color: transparent;
    color: #111;
  }
  .center-play.hidden {
    opacity: 0;
    pointer-events: none;
    transform: translate(-50%, -50%) scale(0.92);
  }
  .pop-sync {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px 10px 8px;
    border-bottom: 1px solid rgba(255,255,255,0.08);
    margin-bottom: 4px;
  }
  .pop-sync-val {
    font-size: 12px;
    color: rgba(255,255,255,0.75);
    font-variant-numeric: tabular-nums;
  }
  .pop-sync-btns {
    display: flex;
    gap: 4px;
  }
  .pop-sync-btn {
    flex: 1;
    padding: 4px 6px;
    border: none;
    border-radius: 4px;
    background: rgba(255,255,255,0.09);
    color: #f4f4f5;
    font-size: 11px;
    font-family: inherit;
    cursor: pointer;
  }
  .pop-sync-btn:hover { background: rgba(245,158,11,0.85); color: #111; }
  @media (max-width: 720px) {
    .osc-center { position: static; transform: none; gap: 10px; }
    .osc-group { gap: 8px; }
    .vol-slider { display: none; }
    .time-text { font-size: 11px; }
  }
</style>
</head>
<body>
  <div class="stage" id="stage">
    <div id="watchApp" data-token="${safeToken}" data-filename="${safeTitle}" data-filesize="${safeSize}" style="display:none"></div>
    <div class="osd" id="statusPill"></div>
    <div class="sync-bar" id="syncBar">
      <button class="sync-step" id="syncMinus" type="button" title="Retrasar subtítulos (mantener para acelerar)">−</button>
      <button class="sync-val" id="syncVal" type="button" title="Restablecer a 0.0s">0.0s</button>
      <button class="sync-step" id="syncPlus" type="button" title="Adelantar subtítulos (mantener para acelerar)">+</button>
      <button class="sync-done" id="syncDone" type="button" title="Cerrar modo sincronía (Esc)" aria-label="Cerrar"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
    </div>
    <div class="top-actions" id="topActions">
      <a class="icon-btn" href="${escapeHtml(rawDownloadUrl)}" download="${safeTitle}" title="Descargar archivo original">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v14"/><path d="m6 12 6 6 6-6"/></svg>
      </a>
    </div>
    <video id="player" playsinline preload="metadata"></video>
    <button class="center-play" id="centerPlay" type="button" aria-label="Reproducir">
      <svg width="36" height="36" viewBox="0 0 24 24" fill="currentColor" style="margin-left:3px"><path d="M8 5v14l11-7-11-7Z"/></svg>
    </button>
    <div class="sub-overlay" id="subOverlay"></div>
    <button class="skip-float" id="skipFloat" type="button">Saltar Intro</button>

    <div class="popover" id="popover"></div>

    <div class="osc" id="osc">
      <div class="osc-title" id="oscTitle">${safeTitle}</div>

      <div class="seek-wrap" id="seekWrap">
        <div class="hover-time" id="hoverTime">00:00</div>
        <div class="seek-track">
          <div class="seek-fill" id="seekFill"></div>
          <div class="seek-thumb" id="seekThumb"></div>
        </div>
      </div>

      <div class="osc-row">
        <div class="osc-group">
          <button class="icon-btn" id="chapterBtn" type="button" title="Capítulos y velocidad">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M3 6h18v2H3V6Zm0 5h18v2H3v-2Zm0 5h12v2H3v-2Z"/></svg>
          </button>
          <button class="icon-btn" id="audioBtn" type="button" title="Pista de audio">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3a9 9 0 0 0-9 9v7c0 1.1.9 2 2 2h4v-8H5v-1a7 7 0 0 1 14 0v1h-4v8h4a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9Z"/></svg>
          </button>
          <button class="icon-btn" id="subBtn" type="button" title="Subtítulos y sincronía (C / Z / X)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2Zm0 14H4V6h16v12ZM6 10h2v2H6v-2Zm0 4h8v2H6v-2Zm10 0h2v2h-2v-2Zm-6-4h8v2h-8v-2Z"/></svg>
          </button>
          <button class="icon-btn" id="muteBtn" type="button" title="Silenciar (M)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M3 9v6h4l5 5V4L7 9H3Zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02ZM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77Z"/></svg>
          </button>
          <input class="vol-slider" id="volSlider" type="range" min="0" max="1" step="0.02" value="0.5" title="Volumen">
          <span class="time-text" id="timeText">00:00 / 00:00</span>
        </div>

        <div class="osc-center">
          <button class="icon-btn" id="prevBtn" type="button" title="Capítulo anterior / Inicio">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6V6Zm3.5 6 8.5 6V6l-8.5 6Z"/></svg>
          </button>
          <button class="icon-btn" id="back5Btn" type="button" title="Retroceder 5s (←)">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor"><path d="M12.5 8c-2.65 0-5.05 1-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8Z"/></svg>
          </button>
          <button class="icon-btn" id="playBtn" type="button" title="Play / Pausa (Espacio)">
            <svg id="iconPlay" width="26" height="26" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7-11-7Z"/></svg>
            <svg id="iconPause" width="26" height="26" viewBox="0 0 24 24" fill="currentColor" style="display:none"><path d="M6 5h4v14H6V5Zm8 0h4v14h-4V5Z"/></svg>
          </button>
          <button class="icon-btn" id="fwd5Btn" type="button" title="Adelantar 5s (→)">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor"><path d="M11.5 8c2.65 0 5.05 1 6.9 2.6L22 7v9h-9l3.62-3.62A7.96 7.96 0 0 0 11.5 10.5c-3.54 0-6.55 2.31-7.6 5.5l-2.37-.78C2.92 11.03 6.85 8 11.5 8Z"/></svg>
          </button>
        </div>

        <div class="osc-group">
          <button class="icon-btn party-btn" id="partyBtn" type="button" title="Watch Together!">
            <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor"><path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5s-3 1.34-3 3 1.34 3 3 3Zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5 5 6.34 5 8s1.34 3 3 3Zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5Zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5Z"/></svg>
            <span class="viewer-count" id="viewerCount">1</span>
          </button>
          <button class="icon-btn" id="statsBtn" type="button" title="Estadísticas de red">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a14 14 0 0 0 0 18M12 3a14 14 0 0 1 0 18"/></svg>
          </button>
          <button class="icon-btn" id="aspectBtn" type="button" title="Modo de pantalla (Original / Recortar / Estirar / Zoom)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 10h2v4H8M16 14h-2v-4h2"/></svg>
          </button>
          <button class="icon-btn" id="nativeBtn" type="button" title="Abrir en reproductor nativo (VLC / mpv)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </button>
          <button class="icon-btn" id="pipBtn" type="button" title="Picture-in-Picture">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M19 7h-8v6h8V7Zm2-4H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm0 16H3V5h18v14Z"/></svg>
          </button>
          <button class="icon-btn" id="fsBtn" type="button" title="Pantalla completa (F)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3Zm-2-4h2V7h3V5H5v5Zm12 7h-3v2h5v-5h-2v3ZM14 5v2h3v3h2V5h-5Z"/></svg>
          </button>
        </div>
      </div>
      <div class="info-line" id="infoText"></div>
    </div>
  </div>
  <script src="/watch.js" defer></script>
</body>
</html>`;
}
