import { escapeHtml, formatBytes } from "./nativeUtils";

export const WATCH_PLAYER_JS = `(() => {
  const root = document.getElementById("watchApp");
  if (!root) return;
  const TOKEN = root.dataset.token || "";
  const FILENAME = root.dataset.filename || "video";
  const FILE_SIZE = root.dataset.filesize || "";
  const INITIAL_KIND = root.dataset.kind || "video";
  const AUTH_TOKEN = (() => {
    try { return new URLSearchParams(window.location.search).get("auth") || ""; } catch { return ""; }
  })();
  const ENTRY_PATH = (() => {
    try { return new URLSearchParams(window.location.search).get("entry") || ""; } catch { return ""; }
  })();
  const authParam = AUTH_TOKEN ? ("auth=" + encodeURIComponent(AUTH_TOKEN)) : "";
  const entryParam = ENTRY_PATH ? ("entry=" + encodeURIComponent(ENTRY_PATH)) : "";
  const appendQuery = (url, qs) => {
    if (!qs) return url;
    return url + (url.includes("?") ? "&" : "?") + qs;
  };
  const withAuth = url => appendQuery(url, authParam);
  const withEntry = url => appendQuery(url, entryParam);

  const encodedName = encodeURIComponent(FILENAME);
  const encodedToken = encodeURIComponent(TOKEN);
  const APP_BASE = (() => {
    try {
      const m = /^(.*?\\/p2p\\/app)(?:\\/|$)/i.exec(window.location.pathname || "");
      return m ? m[1] : "";
    } catch {
      return "";
    }
  })();
  const DIRECT_URL = ENTRY_PATH
    ? withAuth(APP_BASE + "/dl-entry/" + encodedToken + "?path=" + encodeURIComponent(ENTRY_PATH) + "&inline=1")
    : withAuth(APP_BASE + "/dl/" + encodedToken + "/" + encodedName + "?inline=1");
  const META_URL = withAuth(withEntry(APP_BASE + "/meta/" + encodedToken));
  const OSUBS_URL = withAuth(withEntry(APP_BASE + "/osubs/" + encodedToken));
  const PREVIEW_BASE = APP_BASE + "/preview/" + encodedToken;
  const STREAM_BASE = APP_BASE + "/stream/" + encodedToken;
  const HLS_BASE = APP_BASE + "/hls/" + encodedToken;
  const ROOM_URL = APP_BASE + "/room/" + encodedToken;
  const ROOM_EVENTS_URL = APP_BASE + "/room/" + encodedToken + "/events";
  const STATS_URL = APP_BASE + "/stats/" + encodedToken;
  const M3U_URL = withAuth(APP_BASE + "/m3u/" + encodedToken + "/" + encodedName + ".m3u");
  const RPC_BRIDGE_URL = "http://127.0.0.1:6489/rpc";
  const RPC_SAME_ORIGIN_URL = APP_BASE + "/rpc-local/" + encodedToken;

  const dlCircleBtn = document.getElementById("dlCircleBtn");
  const backExplorerBtn = document.getElementById("backExplorerBtn");
  if (dlCircleBtn && APP_BASE && !ENTRY_PATH) {
    const rawHref = dlCircleBtn.getAttribute("href") || "";
    if (rawHref.startsWith("/") && !rawHref.startsWith(APP_BASE + "/")) {
      dlCircleBtn.href = APP_BASE + rawHref;
    }
  }
  if (ENTRY_PATH) {
    if (dlCircleBtn) {
      dlCircleBtn.href = withAuth(APP_BASE + "/dl-entry/" + encodedToken + "?path=" + encodeURIComponent(ENTRY_PATH));
      dlCircleBtn.setAttribute("download", FILENAME);
    }
    if (backExplorerBtn) {
      backExplorerBtn.href = withAuth(APP_BASE + "/watch/" + encodedToken);
      backExplorerBtn.style.display = "inline-flex";
    }
  }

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
  const qualityBtn = document.getElementById("qualityBtn");
  const subBtn = document.getElementById("subBtn");
  const partyBtn = document.getElementById("partyBtn");
  const lockCtrlBtn = document.getElementById("lockCtrlBtn");
  const posterBackdrop = document.getElementById("posterBackdrop");
  const posterBg = document.getElementById("posterBg");
  const posterImg = document.getElementById("posterImg");
  const posterMeta = document.getElementById("posterMeta");
  const viewerCountEl = document.getElementById("viewerCount");
  const statsBtn = document.getElementById("statsBtn");
  const aspectBtn = document.getElementById("aspectBtn");
  const nativeBtn = document.getElementById("nativeBtn");
  const pipBtn = document.getElementById("pipBtn");
  const mobileMoreBtn = document.getElementById("mobileMoreBtn");
  const fsBtn = document.getElementById("fsBtn");
  const syncBar = document.getElementById("syncBar");
  const syncPlayBtn = document.getElementById("syncPlayBtn");
  const syncIconPlay = document.getElementById("syncIconPlay");
  const syncIconPause = document.getElementById("syncIconPause");
  const syncMinus = document.getElementById("syncMinus");
  const syncVal = document.getElementById("syncVal");
  const syncPlus = document.getElementById("syncPlus");
  const syncDone = document.getElementById("syncDone");
  const skipFloat = document.getElementById("skipFloat");
  const resumePill = document.getElementById("resumePill");
  const resumeBtn = document.getElementById("resumeBtn");
  const resumeDismiss = document.getElementById("resumeDismiss");
  const subFileInput = document.getElementById("subFileInput");
  const viewerPanel = document.getElementById("viewerPanel");
  const popover = document.getElementById("popover");
  const infoText = document.getElementById("infoText");

  const IS_NON_NATIVE_CONTAINER = /\\.(mkv|avi|ts|m2ts|wmv|flv)$/i.test(FILENAME);
  let viewerKind = INITIAL_KIND || "video";
  let meta = null;
  let metaResolved = false;
  let metaReadyPromise = null;
  let totalDuration = 0;
  let streamOffset = 0;
  let useStreamEndpoint = IS_NON_NATIVE_CONTAINER;
  let useHlsEndpoint = false;
  let hlsInstance = null;
  let hlsScriptPromise = null;
  let forceCompatH264 = false;
  let currentQuality = "orig";
  let hwDecodeActive = false;
  let currentAudioIdx = 0;
  let currentSubIdx = -1;
  let selectedSubLang = "";
  let openSubsLoaded = false;
  let openSubsTracks = [];
  let localSubTracks = [];
  let audioCtx = null;
  let analyserNode = null;
  let waveRaf = 0;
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
  let roomEventSource = null;
  let sseConnected = false;
  let lastAckedBarrierId = 0;
  let lockToggleBusy = false;
  let prevViewerCanControl = null;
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
    if (syncIconPlay) syncIconPlay.style.display = paused ? "block" : "none";
    if (syncIconPause) syncIconPause.style.display = paused ? "none" : "block";
    try {
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = paused ? "paused" : "playing";
        if (typeof navigator.mediaSession.setPositionState === "function" && totalDuration > 0 && Number.isFinite(totalDuration)) {
          const cur = Math.min(totalDuration, Math.max(0, currentAbsTime()));
          navigator.mediaSession.setPositionState({
            duration: totalDuration,
            playbackRate: player.playbackRate || 1,
            position: cur
          });
        }
      }
    } catch {}
    revealOsc();
  };

  const setupMediaSession = () => {
    if (!("mediaSession" in navigator)) return;
    try {
      if (typeof MediaMetadata !== "undefined") {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: FILENAME,
          artist: "DiscordP2P",
          artwork: [
            { src: withAuth(PREVIEW_BASE + "?kind=cover"), sizes: "512x512", type: "image/jpeg" }
          ]
        });
      }
      const setH = (act, fn) => {
        try { navigator.mediaSession.setActionHandler(act, fn); } catch {}
      };
      setH("play", () => {
        if (player.paused) playBtn.click();
      });
      setH("pause", () => {
        if (!player.paused) playBtn.click();
      });
      setH("seekbackward", details => {
        const off = (details && Number.isFinite(details.seekOffset)) ? details.seekOffset : 10;
        void seekTo(Math.max(0, currentAbsTime() - off));
      });
      setH("seekforward", details => {
        const off = (details && Number.isFinite(details.seekOffset)) ? details.seekOffset : 10;
        void seekTo(currentAbsTime() + off);
      });
      setH("seekto", details => {
        if (details && Number.isFinite(details.seekTime)) {
          void seekTo(details.seekTime);
        }
      });
    } catch {}
  };
  setupMediaSession();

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

  const getAllSubTracks = () => {
    const nat = (meta && Array.isArray(meta.subtitleTracks))
      ? meta.subtitleTracks.map(t => ({
          ...t,
          origin: t.origin || "native",
          languageGroup: t.languageGroup || String(t.label || "Subtítulo").replace(/\\s*\\(Forzados\\)\\s*$/i, "").replace(/\\s+\\d+$/, "").trim() || "Otro",
          variantLabel: t.variantLabel || "Pista integrada"
        }))
      : [];
    return [...nat, ...openSubsTracks, ...localSubTracks];
  };

  const convertRawSubToVtt = raw => {
    const clean = String(raw || "").replace(/^\\uFEFF/, "").replace(/\\r\\n/g, "\\n").replace(/\\r/g, "\\n");
    if (/^WEBVTT\\b/i.test(clean.trimStart())) return clean;
    if (clean.includes("[Script Info]") && clean.includes("Dialogue:")) {
      const out = ["WEBVTT", ""];
      const fmtAss = t => {
        const m = /^(\\d+):(\\d{2}):(\\d{2})\\.(\\d{2})$/.exec(t.trim());
        if (!m) return null;
        return String(Number(m[1])).padStart(2, "0") + ":" + m[2] + ":" + m[3] + "." + m[4] + "0";
      };
      clean.split("\\n").forEach(line => {
        if (!line.startsWith("Dialogue:")) return;
        const p = line.slice(9).split(",");
        if (p.length < 10) return;
        const s = fmtAss(p[1]);
        const e = fmtAss(p[2]);
        if (!s || !e) return;
        const txt = p.slice(9).join(",").replace(/\\{\\\\[^}]+\\}/g, "").replace(/\\\\N/g, "\\n").trim();
        if (txt) out.push(s + " --> " + e, txt, "");
      });
      return out.join("\\n");
    }
    const blocks = clean.split(/\\n{2,}/);
    const out = ["WEBVTT", ""];
    blocks.forEach(b => {
      const lines = b.split("\\n");
      const arrowIdx = lines.findIndex(l => l.includes("-->"));
      if (arrowIdx < 0) return;
      const timing = lines[arrowIdx].replace(/(\\d{2}:\\d{2}:\\d{2}),(\\d{3})/g, "$1.$2");
      const body = lines.slice(arrowIdx + 1).filter(Boolean);
      if (body.length) out.push(timing, ...body, "");
    });
    return out.join("\\n");
  };

  const addLocalSubtitleFile = async file => {
    if (!file) return;
    try {
      const raw = await file.text();
      const vtt = convertRawSubToVtt(raw);
      const cues = parseVttCues(vtt);
      if (!cues.length) {
        showOsd("El archivo no contiene subtítulos válidos", 1800);
        return;
      }
      const nextIdx = 20000 + localSubTracks.length;
      const cleanName = String(file.name || "externo").replace(/\\.(srt|vtt|ass|ssa)$/i, "");
      const track = {
        index: nextIdx,
        label: "Local — " + cleanName,
        languageGroup: "Archivo local",
        variantLabel: cleanName,
        origin: "local",
        codec: "webvtt",
        isDefault: false,
        url: "local://" + nextIdx
      };
      subCuesCache.set(nextIdx, cues);
      localSubTracks.push(track);
      selectedSubLang = "Archivo local";
      await selectSubtitleTrack(nextIdx);
      showOsd("Subtítulo cargado: " + cleanName + " (" + cues.length + " líneas)", 2000);
    } catch {
      showOsd("Error leyendo archivo de subtítulos", 1800);
    }
  };

  const fetchAndParseSubtitle = async sub => {
    const cached = subCuesCache.get(sub.index);
    if (cached) return cached;
    const subUrl = (typeof sub.url === "string" && sub.url.startsWith("/") && APP_BASE && !sub.url.startsWith(APP_BASE + "/"))
      ? (APP_BASE + sub.url)
      : sub.url;
    const resp = await fetch(withAuth(subUrl));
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

    if (idx < 0) {
      activeSubCues = [];
      renderCurrentSubtitle();
      if (!silent) showOsd("Subtítulos desactivados", 1100);
      return;
    }

    const sub = getAllSubTracks().find(t => t.index === idx);
    if (!sub) {
      activeSubCues = [];
      renderCurrentSubtitle();
      return;
    }

    if (sub.languageGroup) selectedSubLang = sub.languageGroup;

    const cached = subCuesCache.get(sub.index);
    if (cached) {
      activeSubCues = cached;
      renderCurrentSubtitle();
      if (!silent) showOsd("Subtítulos: " + sub.label, 1200);
      return;
    }

    if (typeof sub.url !== "string" || !sub.url.startsWith("/sub/")) {
      activeSubCues = [];
      renderCurrentSubtitle();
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

  const canControlRoom = () => {
    if (!currentRoom) return true;
    if (currentRoom.isHost || Boolean(currentRoom.allowAllControl)) return true;
    return Array.isArray(currentRoom.privilegedViewerIds) && currentRoom.privilegedViewerIds.includes(VIEWER_ID);
  };

  const updateLockCtrlUI = () => {
    if (!lockCtrlBtn) return;
    if (!currentRoom) {
      lockCtrlBtn.style.display = "none";
      prevViewerCanControl = null;
      return;
    }
    lockCtrlBtn.style.display = "inline-flex";
    const allowAll = Boolean(currentRoom.allowAllControl);
    const hasPriv = Array.isArray(currentRoom.privilegedViewerIds) && currentRoom.privilegedViewerIds.includes(VIEWER_ID);
    const unlocked = currentRoom.isHost ? allowAll : (allowAll || hasPriv);

    if (currentRoom.isHost) {
      lockCtrlBtn.className = "icon-btn lock-ctrl-btn" + (allowAll ? " unlocked" : "");
      lockCtrlBtn.title = allowAll
        ? "Controles desbloqueados para todos (clic para bloquear)"
        : "Solo anfitrión controla (clic para desbloquear a todos)";
      lockCtrlBtn.innerHTML = allowAll
        ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 17c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2Zm6-9h-1V6c0-2.76-2.24-5-5-5-2.28 0-4.27 1.54-4.84 3.75l1.94.5A3.002 3.002 0 0 1 15 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2Zm0 12H6V10h12v10Z"/></svg>'
        : '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2Zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2Zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2Z"/></svg>';
      prevViewerCanControl = null;
    } else {
      lockCtrlBtn.className = "viewer-lock-badge" + (unlocked ? " unlocked" : "");
      const labelText = allowAll ? "Desbloqueado" : (hasPriv ? "Con control" : "Bloqueado");
      lockCtrlBtn.textContent = labelText;
      lockCtrlBtn.title = allowAll
        ? "Controles desbloqueados para todos"
        : (hasPriv ? "Tienes permiso individual de control" : "Solo el anfitrión puede controlar");
      if (prevViewerCanControl !== null && prevViewerCanControl !== unlocked) {
        showOsd(unlocked ? "Ahora tienes control de la reproducción" : "El anfitrión ha bloqueado tus controles", 2200);
      }
      prevViewerCanControl = unlocked;
    }
  };

  if (lockCtrlBtn) {
    lockCtrlBtn.addEventListener("pointerdown", e => {
      if (!currentRoom) return;
      e.stopPropagation();
      e.preventDefault();
      if (currentRoom.isHost) {
        if (lockToggleBusy) return;
        lockToggleBusy = true;
        const nextAllow = !Boolean(currentRoom.allowAllControl);
        currentRoom.allowAllControl = nextAllow;
        updateLockCtrlUI();
        showOsd(nextAllow ? "Controles desbloqueados para todos" : "Controles bloqueados (solo anfitrión)", 1800);
        void roomAction("toggle_control", {
          roomId: currentRoom.roomId,
          allowAllControl: nextAllow
        }).finally(() => {
          lockToggleBusy = false;
        });
      } else {
        const allowAll = Boolean(currentRoom.allowAllControl);
        const hasPriv = Array.isArray(currentRoom.privilegedViewerIds) && currentRoom.privilegedViewerIds.includes(VIEWER_ID);
        if (allowAll) showOsd("Controles desbloqueados: todos pueden controlar", 2000);
        else if (hasPriv) showOsd("Tienes permiso individual para controlar la reproducción", 2000);
        else showOsd("Controles bloqueados: solo el anfitrión puede controlar", 2000);
      }
    });
  }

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

  const RESUME_KEY = "dp2p_resume_" + FILENAME + "_" + FILE_SIZE;
  let lastResumeSavedAt = 0;

  const saveResumeTimestamp = () => {
    if (viewerKind !== "video" && viewerKind !== "audio") return;
    const now = Date.now();
    if (now - lastResumeSavedAt < 2500) return;
    lastResumeSavedAt = now;
    const cur = currentAbsTime();
    const dur = totalDuration || (Number.isFinite(player.duration) ? player.duration : 0);
    try {
      if (dur > 45 && cur >= dur - 15) {
        localStorage.removeItem(RESUME_KEY);
      } else if (cur > 15) {
        localStorage.setItem(RESUME_KEY, String(Math.floor(cur)));
      }
    } catch {}
  };

  const p2pPeers = new Map();
  const p2pCache = new Map();
  const p2pCacheOrder = [];
  const p2pPendingGets = new Map();
  let p2pCacheBytes = 0;
  let p2pBytesReceived = 0;
  const P2P_MAX_CACHE_BYTES = 24 * 1024 * 1024;
  const P2P_ICE_SERVERS = Array.isArray(window.DP2P_ICE_SERVERS)
    ? window.DP2P_ICE_SERVERS
    : [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }];

  const ensureHlsLoaded = () => {
    if (window.Hls) return Promise.resolve(true);
    if (hlsScriptPromise) return hlsScriptPromise;
    hlsScriptPromise = new Promise(resolve => {
      const s = document.createElement("script");
      s.src = APP_BASE + "/hls.min.js";
      s.async = true;
      s.onload = () => resolve(Boolean(window.Hls));
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
    return hlsScriptPromise;
  };

  const destroyHls = () => {
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch {}
      hlsInstance = null;
    }
    useHlsEndpoint = false;
  };

  const p2pCachePut = (segKey, buf) => {
    if (!segKey || !buf || !buf.byteLength || buf.byteLength > 8 * 1024 * 1024) return;
    if (p2pCache.has(segKey)) return;
    p2pCache.set(segKey, buf);
    p2pCacheOrder.push(segKey);
    p2pCacheBytes += buf.byteLength;
    while (p2pCacheBytes > P2P_MAX_CACHE_BYTES && p2pCacheOrder.length > 2) {
      const old = p2pCacheOrder.shift();
      const prev = p2pCache.get(old);
      if (prev) {
        p2pCacheBytes -= prev.byteLength;
        p2pCache.delete(old);
      }
    }
    for (const peer of p2pPeers.values()) {
      if (peer.dc && peer.dc.readyState === "open") {
        try { peer.dc.send(JSON.stringify({ t: "have", k: segKey })); } catch {}
      }
    }
  };

  const sendP2pSignal = (toViewerId, signal) => {
    void fetch(ROOM_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "p2p_signal", viewerId: VIEWER_ID, toViewerId, signal })
    }).catch(() => {});
  };

  const closeP2pPeer = peerId => {
    const p = p2pPeers.get(peerId);
    if (!p) return;
    try { p.dc?.close(); } catch {}
    try { p.pc?.close(); } catch {}
    p2pPeers.delete(peerId);
  };

  const closeP2pSwarm = () => {
    for (const pid of Array.from(p2pPeers.keys())) closeP2pPeer(pid);
  };

  const wireP2pChannel = (peerId, dc) => {
    const entry = p2pPeers.get(peerId);
    if (!entry) return;
    entry.dc = dc;
    dc.binaryType = "arraybuffer";
    dc.onopen = () => {
      for (const k of p2pCache.keys()) {
        try { dc.send(JSON.stringify({ t: "have", k })); } catch {}
      }
    };
    dc.onmessage = ev => {
      if (typeof ev.data === "string") {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.t === "have" && typeof msg.k === "string") {
            entry.haves.add(msg.k);
          } else if (msg.t === "get" && typeof msg.k === "string") {
            const buf = p2pCache.get(msg.k);
            if (buf && dc.readyState === "open") {
              const keyBytes = new TextEncoder().encode(msg.k);
              const pkt = new Uint8Array(2 + keyBytes.length + buf.byteLength);
              pkt[0] = (keyBytes.length >> 8) & 0xff;
              pkt[1] = keyBytes.length & 0xff;
              pkt.set(keyBytes, 2);
              pkt.set(new Uint8Array(buf), 2 + keyBytes.length);
              dc.send(pkt.buffer);
            }
          }
        } catch {}
      } else if (ev.data instanceof ArrayBuffer && ev.data.byteLength > 2) {
        const view = new Uint8Array(ev.data);
        const kLen = (view[0] << 8) | view[1];
        if (2 + kLen <= view.byteLength) {
          const segKey = new TextDecoder().decode(view.subarray(2, 2 + kLen));
          const segBuf = ev.data.slice(2 + kLen);
          p2pBytesReceived += segBuf.byteLength;
          p2pCachePut(segKey, segBuf);
          const resolver = p2pPendingGets.get(segKey);
          if (resolver) {
            p2pPendingGets.delete(segKey);
            resolver(segBuf);
          }
        }
      }
    };
  };

  const getOrCreateP2pPeer = (peerId, initiator) => {
    if (p2pPeers.has(peerId) || typeof RTCPeerConnection === "undefined") {
      return p2pPeers.get(peerId) || null;
    }
    const pc = new RTCPeerConnection({ iceServers: P2P_ICE_SERVERS });
    const entry = { pc, dc: null, haves: new Set() };
    p2pPeers.set(peerId, entry);
    pc.onicecandidate = e => {
      if (e.candidate) sendP2pSignal(peerId, { type: "ice", candidate: e.candidate });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed" || pc.connectionState === "closed") {
        closeP2pPeer(peerId);
      }
    };
    pc.ondatachannel = e => wireP2pChannel(peerId, e.channel);
    if (initiator) {
      const dc = pc.createDataChannel("dp2p-seg", { ordered: true });
      wireP2pChannel(peerId, dc);
      pc.createOffer()
        .then(offer => pc.setLocalDescription(offer).then(() => offer))
        .then(offer => sendP2pSignal(peerId, { type: "sdp", sdp: offer }))
        .catch(() => {});
    }
    return entry;
  };

  const handleP2pSignal = async (fromId, signal) => {
    if (!fromId || !signal || typeof RTCPeerConnection === "undefined") return;
    const entry = getOrCreateP2pPeer(fromId, false);
    if (!entry) return;
    try {
      if (signal.type === "sdp" && signal.sdp) {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        if (signal.sdp.type === "offer") {
          const ans = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(ans);
          sendP2pSignal(fromId, { type: "sdp", sdp: ans });
        }
      } else if (signal.type === "ice" && signal.candidate) {
        await entry.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
      }
    } catch {}
  };

  const reconcileP2pPeers = peerIds => {
    if (!Array.isArray(peerIds) || !currentRoom) {
      closeP2pSwarm();
      return;
    }
    const activeSet = new Set(peerIds.filter(id => id && id !== VIEWER_ID));
    for (const existingId of Array.from(p2pPeers.keys())) {
      if (!activeSet.has(existingId)) closeP2pPeer(existingId);
    }
    for (const pid of activeSet) {
      if (!p2pPeers.has(pid)) {
        const initiator = VIEWER_ID < pid;
        getOrCreateP2pPeer(pid, initiator);
      }
    }
  };

  const p2pFetchSegment = (url, timeoutMs = 1400) => {
    const m = /\\/hls\\/[^/]+\\/([^?]+)/.exec(url);
    const segKey = m ? m[1] : "";
    if (!segKey || (!segKey.endsWith(".m4s") && !segKey.endsWith(".mp4"))) {
      return Promise.resolve(null);
    }
    const cached = p2pCache.get(segKey);
    if (cached) return Promise.resolve({ segKey, data: cached });

    let chosenPeer = null;
    for (const peer of p2pPeers.values()) {
      if (peer.dc && peer.dc.readyState === "open" && peer.haves.has(segKey)) {
        chosenPeer = peer;
        break;
      }
    }
    if (!chosenPeer) return Promise.resolve(null);

    return new Promise(resolve => {
      const timer = setTimeout(() => {
        p2pPendingGets.delete(segKey);
        resolve(null);
      }, timeoutMs);
      p2pPendingGets.set(segKey, buf => {
        clearTimeout(timer);
        resolve({ segKey, data: buf });
      });
      try {
        chosenPeer.dc.send(JSON.stringify({ t: "get", k: segKey }));
      } catch {
        clearTimeout(timer);
        p2pPendingGets.delete(segKey);
        resolve(null);
      }
    });
  };

  const loadSourceAt = async (sec, keepPaused = false) => {
    const targetSec = Math.max(0, totalDuration > 0 ? Math.min(totalDuration - 0.5, sec) : sec);

    if (viewerKind === "audio") {
      if (useStreamEndpoint || currentAudioIdx !== 0 || /\\.(flac|alac|wma|aiff)$/i.test(FILENAME)) {
        useStreamEndpoint = true;
        streamOffset = targetSec;
        const url = withAuth(withEntry(STREAM_BASE + "?audioOnly=1&a=" + currentAudioIdx + "&t=" + targetSec.toFixed(2)));
        showOsd("Cargando audio...");
        player.src = url;
      } else {
        streamOffset = 0;
        if (!player.getAttribute("src") || !player.src.includes("/dl")) {
          player.src = DIRECT_URL;
        }
        if (targetSec > 0 && Number.isFinite(player.duration)) player.currentTime = targetSec;
      }
      player.playbackRate = currentRate;
      if (!keepPaused) await playWithAutoplayFallback();
      else player.pause();
      return;
    }

    if (!useStreamEndpoint && !forceCompatH264 && currentQuality === "orig" && currentAudioIdx === 0) {
      streamOffset = 0;
      if (!player.getAttribute("src") || !player.src.includes("/dl")) {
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
    const qFlag = currentQuality !== "orig" ? ("&q=" + encodeURIComponent(currentQuality)) : "";

    const canTryHls = !ENTRY_PATH && (IS_NON_NATIVE_CONTAINER || !meta?.directPlayable || currentQuality !== "orig" || forceCompatH264);
    if (canTryHls && await ensureHlsLoaded() && window.Hls && window.Hls.isSupported()) {
      const hlsUrl = withAuth(HLS_BASE + "/master.m3u8?t=" + targetSec.toFixed(2) + compatFlag + qFlag);
      destroyHls();
      useHlsEndpoint = true;
      showOsd(currentQuality !== "orig" ? ("HLS " + currentQuality + "...") : "Iniciando stream HLS RAM...");

      const BaseLoader = window.Hls.DefaultConfig.loader;
      class P2pHlsLoader extends BaseLoader {
        load(context, config, callbacks) {
          const url = context.url || "";
          const m = /\\/hls\\/[^/]+\\/([^?]+)/.exec(url);
          const segKey = m ? m[1] : "";
          const isBinarySeg = segKey.endsWith(".m4s") || segKey.endsWith(".mp4");
          if (!isBinarySeg) {
            super.load(context, config, callbacks);
            return;
          }
          void p2pFetchSegment(url).then(hit => {
            if (hit && hit.data) {
              const now = performance.now();
              callbacks.onSuccess({ url, data: hit.data }, { trequest: now - 5, tfirst: now, tload: now, loaded: hit.data.byteLength, total: hit.data.byteLength }, context, null);
              return;
            }
            const origOnSuccess = callbacks.onSuccess;
            callbacks.onSuccess = (response, stats, ctx, netDetails) => {
              if (response && response.data instanceof ArrayBuffer) {
                p2pCachePut(segKey, response.data);
              }
              origOnSuccess(response, stats, ctx, netDetails);
            };
            super.load(context, config, callbacks);
          });
        }
      }

      const hls = new window.Hls({
        fLoader: P2pHlsLoader,
        lowLatencyMode: false,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        backBufferLength: 20
      });
      hlsInstance = hls;
      let hlsReady = false;
      const loadedOk = await new Promise(resolve => {
        const failTimer = setTimeout(() => { if (!hlsReady) resolve(false); }, 6500);
        hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
          hlsReady = true;
          clearTimeout(failTimer);
          if (hls.audioTracks && hls.audioTracks.length > currentAudioIdx) {
            hls.audioTrack = currentAudioIdx;
          }
          resolve(true);
        });
        hls.on(window.Hls.Events.ERROR, (_ev, data) => {
          if (data && data.fatal && !hlsReady) {
            clearTimeout(failTimer);
            resolve(false);
          }
        });
        hls.loadSource(hlsUrl);
        hls.attachMedia(player);
      });

      if (loadedOk) {
        player.playbackRate = currentRate;
        if (!keepPaused) await playWithAutoplayFallback();
        else player.pause();
        renderCurrentSubtitle();
        updateInfoSummary();
        return;
      }
      destroyHls();
    } else {
      destroyHls();
    }

    const url = withAuth(withEntry(STREAM_BASE + "?a=" + currentAudioIdx + "&t=" + targetSec.toFixed(2) + compatFlag + qFlag));
    showOsd(currentQuality !== "orig" ? ("Streaming " + currentQuality + "...") : (forceCompatH264 ? "Transcodificando H.264 HQ..." : "Sincronizando stream..."));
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
      if (posterBackdrop) {
        posterBackdrop.classList.remove("visible");
        posterBackdrop.classList.add("hidden");
      }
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

    if (!useStreamEndpoint && !forceCompatH264 && currentQuality === "orig" && currentAudioIdx === 0 && Number.isFinite(player.duration)) {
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
      if (room.barrierWaiting && room.barrierId && room.barrierId !== lastAckedBarrierId) {
        lastAckedBarrierId = room.barrierId;
        showOsd("Sincronizando grupo...", 2400);
        if (!canSeekNow) {
          lastSyncSeekAt = Date.now();
          await seekTo(targetTime, { fromRemote: true, keepPaused: true });
        }
        void roomAction("ready", { roomId: room.roomId, barrierId: room.barrierId });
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

  const processRoomSnapshot = async (data, reqStartMs, action = "sse") => {
    if (!data) return;
    const prevViewers = viewerTotal;
    const prevInRoom = Boolean(currentRoom);
    updatePresenceUI(data);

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
        if (revChangedByOther && action !== "join" && !data.room.barrierWaiting) {
          showOsd("Sincronizado (" + fmtTime(data.room.expectedTime) + ")", 1200);
        }
      } else {
        currentRoom = data.room;
      }
      updateLockCtrlUI();
      reconcileP2pPeers(data.room.p2pPeers || []);
      if (activeMenu === "party") renderPartyPopover();
    } else {
      updateLockCtrlUI();
      closeP2pSwarm();
      if (!currentRoom && availableRooms.length > 0 && announcedLiveRoomId !== availableRooms[0].roomId) {
        announcedLiveRoomId = availableRooms[0].roomId;
        showOsd("Watch Together! activo", 3200);
      }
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
  };

  const roomAction = async (action, extra = {}) => {
    const reqStartMs = Date.now();
    try {
      const resp = await fetch(ROOM_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, viewerId: VIEWER_ID, ...extra })
      });
      const data = await resp.json().catch(() => null);
      if (!data) return null;

      if (!resp.ok) {
        updatePresenceUI(data);
        if (action === "join" && data.error) showOsd(data.error, 2200);
        return data;
      }

      await processRoomSnapshot(data, reqStartMs, action);
      return data;
    } catch {
      return null;
    }
  };

  const connectRoomEvents = () => {
    if (roomPollingStopped || typeof EventSource === "undefined") return;
    if (roomEventSource) {
      try { roomEventSource.close(); } catch {}
      roomEventSource = null;
    }
    try {
      const es = new EventSource(ROOM_EVENTS_URL + "?viewerId=" + encodeURIComponent(VIEWER_ID));
      roomEventSource = es;
      es.onopen = () => {
        sseConnected = true;
      };
      es.addEventListener("room", ev => {
        sseConnected = true;
        try {
          const data = JSON.parse(ev.data);
          void processRoomSnapshot(data, Date.now(), "sse");
        } catch {}
      });
      es.addEventListener("p2p_signal", ev => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg && msg.fromViewerId && msg.signal) {
            void handleP2pSignal(msg.fromViewerId, msg.signal);
          }
        } catch {}
      });
      es.onerror = () => {
        sseConnected = false;
        scheduleHeartbeat();
      };
    } catch {
      sseConnected = false;
    }
  };

  const scheduleHeartbeat = () => {
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    if (roomPollingStopped) return;
    if (document.hidden && !currentRoom) return;
    const intervalMs = sseConnected
      ? (currentRoom ? 4000 : 10000)
      : (currentRoom ? 1500 : (viewerTotal > 1 ? 5000 : 15000));
    heartbeatTimer = setTimeout(async () => {
      if (document.hidden && !currentRoom) return;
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
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !roomPollingStopped && (viewerKind === "video" || viewerKind === "audio")) {
      scheduleHeartbeat();
    }
  });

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
  player.addEventListener("timeupdate", () => {
    updateTimeUI();
    saveResumeTimestamp();
  });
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
    if (posterBackdrop) {
      posterBackdrop.classList.remove("visible");
      posterBackdrop.classList.add("hidden");
    }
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
    if (!list.length) {
      showOsd(metaResolved ? "Sin pistas de audio adicionales" : "Cargando pistas de audio...", 1200);
      return;
    }
    openPopover("audio", audioBtn, [
      { header: "Audio" },
      ...list.map(t => ({
        label: t.label,
        active: t.index === currentAudioIdx,
        onClick: async () => {
          if (t.index === currentAudioIdx) return;
          currentAudioIdx = t.index;
          if (useHlsEndpoint && hlsInstance && hlsInstance.audioTracks && hlsInstance.audioTracks.length > t.index) {
            hlsInstance.audioTrack = t.index;
            showOsd("Audio: " + t.label, 1200);
            return;
          }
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
    syncPlayUI();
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

  if (syncPlayBtn) {
    syncPlayBtn.onclick = e => {
      e.stopPropagation();
      if (!hasStartedPlayback) {
        void startFirstPlayback();
      } else if (player.paused) {
        void playWithAutoplayFallback();
      } else {
        player.pause();
      }
    };
  }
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

  let openSubsFetching = false;
  const ensureOpenSubtitlesLoaded = () => {
    if (openSubsLoaded || openSubsFetching || viewerKind !== "video") return;
    openSubsFetching = true;
    fetch(OSUBS_URL)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        openSubsLoaded = true;
        openSubsFetching = false;
        if (d && Array.isArray(d.tracks)) {
          openSubsTracks = d.tracks;
          if (activeMenu === "sub") {
            subBtn.click();
            subBtn.click();
          }
        }
      })
      .catch(() => {
        openSubsLoaded = true;
        openSubsFetching = false;
      });
  };

  subBtn.onclick = () => {
    ensureOpenSubtitlesLoaded();
    const PRIORITY_LANGS = ["Español", "Español (Latino)", "Inglés"];

    const originRank = o => (o === "native" ? 0 : (o === "local" ? 1 : 2));

    const buildSubMenu = () => {
      const list = getAllSubTracks();
      const grouped = new Map();
      list.forEach(t => {
        const g = t.languageGroup || "Otro";
        if (!grouped.has(g)) grouped.set(g, []);
        grouped.get(g).push(t);
      });

      for (const arr of grouped.values()) {
        arr.sort((a, b) => {
          const oa = originRank(a.origin);
          const ob = originRank(b.origin);
          if (oa !== ob) return oa - ob;
          const da = a.isDefault ? 0 : 1;
          const db = b.isDefault ? 0 : 1;
          if (da !== db) return da - db;
          return (Number(a.index) || 0) - (Number(b.index) || 0);
        });
      }

      const langs = Array.from(grouped.keys()).sort((a, b) => {
        const aNat = grouped.get(a).some(x => x.origin === "native" || x.origin === "local");
        const bNat = grouped.get(b).some(x => x.origin === "native" || x.origin === "local");
        if (aNat !== bNat) return aNat ? -1 : 1;
        const ia = PRIORITY_LANGS.indexOf(a);
        const ib = PRIORITY_LANGS.indexOf(b);
        if (ia !== -1 || ib !== -1) {
          return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
        }
        return a.localeCompare(b);
      });

      if (!selectedSubLang || !grouped.has(selectedSubLang)) {
        const curTrack = list.find(t => t.index === currentSubIdx);
        if (curTrack && grouped.has(curTrack.languageGroup)) {
          selectedSubLang = curTrack.languageGroup;
        } else {
          selectedSubLang = "";
        }
      }

      const wrap = document.createElement("div");
      wrap.className = "pop-sub-grid";

      const langCol = document.createElement("div");
      langCol.className = "pop-sub-list";

      const head = document.createElement("div");
      head.className = "pop-head";
      head.textContent = openSubsLoaded ? "Subtítulos (Idiomas)" : "Subtítulos (Buscando OpenSubtitles...)";
      langCol.appendChild(head);

      const offBtn = document.createElement("button");
      offBtn.type = "button";
      offBtn.className = currentSubIdx < 0 ? "pop-item active" : "pop-item";
      offBtn.textContent = "Desactivados";
      offBtn.onclick = () => {
        void selectSubtitleTrack(-1);
        closePopover();
      };
      langCol.appendChild(offBtn);

      const addLocalBtn = document.createElement("button");
      addLocalBtn.type = "button";
      addLocalBtn.className = "pop-item pop-item-add";
      addLocalBtn.textContent = "+ Cargar archivo .srt / .vtt";
      addLocalBtn.onclick = e => {
        e.stopPropagation();
        if (subFileInput) subFileInput.click();
      };
      langCol.appendChild(addLocalBtn);

      const variantCol = document.createElement("div");
      variantCol.className = "pop-sub-variants";
      if (!selectedSubLang || !grouped.has(selectedSubLang)) {
        variantCol.style.display = "none";
      }

      const renderVariantsForLang = langName => {
        variantCol.innerHTML = "";
        const tracks = grouped.get(langName) || [];
        if (!tracks.length) {
          variantCol.style.display = "none";
          return;
        }
        variantCol.style.display = "flex";
        const vh = document.createElement("div");
        vh.className = "pop-head";
        vh.textContent = langName;
        variantCol.appendChild(vh);

        tracks.forEach(t => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = t.index === currentSubIdx ? "pop-item active" : "pop-item";
          const left = document.createElement("span");
          left.className = "pop-item-left";
          left.style.minWidth = "0";
          left.style.overflow = "hidden";
          left.style.textOverflow = "ellipsis";
          left.style.whiteSpace = "nowrap";
          left.textContent = t.variantLabel || t.label;
          b.appendChild(left);

          const orig = document.createElement("span");
          orig.className = "sub-origin-pill sub-origin-" + (t.origin || "native");
          orig.textContent = t.origin === "opensubtitles"
            ? "OpenSubtitles"
            : (t.origin === "local" ? "Local" : "Nativo");
          b.appendChild(orig);

          b.onclick = () => {
            void selectSubtitleTrack(t.index);
            closePopover();
          };
          variantCol.appendChild(b);
        });
      };

      if (!langs.length) {
        const emptyEl = document.createElement("div");
        emptyEl.className = "pop-sub-empty";
        emptyEl.textContent = openSubsLoaded ? "Sin subtítulos encontrados. Suelta un .srt aquí." : "Consultando OpenSubtitles...";
        langCol.appendChild(emptyEl);
      } else {
        langs.forEach(langName => {
          const tracks = grouped.get(langName);
          const hasActive = tracks.some(t => t.index === currentSubIdx);
          const isExpanded = selectedSubLang === langName;
          const b = document.createElement("button");
          b.type = "button";
          b.className = "pop-item" + (hasActive ? " active" : "") + (isExpanded ? " expanded" : "");

          const lbl = document.createElement("span");
          lbl.textContent = langName;
          b.appendChild(lbl);

          const rightMeta = document.createElement("span");
          rightMeta.className = "pop-badge";
          rightMeta.textContent = tracks.length + " ›";
          b.appendChild(rightMeta);

          b.onclick = e => {
            e.stopPropagation();
            selectedSubLang = langName;
            langCol.querySelectorAll(".pop-item").forEach(el => el.classList.remove("expanded"));
            b.classList.add("expanded");
            renderVariantsForLang(langName);
            popover.classList.toggle("sub-expanded", true);
          };
          langCol.appendChild(b);
        });
      }

      if (selectedSubLang && grouped.has(selectedSubLang)) {
        renderVariantsForLang(selectedSubLang);
      }

      const rightCol = document.createElement("div");
      rightCol.className = "pop-sub-controls";

      const syncTrigger = document.createElement("button");
      syncTrigger.type = "button";
      syncTrigger.className = "sub-sync-launch";
      syncTrigger.appendChild(createSvgEl(["M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm0 18a8 8 0 1 1 8-8 8 8 0 0 1-8 8Zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67V7Z"], 15));
      const syncLbl = document.createElement("span");
      syncLbl.textContent = Math.abs(subOffsetSec) >= 0.05 ? ("Sync (" + fmtOffset(subOffsetSec) + ")") : "Sync en vídeo";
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
        "Desfase (Z / X)",
        () => fmtOffset(subOffsetSec),
        () => { adjustSubOffset(-0.5, false, true); },
        () => { adjustSubOffset(0.5, false, true); }
      ));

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

      wrap.appendChild(langCol);
      wrap.appendChild(variantCol);
      wrap.appendChild(rightCol);
      return wrap;
    };

    openPopover("sub", subBtn, [{ customEl: buildSubMenu() }]);
    if (selectedSubLang) popover.classList.add("sub-expanded");
  };

  if (qualityBtn) {
    qualityBtn.onclick = () => {
      const qualities = [
        { id: "orig", label: "Original (Directo)", badge: "1:1" },
        { id: "1080p", label: "1080p Full HD", badge: "8 Mbps" },
        { id: "720p", label: "720p HD", badge: "4 Mbps" },
        { id: "480p", label: "480p Ahorro datos", badge: "1.5 Mbps" }
      ];
      openPopover("quality", qualityBtn, [
        { header: "Calidad de streaming" },
        ...qualities.map(q => ({
          label: q.label,
          badge: q.badge,
          active: currentQuality === q.id,
          onClick: async () => {
            if (currentQuality === q.id) return;
            currentQuality = q.id;
            qualityBtn.classList.toggle("accent", q.id !== "orig");
            useStreamEndpoint = q.id !== "orig" || !(meta && meta.directPlayable) || currentAudioIdx !== 0 || forceCompatH264;
            isApplyingRemoteSync = true;
            try {
              await loadSourceAt(currentAbsTime(), player.paused);
            } finally {
              setTimeout(() => { isApplyingRemoteSync = false; }, 400);
            }
            showOsd("Calidad: " + q.label, 1400);
          }
        }))
      ]);
    };
  }

  if (subFileInput) {
    subFileInput.onchange = async () => {
      const f = subFileInput.files && subFileInput.files[0];
      subFileInput.value = "";
      if (f) await addLocalSubtitleFile(f);
    };
  }
  stage.addEventListener("dragover", e => {
    if (viewerKind === "video") e.preventDefault();
  });
  stage.addEventListener("drop", async e => {
    const f = e.dataTransfer?.files?.[0];
    if (f && /\\.(srt|vtt|ass|ssa)$/i.test(f.name || "")) {
      e.preventDefault();
      await addLocalSubtitleFile(f);
    }
  });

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
      const vBuf = makeMetric("Buffer", "0.0s");
      const vPing = makeMetric("Latencia", "—");
      const vTransport = makeMetric("Transporte", useHlsEndpoint ? "HLS RAM" : (useStreamEndpoint ? "Stream" : "Directo"));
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
          const openPeers = Array.from(p2pPeers.values()).filter(p => p.dc && p.dc.readyState === "open").length;
          if (vTransport) {
            vTransport.textContent = (useHlsEndpoint && openPeers > 0)
              ? ("P2P Swarm (" + openPeers + " peers" + (p2pBytesReceived > 0 ? (" · " + fmtBytes(p2pBytesReceived)) : "") + ")")
              : (useHlsEndpoint ? "HLS RAM" : (useStreamEndpoint ? "Stream" : "Directo"));
          }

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

  const buildViewersListEl = () => {
    const wrap = document.createElement("div");
    wrap.className = "viewers-list";
    const profiles = Array.isArray(currentRoom?.viewerProfiles) && currentRoom.viewerProfiles.length
      ? currentRoom.viewerProfiles
      : (Array.isArray(currentRoom?.p2pPeers) ? currentRoom.p2pPeers.map((id, idx) => ({
          viewerId: id,
          name: idx === 0 ? "Anfitrión" : ("Espectador " + idx),
          isHost: idx === 0,
          canControl: idx === 0 || Boolean(currentRoom?.allowAllControl)
        })) : []);

    const privList = Array.isArray(currentRoom?.privilegedViewerIds) ? currentRoom.privilegedViewerIds : [];
    const allowAll = Boolean(currentRoom?.allowAllControl);

    profiles.forEach(p => {
      const row = document.createElement("div");
      row.className = "viewer-row";

      const nameEl = document.createElement("span");
      nameEl.className = "viewer-name";
      const isSelf = p.viewerId === VIEWER_ID;
      nameEl.textContent = p.name + (isSelf ? " (Tú)" : "");
      row.appendChild(nameEl);

      if (p.isHost) {
        const tag = document.createElement("span");
        tag.className = "viewer-perm-tag host";
        tag.textContent = "Host";
        row.appendChild(tag);
      } else if (currentRoom.isHost) {
        const isPriv = privList.includes(p.viewerId);
        const granted = allowAll || isPriv;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "viewer-perm-btn" + (granted ? " granted" : "");
        btn.textContent = allowAll ? "Todos" : (isPriv ? "Con control" : "Sin control");
        btn.onclick = e => {
          e.stopPropagation();
          if (currentRoom.allowAllControl) {
            showOsd("Candado global abierto: todos tienen control", 1800);
            return;
          }
          const nextAllow = !isPriv;
          const prevArr = Array.isArray(currentRoom.privilegedViewerIds) ? currentRoom.privilegedViewerIds.slice() : [];
          if (nextAllow) {
            if (!prevArr.includes(p.viewerId)) prevArr.push(p.viewerId);
          } else {
            const idx = prevArr.indexOf(p.viewerId);
            if (idx >= 0) prevArr.splice(idx, 1);
          }
          currentRoom.privilegedViewerIds = prevArr;
          if (Array.isArray(currentRoom.viewerProfiles)) {
            currentRoom.viewerProfiles.forEach(vp => {
              if (vp.viewerId === p.viewerId) vp.canControl = nextAllow;
            });
          }
          renderPartyPopover();
          showOsd(nextAllow ? ("Control concedido a " + p.name) : ("Control retirado a " + p.name), 1600);
          void roomAction("set_viewer_control", {
            roomId: currentRoom.roomId,
            targetViewerId: p.viewerId,
            allowControl: nextAllow
          });
        };
        row.appendChild(btn);
      } else if (p.canControl) {
        const tag = document.createElement("span");
        tag.className = "viewer-perm-tag";
        tag.textContent = "Control";
        row.appendChild(tag);
      }

      wrap.appendChild(row);
    });
    return wrap;
  };

  const renderPartyPopover = (toggle = false) => {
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
            const nextAllow = !Boolean(currentRoom.allowAllControl);
            currentRoom.allowAllControl = nextAllow;
            updateLockCtrlUI();
            void roomAction("toggle_control", {
              roomId: currentRoom.roomId,
              allowAllControl: nextAllow
            });
            showOsd(nextAllow ? "Todos controlan" : "Solo anfitrión", 1600);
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
          updateLockCtrlUI();
          showOsd("Sesión cerrada", 1400);
        }
      });

      items.push({ iconBar });
      items.push({ header: "Espectadores en sala" });
      items.push({ customEl: buildViewersListEl() });
    }

    openPopover("party", partyBtn, items, toggle);
  };

  partyBtn.onclick = () => {
    renderPartyPopover(true);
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
      player.disablePictureInPicture = false;
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (typeof player.requestPictureInPicture === "function") {
        await player.requestPictureInPicture();
      } else if (typeof player.webkitSetPresentationMode === "function") {
        const nextMode = player.webkitPresentationMode === "picture-in-picture" ? "inline" : "picture-in-picture";
        player.webkitSetPresentationMode(nextMode);
      } else {
        showOsd("Picture-in-Picture no soportado en este navegador", 1800);
      }
    } catch {
      showOsd("No se pudo activar Picture-in-Picture", 1800);
    }
  };
  if (mobileMoreBtn) {
    mobileMoreBtn.onclick = () => {
      const dlUrl = dlCircleBtn ? dlCircleBtn.href : withAuth(APP_BASE + "/dl/" + encodedToken + "/" + encodedName);
      const items = [
        { header: "Opciones" },
        {
          label: "Descargar archivo original",
          badge: FILE_SIZE || "Archivo",
          onClick: () => {
            const a = document.createElement("a");
            a.href = dlUrl;
            a.download = FILENAME;
            a.rel = "noopener";
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            showOsd("Descargando archivo original...", 2200);
          }
        }
      ];
      if (chapterBtn && chapterBtn.style.display !== "none") {
        items.push({ label: "Capítulos y velocidad", onClick: () => chapterBtn.click() });
      }
      if (qualityBtn && qualityBtn.style.display !== "none") {
        items.push({ label: "Calidad de streaming", onClick: () => qualityBtn.click() });
      }
      if (aspectBtn && aspectBtn.style.display !== "none") {
        items.push({ label: "Modo de pantalla", onClick: () => aspectBtn.click() });
      }
      if (statsBtn && statsBtn.style.display !== "none") {
        items.push({ label: "Estadísticas de red", onClick: () => statsBtn.click() });
      }
      if (nativeBtn && nativeBtn.style.display !== "none") {
        items.push({ label: "Abrir en reproductor nativo", onClick: () => nativeBtn.click() });
      }
      if (pipBtn && pipBtn.style.display !== "none") {
        items.push({ label: "Picture-in-Picture", onClick: () => pipBtn.click() });
      }
      openPopover("mobileMore", mobileMoreBtn, items);
    };
  }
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
    closeP2pSwarm();
    destroyHls();
    if (heartbeatTimer) clearTimeout(heartbeatTimer);
    if (roomEventSource) {
      try { roomEventSource.close(); } catch {}
      roomEventSource = null;
    }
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
      const list = getAllSubTracks();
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

  const setupNonVideoViewer = async kind => {
    if (!viewerPanel) return;
    document.body.classList.add("gallery-mode");
    viewerPanel.innerHTML = "";
    viewerPanel.style.display = "flex";
    if (kind !== "audio") {
      osc.style.display = "none";
      if (centerPlay) centerPlay.style.display = "none";
    } else {
      if (centerPlay) centerPlay.style.display = "none";
      if (qualityBtn) qualityBtn.style.display = "none";
      if (aspectBtn) aspectBtn.style.display = "none";
      if (pipBtn) pipBtn.style.display = "none";
      if (subBtn) subBtn.style.display = "none";
    }

    if (kind === "audio") {
      player.style.display = "none";
      const box = document.createElement("div");
      box.className = "audio-studio";

      const artWrap = document.createElement("div");
      artWrap.className = "audio-art";
      const img = document.createElement("img");
      img.src = withAuth(PREVIEW_BASE + "?kind=cover");
      img.alt = FILENAME;
      img.onerror = () => {
        img.style.display = "none";
        artWrap.classList.add("fallback");
      };
      artWrap.appendChild(img);
      artWrap.appendChild(createSvgEl(["M12 3a9 9 0 0 0-9 9v7c0 1.1.9 2 2 2h4v-8H5v-1a7 7 0 0 1 14 0v1h-4v8h4a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9Z"], 48));

      const metaDiv = document.createElement("div");
      metaDiv.className = "audio-meta";
      const titleEl = document.createElement("div");
      titleEl.className = "audio-title";
      titleEl.textContent = FILENAME;
      const subEl = document.createElement("div");
      subEl.className = "audio-sub";
      const ac = meta?.audioTracks?.[0]?.codec?.toUpperCase() || FILENAME.split(".").pop().toUpperCase();
      subEl.textContent = [ac, FILE_SIZE].filter(Boolean).join(" • ");
      metaDiv.appendChild(titleEl);
      metaDiv.appendChild(subEl);

      const canvas = document.createElement("canvas");
      canvas.className = "audio-wave";
      canvas.width = 640;
      canvas.height = 110;

      box.appendChild(artWrap);
      box.appendChild(metaDiv);
      box.appendChild(canvas);
      viewerPanel.appendChild(box);

      const initWave = () => {
        if (audioCtx) return;
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return;
          audioCtx = new AC();
          const srcNode = audioCtx.createMediaElementSource(player);
          analyserNode = audioCtx.createAnalyser();
          analyserNode.fftSize = 128;
          srcNode.connect(analyserNode);
          analyserNode.connect(audioCtx.destination);
          const ctx = canvas.getContext("2d");
          const dataArr = new Uint8Array(analyserNode.frequencyBinCount);
          const draw = () => {
            waveRaf = requestAnimationFrame(draw);
            if (!ctx || !analyserNode) return;
            analyserNode.getByteFrequencyData(dataArr);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            const bars = 48;
            const gap = 4;
            const bw = (canvas.width - gap * (bars - 1)) / bars;
            for (let i = 0; i < bars; i++) {
              const v = (dataArr[i] || 0) / 255;
              const h = Math.max(4, v * (canvas.height - 8));
              ctx.fillStyle = "rgba(0, 212, 255, " + (0.35 + v * 0.65).toFixed(2) + ")";
              ctx.fillRect(i * (bw + gap), canvas.height - h, bw, h);
            }
          };
          draw();
        } catch {}
      };
      player.addEventListener("play", () => {
        initWave();
        if (audioCtx && audioCtx.state === "suspended") void audioCtx.resume().catch(() => {});
      }, { once: false });
      return;
    }

    if (kind === "image" || kind === "raw_image") {
      player.style.display = "none";
      const wrap = document.createElement("div");
      wrap.className = "img-viewer";
      const bar = document.createElement("div");
      bar.className = "gallery-topbar";
      bar.innerHTML = '<div class="gallery-title"></div><div class="gallery-actions"></div>';
      bar.querySelector(".gallery-title").textContent = FILENAME + (FILE_SIZE ? (" • " + FILE_SIZE) : "");
      const acts = bar.querySelector(".gallery-actions");

      let scale = 1;
      let panX = 0;
      let panY = 0;
      const imgEl = document.createElement("img");
      imgEl.className = "gallery-img";
      imgEl.src = kind === "raw_image"
        ? withAuth(PREVIEW_BASE + "?kind=image")
        : DIRECT_URL;
      const applyTx = () => {
        imgEl.style.transform = "translate(" + panX + "px," + panY + "px) scale(" + scale + ")";
      };

      const mkBtn = (txt, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "gal-btn";
        b.textContent = txt;
        b.onclick = fn;
        acts.appendChild(b);
      };
      mkBtn("−", () => { scale = Math.max(0.25, scale - 0.25); applyTx(); });
      mkBtn("Ajustar", () => { scale = 1; panX = 0; panY = 0; applyTx(); });
      mkBtn("+", () => { scale = Math.min(5, scale + 0.35); applyTx(); });

      wrap.onwheel = e => {
        e.preventDefault();
        scale = Math.max(0.25, Math.min(6, scale + (e.deltaY < 0 ? 0.2 : -0.2)));
        applyTx();
      };
      let dragging = false, sx = 0, sy = 0;
      imgEl.onmousedown = e => { dragging = true; sx = e.clientX - panX; sy = e.clientY - panY; };
      window.addEventListener("mousemove", e => { if (dragging) { panX = e.clientX - sx; panY = e.clientY - sy; applyTx(); } });
      window.addEventListener("mouseup", () => { dragging = false; });

      wrap.appendChild(bar);
      wrap.appendChild(imgEl);
      viewerPanel.appendChild(wrap);
      return;
    }

    if (kind === "pdf") {
      player.style.display = "none";
      const wrap = document.createElement("div");
      wrap.className = "doc-viewer";
      const bar = document.createElement("div");
      bar.className = "gallery-topbar";
      bar.innerHTML = '<div class="gallery-title"></div><div class="gallery-actions"><a class="gal-btn primary" download>Descargar PDF</a></div>';
      bar.querySelector(".gallery-title").textContent = FILENAME + (FILE_SIZE ? (" • " + FILE_SIZE) : "");
      const dl = bar.querySelector("a");
      dl.href = withAuth(APP_BASE + "/dl/" + encodedToken + "/" + encodedName + "?download=1");
      const frame = document.createElement("iframe");
      frame.className = "pdf-frame";
      frame.src = DIRECT_URL;
      wrap.appendChild(bar);
      wrap.appendChild(frame);
      viewerPanel.appendChild(wrap);
      return;
    }

    if (kind === "zip") {
      player.style.display = "none";
      const wrap = document.createElement("div");
      wrap.className = "doc-viewer zip-viewer";
      const shell = document.createElement("div");
      shell.className = "exp-shell";

      const card = document.createElement("div");
      card.className = "gal-card exp-card";
      card.innerHTML =
        '<div class="gal-head">' +
          '<div class="exp-title-wrap"><div class="gal-name"></div><div class="gal-meta">Cargando contenido...</div></div>' +
          '<div class="gal-head-acts">' +
            '<input class="gal-search" placeholder="Filtrar archivos..." />' +
            '<button type="button" class="gal-btn primary exp-dl-zip-btn">Descargar .zip</button>' +
          '</div>' +
        '</div>' +
        '<div class="exp-nav">' +
          '<div class="exp-nav-btns">' +
            '<button type="button" class="exp-nav-btn" data-act="back" title="Atrás" disabled><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg></button>' +
            '<button type="button" class="exp-nav-btn" data-act="fwd" title="Adelante" disabled><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg></button>' +
            '<button type="button" class="exp-nav-btn" data-act="up" title="Subir carpeta" disabled><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg></button>' +
          '</div>' +
          '<div class="exp-crumbs"></div>' +
          '<div class="exp-view-toggle">' +
            '<button type="button" class="exp-nav-btn" data-view="list" title="Vista de lista"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/></svg></button>' +
            '<button type="button" class="exp-nav-btn" data-view="grid" title="Vista de iconos grandes"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg></button>' +
          '</div>' +
        '</div>' +
        '<div class="exp-colhead">' +
          '<label class="exp-chk-wrap" title="Seleccionar o deseleccionar todo en esta vista"><input type="checkbox" class="exp-chk exp-master-chk" /></label>' +
          '<span class="exp-col-name">Nombre</span>' +
          '<span class="exp-col-sz">Tamaño</span>' +
          '<span class="exp-col-act"></span>' +
        '</div>' +
        '<div class="zip-list exp-list"></div>';

      const vidAside = document.createElement("aside");
      vidAside.className = "exp-videos-aside";
      vidAside.style.display = "none";
      vidAside.innerHTML =
        '<div class="vid-aside-head">' +
          '<span class="vid-aside-title">Vídeos</span>' +
          '<div class="exp-view-toggle">' +
            '<button type="button" class="vid-mode-btn" data-vmode="list" title="Lista minimalista"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="20" y2="18"/></svg></button>' +
            '<button type="button" class="vid-mode-btn" data-vmode="posters" title="Carátulas de películas"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="10" rx="1"/><rect x="14" y="3" width="7" height="10" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/><rect x="14" y="16" width="7" height="5" rx="1"/></svg></button>' +
          '</div>' +
        '</div>' +
        '<div class="vid-aside-body"></div>';

      card.querySelector(".gal-name").textContent = FILENAME;
      const dlZipBtn = card.querySelector(".exp-dl-zip-btn");
      const metaEl = card.querySelector(".gal-meta");
      const listEl = card.querySelector(".exp-list");
      const colHeadEl = card.querySelector(".exp-colhead");
      const searchInput = card.querySelector(".gal-search");
      const backBtn = card.querySelector('[data-act="back"]');
      const fwdBtn = card.querySelector('[data-act="fwd"]');
      const upBtn = card.querySelector('[data-act="up"]');
      const listViewBtn = card.querySelector('[data-view="list"]');
      const gridViewBtn = card.querySelector('[data-view="grid"]');
      const crumbsEl = card.querySelector(".exp-crumbs");
      const masterChk = card.querySelector(".exp-master-chk");
      const vidAsideTitle = vidAside.querySelector(".vid-aside-title");
      const vidAsideBody = vidAside.querySelector(".vid-aside-body");
      const vidListBtn = vidAside.querySelector('[data-vmode="list"]');
      const vidPostersBtn = vidAside.querySelector('[data-vmode="posters"]');

      const FULL_ZIP_URL = withAuth(APP_BASE + "/dl/" + encodedToken + "/" + encodedName + "?download=1");
      const DL_ENTRY_BASE = APP_BASE + "/dl-entry/" + encodedToken;
      const DL_ZIP_POST = withAuth(APP_BASE + "/dl-zip/" + encodedToken);

      shell.appendChild(card);
      shell.appendChild(vidAside);
      wrap.appendChild(shell);
      viewerPanel.appendChild(wrap);

      const fmtSize = bytes => {
        const b = Number(bytes) || 0;
        if (b >= 1073741824) return (b / 1073741824).toFixed(2) + " GB";
        if (b >= 1048576) return (b / 1048576).toFixed(1) + " MB";
        if (b >= 1024) return Math.max(1, Math.round(b / 1024)) + " KB";
        return b + " B";
      };

      const VIDEO_FILE_RE = /\\.(mp4|webm|mov|m4v|mkv|ogv|avi|ts|m2ts|wmv|flv)$/i;
      const AUDIO_FILE_RE = /\\.(flac|wav|mp3|ogg|opus|m4a|aac|alac|aiff|wma)$/i;
      const IMAGE_FILE_RE = /\\.(png|jpe?g|gif|webp|avif|svg|bmp|ico|heic|heif|tiff?|cr2|cr3|nef|arw|dng)$/i;
      const SUB_FILE_RE = /\\.(srt|vtt|ass|ssa|sub)$/i;
      const DOC_FILE_RE = /\\.(pdf|docx?|odt|rtf|pptx?|xlsx?)$/i;
      const CODE_FILE_RE = /\\.(txt|md|json|jsx?|tsx?|py|rs|go|c|cpp|h|cs|java|html|css|scss|xml|ya?ml|toml|ini|cfg|conf|log|sh|ps1|bat|sql|csv|nfo)$/i;
      const ARCHIVE_FILE_RE = /\\.(zip|rar|7z|tar|gz|bz2|xz)$/i;
      const EXEC_FILE_RE = /\\.(exe|msi|dmg|pkg|deb|rpm|iso|apk|appimage)$/i;

      const buildTypeSvg = (type, sz) => {
        const s = String(sz);
        if (type === "folder") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-2Z"/></svg>';
        if (type === "video") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2.5"/><polygon points="10 9 16 12 10 15 10 9" fill="currentColor" stroke="none"/></svg>';
        if (type === "audio") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>';
        if (type === "image") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" stroke="none"/><path d="m21 15-5-5L5 21"/></svg>';
        if (type === "sub") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><line x1="6" y1="12" x2="10" y2="12"/><line x1="14" y1="12" x2="18" y2="12"/><line x1="6" y1="16" x2="14" y2="16"/></svg>';
        if (type === "doc") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>';
        if (type === "code") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>';
        if (type === "archive") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/><path d="M10 8h4M10 12h4M10 16h4"/></svg>';
        if (type === "exec") return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>';
        return '<svg width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
      };

      const classifyFileType = name => {
        if (VIDEO_FILE_RE.test(name)) return { type: "video", playable: true };
        if (AUDIO_FILE_RE.test(name)) return { type: "audio", playable: true };
        if (IMAGE_FILE_RE.test(name)) return { type: "image", playable: false };
        if (SUB_FILE_RE.test(name)) return { type: "sub", playable: false };
        if (DOC_FILE_RE.test(name)) return { type: "doc", playable: false };
        if (CODE_FILE_RE.test(name)) return { type: "code", playable: false };
        if (ARCHIVE_FILE_RE.test(name)) return { type: "archive", playable: false };
        if (EXEC_FILE_RE.test(name)) return { type: "exec", playable: false };
        return { type: "file", playable: false };
      };

      const dlRowSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v13"/><path d="m6 11 6 6 6-6"/><path d="M5 20h14"/></svg>';
      const miniPlaySvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7-11-7Z"/></svg>';
      const openEntryInPlayer = relPath => {
        window.location.href = withAuth(APP_BASE + "/watch/" + encodedToken + "?entry=" + encodeURIComponent(relPath));
      };

      let viewMode = "list";
      try { if (localStorage.getItem("dp2p_exp_view") === "grid") viewMode = "grid"; } catch {}
      let vidAsideMode = "posters";
      try { if (localStorage.getItem("dp2p_vid_view") === "list") vidAsideMode = "list"; } catch {}

      let allFiles = [];
      let videoFiles = [];
      let postersMap = null;
      let postersLoading = false;
      const selectedPaths = new Set();

      const submitSelectiveZip = paths => {
        const form = document.createElement("form");
        form.method = "POST";
        form.action = DL_ZIP_POST;
        form.style.display = "none";
        const inp = document.createElement("input");
        inp.type = "hidden";
        inp.name = "paths";
        inp.value = JSON.stringify(paths);
        form.appendChild(inp);
        document.body.appendChild(form);
        form.submit();
        setTimeout(() => form.remove(), 1500);
      };

      dlZipBtn.onclick = () => {
        if (allFiles.length === 0) {
          window.location.href = FULL_ZIP_URL;
          return;
        }
        if (selectedPaths.size === 0) return;
        if (selectedPaths.size === allFiles.length) {
          window.location.href = FULL_ZIP_URL;
          return;
        }
        submitSelectiveZip(Array.from(selectedPaths));
      };

      const syncViewModeBtns = () => {
        listViewBtn.classList.toggle("active", viewMode === "list");
        gridViewBtn.classList.toggle("active", viewMode === "grid");
        colHeadEl.style.display = viewMode === "list" ? "grid" : "none";
        listEl.classList.toggle("grid-view", viewMode === "grid");
      };

      const renderVideoAside = () => {
        if (!videoFiles.length) {
          vidAside.style.display = "none";
          return;
        }
        vidAside.style.display = "flex";
        vidAsideTitle.textContent = "Vídeos (" + videoFiles.length + ")";
        vidListBtn.classList.toggle("active", vidAsideMode === "list");
        vidPostersBtn.classList.toggle("active", vidAsideMode === "posters");
        vidAsideBody.innerHTML = "";

        if (vidAsideMode === "posters") {
          if (!postersMap && !postersLoading) {
            postersLoading = true;
            const loading = document.createElement("div");
            loading.className = "vid-aside-status";
            loading.textContent = "Buscando carátulas...";
            vidAsideBody.appendChild(loading);
            fetch(withAuth(PREVIEW_BASE + "?kind=posters"))
              .then(resp => resp.json())
              .then(d => {
                postersMap = (d && d.posters) ? d.posters : {};
                postersLoading = false;
                renderVideoAside();
              })
              .catch(() => {
                postersMap = {};
                postersLoading = false;
                renderVideoAside();
              });
            return;
          }
          if (postersLoading) {
            const loading = document.createElement("div");
            loading.className = "vid-aside-status";
            loading.textContent = "Buscando carátulas...";
            vidAsideBody.appendChild(loading);
            return;
          }

          const withPoster = [];
          const withoutPoster = [];
          for (const vf of videoFiles) {
            const info = postersMap ? postersMap[vf.path] : null;
            if (info && info.posterUrl) withPoster.push({ vf, info });
            else withoutPoster.push({ vf, info });
          }

          if (withPoster.length > 0) {
            const pGrid = document.createElement("div");
            pGrid.className = "vid-poster-grid";
            for (const item of withPoster) {
              const a = document.createElement("a");
              a.className = "vid-poster-card";
              a.href = withAuth(APP_BASE + "/watch/" + encodedToken + "?entry=" + encodeURIComponent(item.vf.path));
              a.title = item.vf.name;
              const img = document.createElement("img");
              img.src = item.info.posterUrl;
              img.alt = item.info.title || item.vf.name;
              img.loading = "lazy";
              const cap = document.createElement("div");
              cap.className = "vid-poster-cap";
              cap.textContent = item.info.title || item.vf.name.replace(VIDEO_FILE_RE, "");
              a.appendChild(img);
              a.appendChild(cap);
              pGrid.appendChild(a);
            }
            vidAsideBody.appendChild(pGrid);
          }

          if (withoutPoster.length > 0) {
            if (withPoster.length > 0) {
              const sepLabel = document.createElement("div");
              sepLabel.className = "vid-aside-sub";
              sepLabel.textContent = "Otros vídeos";
              vidAsideBody.appendChild(sepLabel);
            }
            for (const item of withoutPoster) {
              const a = document.createElement("a");
              a.className = "vid-min-item";
              a.href = withAuth(APP_BASE + "/watch/" + encodedToken + "?entry=" + encodeURIComponent(item.vf.path));
              a.title = item.vf.name;
              a.innerHTML = '<span class="vid-min-play">' + miniPlaySvg + '</span><span class="vid-min-name"></span><span class="vid-min-sz"></span>';
              a.querySelector(".vid-min-name").textContent = item.vf.name.replace(VIDEO_FILE_RE, "");
              a.querySelector(".vid-min-sz").textContent = fmtSize(item.vf.size);
              vidAsideBody.appendChild(a);
            }
          }
          return;
        }

        for (const vf of videoFiles) {
          const a = document.createElement("a");
          a.className = "vid-min-item";
          a.href = withAuth(APP_BASE + "/watch/" + encodedToken + "?entry=" + encodeURIComponent(vf.path));
          a.title = vf.name;
          a.innerHTML = '<span class="vid-min-play">' + miniPlaySvg + '</span><span class="vid-min-name"></span><span class="vid-min-sz"></span>';
          a.querySelector(".vid-min-name").textContent = vf.name.replace(VIDEO_FILE_RE, "");
          a.querySelector(".vid-min-sz").textContent = fmtSize(vf.size);
          vidAsideBody.appendChild(a);
        }
      };

      vidListBtn.onclick = () => {
        vidAsideMode = "list";
        try { localStorage.setItem("dp2p_vid_view", "list"); } catch {}
        renderVideoAside();
      };
      vidPostersBtn.onclick = () => {
        vidAsideMode = "posters";
        try { localStorage.setItem("dp2p_vid_view", "posters"); } catch {}
        renderVideoAside();
      };

      try {
        const r = await fetch(withAuth(PREVIEW_BASE + "?kind=zip"));
        const data = await r.json();
        const rawEntries = Array.isArray(data.entries) ? data.entries : [];
        allFiles = rawEntries
          .filter(en => en && !en.isDir && en.path)
          .map(en => ({
            path: String(en.path).replace(/\\\\/g, "/").replace(/^\\/+/, ""),
            size: Number(en.size) || 0
          }));
        allFiles.forEach(f => selectedPaths.add(f.path));

        videoFiles = allFiles
          .filter(f => VIDEO_FILE_RE.test(f.path))
          .map(f => ({ name: f.path.split("/").pop() || f.path, path: f.path, size: f.size }))
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));

        const makeDirNode = (name, pathStr) => ({
          name,
          path: pathStr,
          dirs: new Map(),
          files: [],
          descendantFiles: [],
          totalSize: 0
        });
        const rootNode = makeDirNode(FILENAME.replace(/\\.zip$/i, "") || "Inicio", "");

        for (const f of allFiles) {
          const parts = f.path.split("/").filter(Boolean);
          if (!parts.length) continue;
          let cur = rootNode;
          cur.descendantFiles.push(f);
          cur.totalSize += f.size;
          for (let i = 0; i < parts.length - 1; i++) {
            const seg = parts[i];
            if (!cur.dirs.has(seg)) {
              const nextPath = cur.path ? (cur.path + "/" + seg) : seg;
              cur.dirs.set(seg, makeDirNode(seg, nextPath));
            }
            cur = cur.dirs.get(seg);
            cur.descendantFiles.push(f);
            cur.totalSize += f.size;
          }
          cur.files.push({ name: parts[parts.length - 1], path: f.path, size: f.size });
        }

        let baseRoot = rootNode;
        if (rootNode.files.length === 0 && rootNode.dirs.size === 1) {
          baseRoot = Array.from(rootNode.dirs.values())[0];
        }

        const getNodeByRel = rel => {
          if (!rel) return baseRoot;
          const segs = rel.split("/").filter(Boolean);
          let cur = baseRoot;
          for (const s of segs) {
            if (!cur.dirs.has(s)) return baseRoot;
            cur = cur.dirs.get(s);
          }
          return cur;
        };

        let navHistory = [""];
        let navIndex = 0;

        const updateHeaderStats = () => {
          const totalCount = allFiles.length || Number(data.totalFiles) || 0;
          let selBytes = 0;
          for (const f of allFiles) {
            if (selectedPaths.has(f.path)) selBytes += f.size;
          }
          metaEl.textContent = totalCount + " archivos · " + (FILE_SIZE || fmtSize(rootNode.totalSize)) + " · " + selectedPaths.size + " seleccionados (" + fmtSize(selBytes) + ")";
          dlZipBtn.disabled = allFiles.length > 0 && selectedPaths.size === 0;
          if (selectedPaths.size === 0 && allFiles.length > 0) {
            dlZipBtn.textContent = "Selecciona archivos";
          } else if (selectedPaths.size < allFiles.length) {
            dlZipBtn.textContent = "Descargar selección .zip (" + selectedPaths.size + ")";
          } else {
            dlZipBtn.textContent = "Descargar .zip";
          }
        };

        const navigateTo = (rel, pushHistory = true) => {
          const clean = rel || "";
          if (pushHistory && navHistory[navIndex] !== clean) {
            navHistory = navHistory.slice(0, navIndex + 1);
            navHistory.push(clean);
            navIndex = navHistory.length - 1;
          }
          renderExplorer();
        };

        const renderExplorer = () => {
          syncViewModeBtns();
          const curRel = navHistory[navIndex] || "";
          const curNode = getNodeByRel(curRel);
          const q = (searchInput.value || "").trim().toLowerCase();

          backBtn.disabled = navIndex <= 0;
          fwdBtn.disabled = navIndex >= navHistory.length - 1;
          upBtn.disabled = !curRel;

          crumbsEl.innerHTML = "";
          const rootCrumb = document.createElement("button");
          rootCrumb.type = "button";
          rootCrumb.className = "exp-crumb" + (!curRel ? " active" : "");
          rootCrumb.textContent = baseRoot.name || "Inicio";
          rootCrumb.onclick = () => navigateTo("");
          crumbsEl.appendChild(rootCrumb);

          if (curRel) {
            const segs = curRel.split("/").filter(Boolean);
            let acc = "";
            segs.forEach((seg, idx) => {
              acc = acc ? (acc + "/" + seg) : seg;
              const sep = document.createElement("span");
              sep.className = "exp-crumb-sep";
              sep.textContent = "/";
              crumbsEl.appendChild(sep);
              const btn = document.createElement("button");
              btn.type = "button";
              btn.className = "exp-crumb" + (idx === segs.length - 1 ? " active" : "");
              btn.textContent = seg;
              const targetRel = acc;
              btn.onclick = () => navigateTo(targetRel);
              crumbsEl.appendChild(btn);
            });
          }

          listEl.innerHTML = "";

          let visibleDirs = [];
          let visibleFiles = [];
          if (q) {
            visibleFiles = curNode.descendantFiles
              .filter(f => f.path.toLowerCase().includes(q))
              .map(f => ({
                name: f.path.startsWith(baseRoot.path + "/") ? f.path.slice(baseRoot.path.length + 1) : f.path,
                path: f.path,
                size: f.size
              }))
              .slice(0, 500);
          } else {
            visibleDirs = Array.from(curNode.dirs.values()).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
            visibleFiles = curNode.files.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
          }

          const scopeFiles = q ? visibleFiles : curNode.descendantFiles;
          let selInScope = 0;
          for (const f of scopeFiles) {
            if (selectedPaths.has(f.path)) selInScope++;
          }
          masterChk.checked = scopeFiles.length > 0 && selInScope === scopeFiles.length;
          masterChk.indeterminate = selInScope > 0 && selInScope < scopeFiles.length;
          masterChk.onchange = () => {
            if (masterChk.checked) scopeFiles.forEach(f => selectedPaths.add(f.path));
            else scopeFiles.forEach(f => selectedPaths.delete(f.path));
            renderExplorer();
          };

          const isGrid = viewMode === "grid";

          for (const d of visibleDirs) {
            let dSel = 0;
            for (const df of d.descendantFiles) {
              if (selectedPaths.has(df.path)) dSel++;
            }
            const chkWrap = document.createElement("label");
            chkWrap.className = "exp-chk-wrap";
            chkWrap.onclick = e => e.stopPropagation();
            const chk = document.createElement("input");
            chk.type = "checkbox";
            chk.className = "exp-chk";
            chk.checked = d.descendantFiles.length > 0 && dSel === d.descendantFiles.length;
            chk.indeterminate = dSel > 0 && dSel < d.descendantFiles.length;
            chk.onchange = () => {
              if (chk.checked) d.descendantFiles.forEach(df => selectedPaths.add(df.path));
              else d.descendantFiles.forEach(df => selectedPaths.delete(df.path));
              renderExplorer();
            };
            chkWrap.appendChild(chk);

            const openDir = () => {
              const nextRel = curRel ? (curRel + "/" + d.name) : d.name;
              navigateTo(nextRel);
            };

            if (isGrid) {
              const tile = document.createElement("div");
              tile.className = "exp-tile exp-dir-row";
              const top = document.createElement("div");
              top.className = "exp-tile-top";
              top.appendChild(chkWrap);
              const ico = document.createElement("div");
              ico.className = "exp-tile-ico exp-ico t-folder";
              ico.innerHTML = buildTypeSvg("folder", 44);
              const nm = document.createElement("div");
              nm.className = "exp-tile-name";
              nm.textContent = d.name;
              nm.title = d.name;
              const sub = document.createElement("div");
              sub.className = "exp-tile-sub";
              sub.textContent = d.descendantFiles.length + " · " + fmtSize(d.totalSize);
              tile.appendChild(top);
              tile.appendChild(ico);
              tile.appendChild(nm);
              tile.appendChild(sub);
              tile.onclick = openDir;
              listEl.appendChild(tile);
            } else {
              const row = document.createElement("div");
              row.className = "exp-row exp-dir-row";
              const nameCell = document.createElement("div");
              nameCell.className = "exp-name-cell";
              const ico = document.createElement("span");
              ico.className = "exp-ico t-folder";
              ico.innerHTML = buildTypeSvg("folder", 17);
              const nm = document.createElement("span");
              nm.className = "exp-name";
              nm.textContent = d.name;
              const cnt = document.createElement("span");
              cnt.className = "exp-subcount";
              cnt.textContent = d.descendantFiles.length + (d.descendantFiles.length === 1 ? " elemento" : " elementos");
              nameCell.appendChild(ico);
              nameCell.appendChild(nm);
              nameCell.appendChild(cnt);

              const szCell = document.createElement("span");
              szCell.className = "zip-sz";
              szCell.textContent = fmtSize(d.totalSize);

              const actCell = document.createElement("span");
              actCell.className = "exp-act-cell";

              row.appendChild(chkWrap);
              row.appendChild(nameCell);
              row.appendChild(szCell);
              row.appendChild(actCell);
              row.onclick = openDir;
              listEl.appendChild(row);
            }
          }

          for (const f of visibleFiles) {
            const ft = classifyFileType(f.name);
            const chkWrap = document.createElement("label");
            chkWrap.className = "exp-chk-wrap";
            chkWrap.onclick = e => e.stopPropagation();
            const chk = document.createElement("input");
            chk.type = "checkbox";
            chk.className = "exp-chk";
            chk.checked = selectedPaths.has(f.path);
            chk.onchange = () => {
              if (chk.checked) selectedPaths.add(f.path);
              else selectedPaths.delete(f.path);
              renderExplorer();
            };
            chkWrap.appendChild(chk);

            const dlA = document.createElement("a");
            dlA.className = "exp-dl-btn";
            dlA.href = withAuth(DL_ENTRY_BASE + "?path=" + encodeURIComponent(f.path));
            dlA.download = f.path.split("/").pop() || "archivo";
            dlA.title = "Descargar archivo individual";
            dlA.innerHTML = dlRowSvg;
            dlA.onclick = e => e.stopPropagation();

            if (isGrid) {
              const tile = document.createElement("div");
              tile.className = "exp-tile" + (ft.playable ? " playable" : "");
              const top = document.createElement("div");
              top.className = "exp-tile-top";
              top.appendChild(chkWrap);
              top.appendChild(dlA);
              const ico = document.createElement("div");
              ico.className = "exp-tile-ico exp-ico t-" + ft.type;
              ico.innerHTML = buildTypeSvg(ft.type, 42);
              const nm = document.createElement("div");
              nm.className = "exp-tile-name";
              nm.textContent = f.name;
              nm.title = ft.playable ? (f.name + " (clic para reproducir)") : f.path;
              const sub = document.createElement("div");
              sub.className = "exp-tile-sub";
              sub.textContent = fmtSize(f.size);
              tile.appendChild(top);
              tile.appendChild(ico);
              tile.appendChild(nm);
              tile.appendChild(sub);
              if (ft.playable) tile.onclick = () => openEntryInPlayer(f.path);
              listEl.appendChild(tile);
            } else {
              const row = document.createElement("div");
              row.className = "exp-row" + (ft.playable ? " playable" : "");
              const nameCell = document.createElement("div");
              nameCell.className = "exp-name-cell";
              const ico = document.createElement("span");
              ico.className = "exp-ico t-" + ft.type;
              ico.innerHTML = buildTypeSvg(ft.type, 17);
              const nm = document.createElement("span");
              nm.className = "exp-name";
              nm.textContent = f.name;
              nm.title = ft.playable ? (f.name + " (clic para reproducir)") : f.path;
              nameCell.appendChild(ico);
              nameCell.appendChild(nm);

              const szCell = document.createElement("span");
              szCell.className = "zip-sz";
              szCell.textContent = fmtSize(f.size);

              const actCell = document.createElement("span");
              actCell.className = "exp-act-cell";
              actCell.appendChild(dlA);

              row.appendChild(chkWrap);
              row.appendChild(nameCell);
              row.appendChild(szCell);
              row.appendChild(actCell);
              if (ft.playable) row.onclick = () => openEntryInPlayer(f.path);
              listEl.appendChild(row);
            }
          }

          if (visibleDirs.length === 0 && visibleFiles.length === 0) {
            const empty = document.createElement("div");
            empty.className = "exp-empty";
            empty.textContent = q ? "No hay archivos que coincidan con el filtro." : "Esta carpeta está vacía.";
            listEl.appendChild(empty);
          }

          updateHeaderStats();
        };

        backBtn.onclick = () => {
          if (navIndex > 0) { navIndex--; renderExplorer(); }
        };
        fwdBtn.onclick = () => {
          if (navIndex < navHistory.length - 1) { navIndex++; renderExplorer(); }
        };
        upBtn.onclick = () => {
          const curRel = navHistory[navIndex] || "";
          if (!curRel) return;
          const parts = curRel.split("/").filter(Boolean);
          parts.pop();
          navigateTo(parts.join("/"));
        };
        listViewBtn.onclick = () => {
          viewMode = "list";
          try { localStorage.setItem("dp2p_exp_view", "list"); } catch {}
          renderExplorer();
        };
        gridViewBtn.onclick = () => {
          viewMode = "grid";
          try { localStorage.setItem("dp2p_exp_view", "grid"); } catch {}
          renderExplorer();
        };
        searchInput.oninput = () => renderExplorer();
        renderExplorer();
        renderVideoAside();
      } catch {
        metaEl.textContent = "Archivo ZIP listo para descargar (" + FILE_SIZE + ")";
      }
      return;
    }

    if (kind === "code") {
      player.style.display = "none";
      const wrap = document.createElement("div");
      wrap.className = "doc-viewer zip-viewer";
      const card = document.createElement("div");
      card.className = "gal-card";
      card.innerHTML = '<div class="gal-head"><div><div class="gal-name"></div><div class="gal-meta">Cargando vista previa de texto...</div></div><div class="gal-head-acts"><button type="button" class="gal-btn copy-code">Copiar</button><a class="gal-btn primary" download>Descargar</a></div></div><pre class="code-pre"></pre>';
      card.querySelector(".gal-name").textContent = FILENAME;
      card.querySelector("a").href = withAuth(APP_BASE + "/dl/" + encodedToken + "/" + encodedName + "?download=1");
      wrap.appendChild(card);
      viewerPanel.appendChild(wrap);

      try {
        const r = await fetch(withAuth(PREVIEW_BASE + "?kind=text"));
        const data = await r.json();
        card.querySelector(".gal-meta").textContent = FILE_SIZE + (data.truncated ? " (mostrando los primeros 512 KB)" : "");
        const pre = card.querySelector(".code-pre");
        pre.textContent = data.content || "";
        card.querySelector(".copy-code").onclick = async () => {
          try { await navigator.clipboard.writeText(data.content || ""); showOsd("Texto copiado", 1200); } catch {}
        };
      } catch {
        card.querySelector(".gal-meta").textContent = "No se pudo previsualizar. Usa Descargar.";
      }
    }
  };

  const initPlayback = async metaData => {
    meta = metaData;
    viewerKind = (meta && meta.viewerKind) || INITIAL_KIND || "video";
    let initSubTrack = -1;

    if (viewerKind !== "video" && viewerKind !== "audio") {
      metaResolved = true;
      await setupNonVideoViewer(viewerKind);
      return;
    }
    if (viewerKind === "audio") {
      await setupNonVideoViewer("audio");
    }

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

      const cap = viewerKind === "audio"
        ? { supported: true, powerEfficient: false }
        : await probeBrowserCodecAndHardware(meta.videoCodec, meta.width, meta.height);
      hwDecodeActive = cap.powerEfficient;
      useStreamEndpoint = !meta.directPlayable || currentAudioIdx !== 0 || currentQuality !== "orig";
      if (!cap.supported) {
        forceCompatH264 = true;
        useStreamEndpoint = true;
      }

      if (viewerKind === "video" && !hasStartedPlayback && posterBackdrop && meta.tmdb && meta.tmdb.posterUrl) {
        if (posterBg) posterBg.src = meta.tmdb.posterUrl;
        if (posterImg) posterImg.src = meta.tmdb.posterUrl;
        if (posterMeta) {
          posterMeta.textContent = meta.tmdb.title + (meta.tmdb.epInfo ? (" · " + meta.tmdb.epInfo) : "");
        }
        posterBackdrop.classList.remove("hidden");
        posterBackdrop.classList.add("visible");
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
      try {
        const savedSec = Number(localStorage.getItem(RESUME_KEY));
        if (Number.isFinite(savedSec) && savedSec > 15 && (!totalDuration || savedSec < totalDuration - 20)) {
          if (resumePill && resumeBtn && resumeDismiss) {
            resumeBtn.textContent = "Reanudar en " + fmtTime(savedSec);
            resumePill.classList.add("visible");
            resumeBtn.onclick = () => {
              resumePill.classList.remove("visible");
              void seekTo(savedSec, { keepPaused: false });
            };
            resumeDismiss.onclick = () => {
              resumePill.classList.remove("visible");
            };
          }
        }
      } catch {}
    }

    isApplyingRemoteSync = true;
    if (!useStreamEndpoint && !forceCompatH264 && currentQuality === "orig" && currentAudioIdx === 0) {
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
    }

    updateLockCtrlUI();
    connectRoomEvents();
    scheduleHeartbeat();
    void pushLocalRpc(true);
    scheduleRpcUpdates();
  };

  if (INITIAL_KIND !== "video" && INITIAL_KIND !== "audio") {
    metaReadyPromise = initPlayback({ viewerKind: INITIAL_KIND });
  } else {
    metaReadyPromise = fetch(META_URL)
      .then(r => (r.ok ? r.json() : null))
      .catch(() => null)
      .then(data => initPlayback(data));
  }
})();`;

export const WATCH_JS_VERSION = (() => {
    let h = 2166136261;
    for (let i = 0; i < WATCH_PLAYER_JS.length; i++) {
        h ^= WATCH_PLAYER_JS.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
})();

export function renderPinPromptHtml(params: {
    token: string;
    filename: string;
    size: number;
}): string {
    const safeTitle = escapeHtml(params.filename);
    const safeToken = escapeHtml(params.token);
    const safeSize = escapeHtml(formatBytes(params.size));
    return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle} — Enlace protegido</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100vh;
    background: radial-gradient(circle at 20% 20%, rgba(88,101,242,0.18), transparent 45%), #06080d;
    color: #f4f4f5;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }
  .card {
    width: min(400px, 100%);
    padding: 28px 24px;
    border-radius: 16px;
    background: rgba(15, 18, 26, 0.94);
    border: 1px solid rgba(255,255,255,0.1);
    box-shadow: 0 20px 50px rgba(0,0,0,0.65);
    display: flex;
    flex-direction: column;
    gap: 14px;
    text-align: center;
  }
  .ico {
    width: 48px;
    height: 48px;
    margin: 0 auto;
    border-radius: 12px;
    background: rgba(88, 101, 242, 0.18);
    color: #7983f5;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  h1 { font-size: 1.05rem; font-weight: 700; word-break: break-word; }
  p { font-size: 0.85rem; color: #94a3b8; }
  input {
    width: 100%;
    padding: 11px 14px;
    border-radius: 10px;
    border: 1px solid rgba(255,255,255,0.14);
    background: #090b10;
    color: #fff;
    font-size: 1rem;
    text-align: center;
    letter-spacing: 0.14em;
    outline: none;
  }
  input:focus { border-color: #5865f2; }
  button {
    padding: 11px 16px;
    border: none;
    border-radius: 10px;
    background: #5865f2;
    color: #fff;
    font-weight: 700;
    font-size: 0.92rem;
    cursor: pointer;
  }
  button:hover { filter: brightness(1.08); }
  .err { font-size: 0.82rem; color: #f87171; min-height: 18px; }
</style>
</head>
<body>
  <form class="card" id="pinForm">
    <div class="ico">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2Zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2Zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2Z"/></svg>
    </div>
    <h1>${safeTitle}</h1>
    <p>${safeSize} • Enlace protegido con PIN</p>
    <input id="pinInput" type="password" autocomplete="off" placeholder="Introduce el PIN" autofocus />
    <div class="err" id="errText"></div>
    <button type="submit">Desbloquear</button>
  </form>
  <script>
    const form = document.getElementById("pinForm");
    const inp = document.getElementById("pinInput");
    const err = document.getElementById("errText");
    form.onsubmit = async e => {
      e.preventDefault();
      err.textContent = "";
      try {
        const appBaseMatch = /^(.*?\/p2p\/app)(?:\/|$)/i.exec(window.location.pathname || "");
        const appBase = appBaseMatch ? appBaseMatch[1] : "";
        const r = await fetch(appBase + "/auth/${safeToken}", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pin: inp.value })
        });
        const data = await r.json().catch(() => null);
        if (r.ok && data && data.ok) {
          const u = new URL(window.location.href);
          if (data.auth) u.searchParams.set("auth", data.auth);
          window.location.replace(u.toString());
        } else {
          err.textContent = (data && data.error) || "PIN incorrecto";
        }
      } catch {
        err.textContent = "Error de conexión";
      }
    };
  </script>
</body>
</html>`;
}

export function renderWatchPlayerHtml(params: {
    token: string;
    filename: string;
    size: number;
    viewerKind?: string;
}): string {
    const safeTitle = escapeHtml(params.filename);
    const safeToken = escapeHtml(params.token);
    const safeSize = escapeHtml(formatBytes(params.size));
    const safeKind = escapeHtml(params.viewerKind || "video");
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
  .stage[data-kind="zip"] #player,
  .stage[data-kind="zip"] #centerPlay,
  .stage[data-kind="zip"] #osc,
  .stage[data-kind="zip"] #subOverlay,
  .stage[data-kind="zip"] #skipFloat,
  .stage[data-kind="image"] #player,
  .stage[data-kind="image"] #centerPlay,
  .stage[data-kind="image"] #osc,
  .stage[data-kind="pdf"] #player,
  .stage[data-kind="pdf"] #centerPlay,
  .stage[data-kind="pdf"] #osc,
  .stage[data-kind="code"] #player,
  .stage[data-kind="code"] #centerPlay,
  .stage[data-kind="code"] #osc { display: none !important; }
  .stage[data-kind="zip"] { background: #070a10; }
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
    gap: 10px;
    padding: 0;
    background: transparent;
    border: none;
    box-shadow: none;
    z-index: 9;
  }
  .stage.sync-mode .sync-bar { display: flex; }
  .sync-play {
    width: 36px;
    height: 36px;
    border-radius: 999px;
    border: none;
    background: transparent;
    color: rgba(255,255,255,0.92);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 2px 6px rgba(0,0,0,0.85));
    transition: transform 120ms ease, color 120ms ease;
  }
  .sync-play:hover { color: #f59e0b; transform: scale(1.08); }
  .sync-step {
    width: 38px;
    height: 38px;
    border-radius: 999px;
    border: none;
    background: rgba(14, 15, 20, 0.72);
    backdrop-filter: blur(8px);
    box-shadow: 0 4px 14px rgba(0,0,0,0.45);
    color: #fff;
    font-size: 20px;
    font-weight: 600;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background 120ms ease, color 120ms ease, transform 100ms ease;
  }
  .sync-step:hover { background: rgba(245, 158, 11, 0.92); color: #111; }
  .sync-step:active { transform: scale(0.94); }
  .sync-val {
    min-width: 68px;
    padding: 4px 6px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #f59e0b;
    font-size: 16px;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
    text-shadow: 0 2px 8px rgba(0,0,0,0.95);
    cursor: pointer;
    font-family: inherit;
  }
  .sync-val:hover { color: #fcd34d; }
  .sync-done {
    width: 32px;
    height: 32px;
    margin-left: 2px;
    border-radius: 999px;
    border: none;
    background: transparent;
    color: rgba(255,255,255,0.82);
    font-size: 14px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 2px 6px rgba(0,0,0,0.85));
  }
  .sync-done:hover { color: #fff; transform: scale(1.08); }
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
  .popover.wide { max-width: 440px; }
  .popover.wide.sub-expanded { max-width: 660px; }
  .pop-sub-grid {
    display: flex;
    align-items: stretch;
    gap: 8px;
    min-width: 340px;
  }
  .pop-sub-list {
    width: 170px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 46vh;
    overflow-y: auto;
  }
  .pop-sub-variants {
    width: 225px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 46vh;
    overflow-y: auto;
    padding-left: 8px;
    border-left: 1px solid rgba(255,255,255,0.08);
  }
  .pop-item.expanded {
    background: rgba(255,255,255,0.12);
    color: #fff;
  }
  .pop-item-add { color: #38bdf8; font-size: 12px; }
  .pop-sub-empty { padding: 10px; font-size: 12px; color: rgba(255,255,255,0.55); }
  .sub-origin-pill {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 999px;
    flex-shrink: 0;
  }
  .sub-origin-native { background: rgba(34,197,94,0.18); color: #86efac; }
  .sub-origin-opensubtitles { background: rgba(56,189,248,0.18); color: #7dd3fc; }
  .sub-origin-local { background: rgba(245,158,11,0.18); color: #fcd34d; }
  .resume-pill {
    position: absolute;
    left: 50%;
    bottom: 118px;
    transform: translateX(-50%);
    display: none;
    align-items: center;
    gap: 4px;
    padding: 4px 6px 4px 12px;
    border-radius: 999px;
    background: rgba(14,15,20,0.92);
    border: 1px solid rgba(245,158,11,0.55);
    box-shadow: 0 8px 24px rgba(0,0,0,0.65);
    z-index: 8;
  }
  .resume-pill.visible { display: inline-flex; }
  .resume-btn {
    border: none;
    background: transparent;
    color: #fbbf24;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
    font-family: inherit;
  }
  .resume-dismiss {
    border: none;
    background: transparent;
    color: rgba(255,255,255,0.6);
    width: 24px;
    height: 24px;
    border-radius: 999px;
    cursor: pointer;
    font-weight: 700;
  }
  .resume-dismiss:hover { background: rgba(255,255,255,0.1); color: #fff; }
  .viewer-panel {
    position: absolute;
    inset: 0;
    display: none;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    background: radial-gradient(circle at 50% 20%, rgba(88,101,242,0.12), #05070c 70%);
    z-index: 3;
  }
  .audio-studio {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 18px;
    width: min(680px, 92vw);
    padding: 28px;
    border-radius: 18px;
    background: rgba(13,17,24,0.9);
    border: 1px solid rgba(255,255,255,0.1);
  }
  .audio-art {
    width: 150px;
    height: 150px;
    border-radius: 14px;
    background: rgba(255,255,255,0.05);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    color: rgba(255,255,255,0.55);
  }
  .audio-art img { width: 100%; height: 100%; object-fit: cover; }
  .audio-art svg { display: none; }
  .audio-art.fallback svg { display: block; }
  .audio-meta { text-align: center; max-width: 100%; }
  .audio-title { font-size: 1.05rem; font-weight: 700; word-break: break-word; }
  .audio-sub { font-size: 0.82rem; color: #94a3b8; margin-top: 4px; }
  .audio-wave { width: 100%; max-width: 640px; height: 110px; }
  .img-viewer, .doc-viewer {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .gallery-topbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 64px 10px 18px;
    background: rgba(10,12,18,0.92);
    border-bottom: 1px solid rgba(255,255,255,0.08);
    z-index: 4;
  }
  .gallery-title { font-size: 13px; font-weight: 600; color: #e2e8f0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .gallery-actions, .gal-head-acts { display: flex; align-items: center; gap: 6px; }
  .gal-btn {
    padding: 6px 11px;
    border-radius: 7px;
    border: 1px solid rgba(255,255,255,0.12);
    background: rgba(255,255,255,0.07);
    color: #fff;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: none;
    font-family: inherit;
  }
  .gal-btn:hover { background: rgba(255,255,255,0.16); }
  .gal-btn.primary { background: #5865f2; border-color: transparent; }
  .gallery-img {
    margin: auto;
    max-width: 94vw;
    max-height: calc(100vh - 68px);
    object-fit: contain;
    cursor: grab;
    transition: transform 80ms linear;
  }
  .pdf-frame { flex: 1; width: 100%; border: none; background: #fff; }
  .zip-viewer {
    position: relative;
    padding: 24px 18px;
    align-items: center;
    overflow: hidden;
    background:
      radial-gradient(circle at 1px 1px, rgba(255,255,255,0.032) 1px, transparent 0) 0 0 / 28px 28px,
      #05070d;
  }
  .zip-viewer::before,
  .zip-viewer::after {
    content: "";
    position: absolute;
    inset: -25%;
    pointer-events: none;
    z-index: 0;
    will-change: transform;
  }
  .zip-viewer::before {
    background:
      radial-gradient(42% 42% at 24% 28%, rgba(88, 101, 242, 0.16), transparent 68%),
      radial-gradient(36% 36% at 78% 72%, rgba(56, 189, 248, 0.10), transparent 68%);
    animation: dp2pDriftA 26s ease-in-out infinite alternate;
  }
  .zip-viewer::after {
    background:
      radial-gradient(34% 34% at 74% 24%, rgba(245, 158, 11, 0.07), transparent 68%),
      radial-gradient(38% 38% at 28% 80%, rgba(99, 102, 241, 0.11), transparent 68%);
    animation: dp2pDriftB 34s ease-in-out infinite alternate;
  }
  @keyframes dp2pDriftA {
    0% { transform: translate3d(-3%, -2%, 0) scale(1); }
    100% { transform: translate3d(4%, 3%, 0) scale(1.06); }
  }
  @keyframes dp2pDriftB {
    0% { transform: translate3d(3%, 2%, 0) scale(1.04); }
    100% { transform: translate3d(-4%, -3%, 0) scale(0.98); }
  }
  @media (prefers-reduced-motion: reduce) {
    .zip-viewer::before, .zip-viewer::after { animation: none; }
  }
  .gal-card {
    position: relative;
    z-index: 1;
    width: min(860px, 96vw);
    height: calc(100vh - 64px);
    display: flex;
    flex-direction: column;
    border-radius: 14px;
    background: rgba(11, 15, 23, 0.78);
    backdrop-filter: blur(14px);
    border: 1px solid rgba(255,255,255,0.09);
    overflow: hidden;
  }
  .gal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px;
    padding: 14px 18px;
    border-bottom: 1px solid rgba(255,255,255,0.08);
  }
  .gal-name { font-size: 15px; font-weight: 700; word-break: break-word; }
  .gal-meta { font-size: 12px; color: #94a3b8; margin-top: 2px; }
  .gal-search {
    padding: 6px 10px;
    border-radius: 7px;
    border: 1px solid rgba(255,255,255,0.12);
    background: #07090e;
    color: #fff;
    font-size: 12px;
    outline: none;
  }
  .zip-list { flex: 1; overflow-y: auto; padding: 6px 12px; }
  .zip-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 7px 6px;
    border-bottom: 1px solid rgba(255,255,255,0.05);
    font-size: 12.5px;
  }
  .zip-path { font-family: ui-monospace, Consolas, monospace; color: #e2e8f0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .zip-sz { color: #94a3b8; flex-shrink: 0; font-variant-numeric: tabular-nums; font-size: 12px; }
  .exp-shell {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: stretch;
    justify-content: center;
    gap: 22px;
    width: min(1480px, 96vw);
    height: calc(100vh - 52px);
  }
  .exp-card { flex: 1; min-width: 0; width: auto; height: 100%; }
  .exp-title-wrap { min-width: 0; flex: 1; }
  .exp-dl-zip-btn:disabled { opacity: 0.45; cursor: not-allowed; }
  .exp-view-toggle { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .exp-nav-btn.active { background: rgba(88,101,242,0.32); border-color: rgba(88,101,242,0.7); color: #fff; }
  .exp-list.grid-view {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(146px, 1fr));
    gap: 10px;
    padding: 12px;
    align-content: start;
  }
  .exp-tile {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding: 10px 8px 12px;
    border-radius: 10px;
    background: rgba(255,255,255,0.03);
    border: 1px solid rgba(255,255,255,0.06);
    gap: 6px;
    transition: background 120ms ease, border-color 120ms ease, transform 120ms ease;
  }
  .exp-tile:hover { background: rgba(255,255,255,0.08); border-color: rgba(255,255,255,0.14); }
  .exp-tile.playable, .exp-row.playable { cursor: pointer; }
  .exp-row.playable:hover .exp-name { color: #38bdf8; }
  .exp-tile-top {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 26px;
  }
  .exp-tile-ico { margin: 4px 0 2px; }
  .exp-tile-name {
    width: 100%;
    text-align: center;
    font-size: 12px;
    font-weight: 500;
    color: #f1f5f9;
    line-height: 1.3;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .exp-tile-sub {
    font-size: 11px;
    color: #94a3b8;
    font-variant-numeric: tabular-nums;
  }
  .exp-ico.t-folder { color: #f59e0b; }
  .exp-ico.t-video { color: #38bdf8; }
  .exp-ico.t-audio { color: #a78bfa; }
  .exp-ico.t-image { color: #34d399; }
  .exp-ico.t-sub { color: #fbbf24; }
  .exp-ico.t-doc { color: #f87171; }
  .exp-ico.t-code { color: #60a5fa; }
  .exp-ico.t-archive { color: #fb923c; }
  .exp-ico.t-exec { color: #f472b6; }
  .exp-ico.t-file { color: #94a3b8; }
  .exp-videos-aside {
    width: 420px;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    padding: 6px 0 6px 18px;
    border-left: 1px solid rgba(255,255,255,0.08);
    overflow: hidden;
  }
  .vid-aside-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 2px 12px;
  }
  .vid-aside-title {
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: rgba(255,255,255,0.62);
  }
  .vid-mode-btn {
    width: 26px;
    height: 26px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: rgba(255,255,255,0.52);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .vid-mode-btn:hover { color: #fff; background: rgba(255,255,255,0.08); }
  .vid-mode-btn.active { color: #f59e0b; background: rgba(245,158,11,0.14); }
  .vid-aside-body {
    flex: 1;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-right: 4px;
  }
  .vid-aside-status {
    padding: 16px 4px;
    font-size: 12px;
    color: rgba(255,255,255,0.48);
  }
  .vid-aside-sub {
    margin: 12px 2px 4px;
    font-size: 11px;
    font-weight: 600;
    color: rgba(255,255,255,0.42);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .vid-min-item {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 6px;
    border-radius: 6px;
    text-decoration: none;
    color: rgba(255,255,255,0.82);
    font-size: 12.5px;
    transition: background 110ms ease, color 110ms ease;
  }
  .vid-min-item:hover { background: rgba(255,255,255,0.06); color: #fff; }
  .vid-min-play {
    color: rgba(56,189,248,0.8);
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
  }
  .vid-min-item:hover .vid-min-play { color: #f59e0b; }
  .vid-min-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .vid-min-sz {
    font-size: 11px;
    color: rgba(255,255,255,0.42);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .vid-poster-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }
  .vid-poster-card {
    position: relative;
    aspect-ratio: 2 / 3;
    border-radius: 8px;
    overflow: hidden;
    text-decoration: none;
    background: rgba(255,255,255,0.05);
    display: block;
  }
  .vid-poster-card img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
    transition: transform 180ms ease;
  }
  .vid-poster-card:hover img { transform: scale(1.05); }
  .vid-poster-cap {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 20px 7px 6px;
    background: linear-gradient(to top, rgba(0,0,0,0.92), rgba(0,0,0,0));
    color: #fff;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.25;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .back-explorer {
    position: absolute;
    top: 18px;
    left: 22px;
    display: none;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-radius: 999px;
    background: rgba(14, 15, 20, 0.72);
    backdrop-filter: blur(8px);
    color: rgba(255,255,255,0.9);
    font-size: 12.5px;
    font-weight: 600;
    text-decoration: none;
    z-index: 6;
    transition: opacity 220ms ease, background 120ms ease, color 120ms ease;
  }
  .back-explorer:hover { background: rgba(245,158,11,0.92); color: #111; }
  .stage.idle .back-explorer,
  .stage.sync-mode .back-explorer { opacity: 0; pointer-events: none; }
  @media (max-width: 900px) {
    .exp-shell { flex-direction: column; }
    .exp-videos-aside { width: 100%; max-height: 220px; border-left: none; border-top: 1px solid rgba(255,255,255,0.08); padding: 10px 0 0; }
  }
  .exp-nav {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 14px;
    background: rgba(255,255,255,0.025);
    border-bottom: 1px solid rgba(255,255,255,0.07);
  }
  .exp-nav-btns { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
  .exp-nav-btn {
    width: 28px;
    height: 28px;
    border-radius: 6px;
    border: 1px solid rgba(255,255,255,0.09);
    background: rgba(255,255,255,0.05);
    color: #e2e8f0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .exp-nav-btn:hover:not(:disabled) { background: rgba(255,255,255,0.14); color: #fff; }
  .exp-nav-btn:disabled { opacity: 0.35; cursor: default; }
  .exp-crumbs {
    display: flex;
    align-items: center;
    flex-wrap: nowrap;
    gap: 4px;
    overflow-x: auto;
    min-width: 0;
    flex: 1;
    padding: 3px 8px;
    border-radius: 6px;
    background: rgba(0,0,0,0.32);
    border: 1px solid rgba(255,255,255,0.07);
  }
  .exp-crumb {
    border: none;
    background: transparent;
    color: #94a3b8;
    font-size: 12px;
    font-weight: 500;
    padding: 2px 6px;
    border-radius: 4px;
    cursor: pointer;
    white-space: nowrap;
    font-family: inherit;
  }
  .exp-crumb:hover { background: rgba(255,255,255,0.09); color: #fff; }
  .exp-crumb.active { color: #f8fafc; font-weight: 700; }
  .exp-crumb-sep { color: rgba(255,255,255,0.3); font-size: 12px; user-select: none; }
  .exp-colhead {
    display: grid;
    grid-template-columns: 32px minmax(0, 1fr) 92px 42px;
    align-items: center;
    gap: 8px;
    padding: 7px 18px;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: rgba(255,255,255,0.48);
    border-bottom: 1px solid rgba(255,255,255,0.07);
  }
  .exp-col-sz { text-align: right; }
  .exp-row {
    display: grid;
    grid-template-columns: 32px minmax(0, 1fr) 92px 42px;
    align-items: center;
    gap: 8px;
    padding: 7px 6px;
    border-radius: 7px;
    border-bottom: 1px solid rgba(255,255,255,0.04);
    font-size: 13px;
    transition: background 100ms ease;
  }
  .exp-row:hover { background: rgba(255,255,255,0.06); }
  .exp-dir-row { cursor: pointer; }
  .exp-chk-wrap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .exp-chk {
    width: 15px;
    height: 15px;
    accent-color: #5865f2;
    cursor: pointer;
  }
  .exp-name-cell {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .exp-ico {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }
  .exp-ico.folder { color: #f59e0b; }
  .exp-ico.file { color: #94a3b8; }
  .exp-name {
    color: #f1f5f9;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .exp-subcount {
    font-size: 11px;
    color: rgba(255,255,255,0.42);
    flex-shrink: 0;
  }
  .exp-row .zip-sz { text-align: right; }
  .exp-act-cell {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .exp-dl-btn {
    width: 28px;
    height: 28px;
    border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.14);
    background: rgba(255,255,255,0.06);
    color: #e2e8f0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    transition: background 120ms ease, color 120ms ease, border-color 120ms ease, transform 100ms ease;
  }
  .exp-dl-btn:hover { background: #5865f2; border-color: #5865f2; color: #fff; transform: scale(1.06); }
  .exp-empty {
    padding: 36px 16px;
    text-align: center;
    color: rgba(255,255,255,0.45);
    font-size: 13px;
  }
  .code-pre {
    flex: 1;
    margin: 0;
    padding: 14px 18px;
    overflow: auto;
    font-family: ui-monospace, Consolas, monospace;
    font-size: 12.5px;
    line-height: 1.5;
    color: #e2e8f0;
    user-select: text;
    white-space: pre-wrap;
    word-break: break-word;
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
  .dl-circle-btn {
    width: 34px;
    height: 34px;
    padding: 0;
    border-radius: 999px;
    background: rgba(245, 158, 11, 0.22);
    border: 1.5px solid rgba(245, 158, 11, 0.78);
    color: #fbbf24;
    box-shadow: 0 2px 10px rgba(0,0,0,0.45);
    transition: background 140ms ease, color 140ms ease, border-color 140ms ease, transform 120ms ease;
  }
  .dl-circle-btn:hover {
    background: #f59e0b;
    border-color: #f59e0b;
    color: #111;
    transform: scale(1.08);
  }
  .poster-backdrop {
    position: absolute;
    inset: 0;
    z-index: 6;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    pointer-events: none;
    opacity: 0;
    transition: opacity 280ms ease;
    background: #090a0f;
  }
  .poster-backdrop.visible { opacity: 1; }
  .poster-backdrop.hidden { opacity: 0; pointer-events: none; }
  .poster-bg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    filter: blur(28px) brightness(0.32);
    transform: scale(1.14);
  }
  .poster-card {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 16px;
  }
  .poster-img {
    max-height: min(60vh, 410px);
    max-width: 72vw;
    border-radius: 12px;
    object-fit: cover;
    box-shadow: 0 22px 60px rgba(0,0,0,0.78);
    border: 1px solid rgba(255,255,255,0.14);
  }
  .poster-meta {
    font-size: 14px;
    font-weight: 600;
    color: rgba(255,255,255,0.92);
    text-shadow: 0 2px 8px rgba(0,0,0,0.85);
    max-width: 76vw;
    text-align: center;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .lock-ctrl-btn.unlocked { color: #22c55e; }
  .viewer-lock-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 26px;
    padding: 0 10px;
    border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.16);
    background: rgba(255,255,255,0.08);
    color: #e4e4e7;
    font-size: 11px;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    white-space: nowrap;
    transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
  }
  .viewer-lock-badge:hover { background: rgba(255,255,255,0.16); }
  .viewer-lock-badge.unlocked {
    background: rgba(34,197,94,0.18);
    border-color: rgba(34,197,94,0.55);
    color: #86efac;
  }
  .viewers-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 4px 6px 6px;
    max-height: 200px;
    overflow-y: auto;
  }
  .viewer-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 5px 6px;
    border-radius: 6px;
    background: rgba(255,255,255,0.04);
  }
  .viewer-name {
    font-size: 12px;
    color: #f4f4f5;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .viewer-perm-btn {
    padding: 3px 8px;
    border-radius: 999px;
    border: 1px solid rgba(255,255,255,0.16);
    background: rgba(255,255,255,0.08);
    color: #e4e4e7;
    font-size: 11px;
    font-weight: 600;
    font-family: inherit;
    cursor: pointer;
    flex-shrink: 0;
  }
  .viewer-perm-btn:hover { background: rgba(255,255,255,0.18); }
  .viewer-perm-btn.granted {
    background: rgba(34,197,94,0.2);
    border-color: rgba(34,197,94,0.6);
    color: #86efac;
  }
  .viewer-perm-tag {
    padding: 2px 7px;
    border-radius: 999px;
    background: rgba(34,197,94,0.18);
    color: #86efac;
    font-size: 10px;
    font-weight: 600;
    flex-shrink: 0;
  }
  .viewer-perm-tag.host {
    background: rgba(245,158,11,0.2);
    color: #fcd34d;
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
  .mobile-more-btn { display: none; }
  @media (pointer: coarse) {
    .stage.idle { cursor: default; }
    .stage.idle video, .stage video {
      opacity: 1 !important;
      filter: none !important;
      visibility: visible !important;
    }
  }
  @media (max-width: 720px) {
    .osc-center { position: static; transform: none; gap: 10px; }
    .osc-group { gap: 8px; }
    .vol-slider { display: none; }
    .time-text { font-size: 11px; }
    .osc-secondary { display: none !important; }
    .mobile-more-btn { display: inline-flex; }
  }
</style>
</head>
<body>
  <div class="stage" id="stage" data-kind="${safeKind}">
    <div id="watchApp" data-token="${safeToken}" data-filename="${safeTitle}" data-filesize="${safeSize}" data-kind="${safeKind}" style="display:none"></div>
    <input id="subFileInput" type="file" accept=".srt,.vtt,.ass,.ssa" style="display:none">
    <div class="osd" id="statusPill"></div>
    <a class="back-explorer" id="backExplorerBtn" href="#" title="Volver al explorador">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5"/><path d="m12 19-7-7 7-7"/></svg>
      <span>Explorador</span>
    </a>
    <div class="viewer-panel" id="viewerPanel"></div>
    <div class="resume-pill" id="resumePill">
      <button class="resume-btn" id="resumeBtn" type="button">Reanudar</button>
      <button class="resume-dismiss" id="resumeDismiss" type="button" title="Descartar">×</button>
    </div>
    <div class="sync-bar" id="syncBar">
      <button class="sync-play" id="syncPlayBtn" type="button" title="Reproducir / Pausar (Espacio)">
        <svg id="syncIconPlay" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" style="display:none"><path d="M8 5v14l11-7-11-7Z"/></svg>
        <svg id="syncIconPause" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6V5Zm8 0h4v14h-4V5Z"/></svg>
      </button>
      <button class="sync-step" id="syncMinus" type="button" title="Retrasar subtítulos (mantener para acelerar)">−</button>
      <button class="sync-val" id="syncVal" type="button" title="Restablecer a 0.0s">0.0s</button>
      <button class="sync-step" id="syncPlus" type="button" title="Adelantar subtítulos (mantener para acelerar)">+</button>
      <button class="sync-done" id="syncDone" type="button" title="Cerrar modo sincronía (Esc)" aria-label="Cerrar"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
    </div>
    <video id="player" playsinline preload="metadata"></video>
    <div class="poster-backdrop" id="posterBackdrop">
      <img class="poster-bg" id="posterBg" alt="" />
      <div class="poster-card">
        <img class="poster-img" id="posterImg" alt="" />
        <div class="poster-meta" id="posterMeta"></div>
      </div>
    </div>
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
          <button class="icon-btn osc-secondary" id="chapterBtn" type="button" title="Capítulos y velocidad">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M3 6h18v2H3V6Zm0 5h18v2H3v-2Zm0 5h12v2H3v-2Z"/></svg>
          </button>
          <button class="icon-btn" id="audioBtn" type="button" title="Pista de audio">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3a9 9 0 0 0-9 9v7c0 1.1.9 2 2 2h4v-8H5v-1a7 7 0 0 1 14 0v1h-4v8h4a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9Z"/></svg>
          </button>
          <button class="icon-btn" id="subBtn" type="button" title="Subtítulos y sincronía (C / Z / X)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2Zm0 14H4V6h16v12ZM6 10h2v2H6v-2Zm0 4h8v2H6v-2Zm10 0h2v2h-2v-2Zm-6-4h8v2h-8v-2Z"/></svg>
          </button>
          <button class="icon-btn osc-secondary" id="qualityBtn" type="button" title="Calidad de streaming">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/></svg>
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
          <button class="icon-btn lock-ctrl-btn" id="lockCtrlBtn" type="button" style="display:none" title="Control de sala"></button>
          <button class="icon-btn osc-secondary" id="statsBtn" type="button" title="Estadísticas de red">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/><path d="M12 3a14 14 0 0 0 0 18M12 3a14 14 0 0 1 0 18"/></svg>
          </button>
          <button class="icon-btn osc-secondary" id="aspectBtn" type="button" title="Modo de pantalla (Original / Recortar / Estirar / Zoom)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M8 10h2v4H8M16 14h-2v-4h2"/></svg>
          </button>
          <button class="icon-btn osc-secondary" id="nativeBtn" type="button" title="Abrir en reproductor nativo (VLC / mpv)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
          </button>
          <a class="icon-btn dl-circle-btn osc-secondary" id="dlCircleBtn" href="${escapeHtml(rawDownloadUrl)}" download="${safeTitle}" title="Descargar archivo original">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v13"/><path d="m6 11 6 6 6-6"/><path d="M5 20h14"/></svg>
          </a>
          <button class="icon-btn osc-secondary" id="pipBtn" type="button" title="Picture-in-Picture">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M19 7h-8v6h8V7Zm2-4H3a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h18a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2Zm0 16H3V5h18v14Z"/></svg>
          </button>
          <button class="icon-btn mobile-more-btn" id="mobileMoreBtn" type="button" title="Más opciones" aria-label="Más opciones">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
          </button>
          <button class="icon-btn" id="fsBtn" type="button" title="Pantalla completa (F)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M7 14H5v5h5v-2H7v-3Zm-2-4h2V7h3V5H5v5Zm12 7h-3v2h5v-5h-2v3ZM14 5v2h3v3h2V5h-5Z"/></svg>
          </button>
        </div>
      </div>
      <div class="info-line" id="infoText"></div>
    </div>
  </div>
  <script src="/watch.js?v=${WATCH_JS_VERSION}" defer></script>
</body>
</html>`;
}
