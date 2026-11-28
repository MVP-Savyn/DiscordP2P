(() => {
  /* =====================================================================
     1. FONDO ANIMADO INTERACTIVO (RED P2P EN CANVAS) + SELECTOR DE AMBIENTE
     ===================================================================== */
  const canvas = document.getElementById("bgCanvas");
  const canvasWrap = document.getElementById("bgCanvasWrap");
  const btnAnimar = document.getElementById("btnAnimar");
  const circlesTray = document.getElementById("circlesTray");
  const circleBtns = Array.from(document.querySelectorAll(".circle-btn"));

  const THEME_COLORS = {
    cyber: { dot: "rgba(0, 212, 255, 0.7)", line: "rgba(0, 212, 255, 0.14)" },
    cinema: { dot: "rgba(245, 158, 11, 0.72)", line: "rgba(245, 158, 11, 0.14)" },
    discord: { dot: "rgba(124, 140, 255, 0.72)", line: "rgba(124, 140, 255, 0.15)" }
  };

  let activeTheme = "cyber";
  let animEnabled = true;
  let nodes = [];
  let rafId = null;

  const initNodes = () => {
    if (!canvas) return;
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const count = Math.min(54, Math.max(22, Math.floor((canvas.width * canvas.height) / 32000)));
    nodes = Array.from({ length: count }, () => ({
      x: Math.random() * canvas.width,
      y: Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 0.42,
      vy: (Math.random() - 0.5) * 0.42,
      r: 1.5 + Math.random() * 1.8
    }));
  };

  const renderBg = () => {
    if (!animEnabled || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const palette = THEME_COLORS[activeTheme] || THEME_COLORS.cyber;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      a.x += a.vx;
      a.y += a.vy;
      if (a.x < 0 || a.x > canvas.width) a.vx *= -1;
      if (a.y < 0 || a.y > canvas.height) a.vy *= -1;

      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const dist = Math.hypot(dx, dy);
        if (dist < 155) {
          ctx.strokeStyle = palette.line;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      ctx.fillStyle = palette.dot;
      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      ctx.fill();
    }
    rafId = requestAnimationFrame(renderBg);
  };

  initNodes();
  renderBg();
  window.addEventListener("resize", initNodes);

  btnAnimar?.addEventListener("click", () => {
    animEnabled = !animEnabled;
    btnAnimar.classList.toggle("active", animEnabled);
    canvasWrap?.classList.toggle("active", animEnabled);
    circlesTray?.classList.toggle("open", animEnabled);
    if (animEnabled) renderBg();
    else if (rafId) cancelAnimationFrame(rafId);
  });

  circleBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      activeTheme = btn.dataset.theme || "cyber";
      document.body.dataset.theme = activeTheme;
      circleBtns.forEach(b => b.classList.toggle("active", b === btn));
    });
  });

  /* =====================================================================
     2. ÍNDICE LATERAL FLOTANTE (SCROLL SPY)
     ===================================================================== */
  const sideDots = Array.from(document.querySelectorAll(".side-index-dot"));
  const sections = sideDots
    .map(dot => document.querySelector(dot.getAttribute("href") || ""))
    .filter(Boolean);

  if ("IntersectionObserver" in window && sections.length) {
    const io = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        const id = "#" + entry.target.id;
        sideDots.forEach(d => d.classList.toggle("active", d.getAttribute("href") === id));
      });
    }, { rootMargin: "-35% 0px -50% 0px" });
    sections.forEach(sec => io.observe(sec));
  }

  /* =====================================================================
     3. SIMULADOR INTERACTIVO DEL REPRODUCTOR MPV MODERN OSC
     ===================================================================== */
  const mockStage = document.getElementById("mockStage");
  const mockCinemaFrame = document.getElementById("mockCinemaFrame");
  const mockAspectBadge = document.getElementById("mockAspectBadge");
  const mockOsd = document.getElementById("mockOsd");
  const mockSubOverlay = document.getElementById("mockSubOverlay");
  const mockPopover = document.getElementById("mockPopover");
  const mockSyncVal = document.getElementById("mockSyncVal");
  const mockSyncMinus = document.getElementById("mockSyncMinus");
  const mockSyncPlus = document.getElementById("mockSyncPlus");
  const mockSyncDone = document.getElementById("mockSyncDone");
  const mockTime = document.getElementById("mockTime");
  const mockSeekFill = document.getElementById("mockSeekFill");
  const mockSeekThumb = document.getElementById("mockSeekThumb");
  const mockSeekBar = document.getElementById("mockSeekBar");
  const mockPlayBtn = document.getElementById("mockPlayBtn");
  const mockPlaySvg = document.getElementById("mockPlaySvg");
  const mockBackBtn = document.getElementById("mockBackBtn");
  const mockFwdBtn = document.getElementById("mockFwdBtn");
  const mockAudioBtn = document.getElementById("mockAudioBtn");
  const mockSubBtn = document.getElementById("mockSubBtn");
  const mockPartyBtn = document.getElementById("mockPartyBtn");
  const mockViewerNum = document.getElementById("mockViewerNum");
  const mockStatsBtn = document.getElementById("mockStatsBtn");
  const mockAspectBtn = document.getElementById("mockAspectBtn");
  const mockNativeBtn = document.getElementById("mockNativeBtn");
  const mockSkipFloat = document.getElementById("mockSkipFloat");
  const mockDownloadBtn = document.getElementById("mockDownloadBtn");

  const TOTAL_SEC = 7603;
  let curSec = 862;
  let playing = true;
  let activePop = null;
  let audioLang = "Español";
  let subLang = "Español";
  let subSize = 100;
  let subPos = 0;
  let subOffset = 0;
  let partyOn = true;
  let aspectIdx = 0;
  let osdTimer = null;

  const ASPECTS = [
    { name: "Original", cls: "", badge: "Original (16:9)" },
    { name: "Recortar (Llenar)", cls: "mode-cover", badge: "Recortar (Llenar)" },
    { name: "Estirar", cls: "mode-stretch", badge: "Estirar" },
    { name: "Zoom 125%", cls: "mode-zoom", badge: "Zoom 125%" },
    { name: "Cine 21:9", cls: "mode-cine", badge: "Cine 21:9" }
  ];

  const SUB_LINES = {
    "Español": "\"Cada persona sincroniza solo el minuto.<br />Tu audio y tus subtítulos son solo tuyos.\"",
    "Inglés": "\"Watch Together only syncs playback time.<br />Your audio &amp; subtitles stay yours.\"",
    "Francés": "\"Seul le minutage est synchronisé.<br />Chacun garde sa propre piste audio.\""
  };

  const fmtTime = sec => {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    return [h, m, r].map(v => String(v).padStart(2, "0")).join(":");
  };

  const fmtOffset = v => (v > 0.01 ? "+" : "") + v.toFixed(1) + "s";

  const showMockOsd = text => {
    if (!mockOsd) return;
    if (osdTimer) clearTimeout(osdTimer);
    mockOsd.textContent = text;
    mockOsd.classList.add("visible");
    osdTimer = setTimeout(() => mockOsd.classList.remove("visible"), 1500);
  };

  const renderSubState = () => {
    if (!mockSubOverlay) return;
    mockSubOverlay.style.setProperty("--mock-sub-scale", String(subSize / 100));
    mockSubOverlay.style.setProperty("--mock-sub-pos", subPos + "px");
    if (subLang === "Desactivados") {
      mockSubOverlay.style.display = "none";
    } else {
      mockSubOverlay.style.display = "block";
      mockSubOverlay.innerHTML = SUB_LINES[subLang] || SUB_LINES["Español"];
    }
    if (mockSyncVal) mockSyncVal.textContent = fmtOffset(subOffset);
  };

  const updateMockTime = () => {
    const pct = (curSec / TOTAL_SEC) * 100;
    if (mockSeekFill) mockSeekFill.style.width = pct.toFixed(2) + "%";
    if (mockSeekThumb) mockSeekThumb.style.left = pct.toFixed(2) + "%";
    if (mockTime) mockTime.textContent = fmtTime(curSec) + " / " + fmtTime(TOTAL_SEC);
  };

  setInterval(() => {
    if (playing) {
      curSec = (curSec + 1) % TOTAL_SEC;
      updateMockTime();
    }
  }, 1000);
  updateMockTime();
  renderSubState();

  const closeMockPop = () => {
    activePop = null;
    if (mockPopover) {
      mockPopover.classList.remove("open", "right");
      mockPopover.innerHTML = "";
    }
  };

  const openMockPop = (name, alignRight, htmlBuilder) => {
    if (!mockPopover) return;
    if (activePop === name) {
      closeMockPop();
      return;
    }
    activePop = name;
    mockPopover.classList.toggle("right", alignRight);
    mockPopover.innerHTML = "";
    htmlBuilder(mockPopover);
    mockPopover.classList.add("open");
  };

  mockPlayBtn?.addEventListener("click", () => {
    playing = !playing;
    if (mockPlaySvg) {
      mockPlaySvg.innerHTML = playing
        ? '<path d="M6 5h4v14H6V5Zm8 0h4v14h-4V5Z"/>'
        : '<path d="M8 5v14l11-7-11-7Z"/>';
    }
    showMockOsd(playing ? "Reproduciendo" : "Pausado");
  });

  mockBackBtn?.addEventListener("click", () => {
    curSec = Math.max(0, curSec - 5);
    updateMockTime();
    showMockOsd("-5s");
  });
  mockFwdBtn?.addEventListener("click", () => {
    curSec = Math.min(TOTAL_SEC - 1, curSec + 5);
    updateMockTime();
    showMockOsd("+5s");
  });

  mockSeekBar?.addEventListener("click", e => {
    const rect = mockSeekBar.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    curSec = Math.floor(ratio * TOTAL_SEC);
    updateMockTime();
    showMockOsd(partyOn ? "Sincronizado (" + fmtTime(curSec) + ")" : fmtTime(curSec));
  });

  mockSkipFloat?.addEventListener("click", () => {
    curSec = Math.min(TOTAL_SEC - 1, curSec + 85);
    updateMockTime();
    showMockOsd("Intro saltada (+1:25)");
  });

  mockDownloadBtn?.addEventListener("click", () => {
    showMockOsd("Descarga directa sin pérdida (HTTP Range)");
  });

  mockAudioBtn?.addEventListener("click", () => {
    openMockPop("audio", false, pop => {
      pop.innerHTML = '<div class="mp-head">Audio (solo tú)</div>';
      ["Español", "Inglés", "Francés"].forEach(lang => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "mp-item" + (lang === audioLang ? " active" : "");
        b.textContent = lang;
        b.onclick = () => {
          audioLang = lang;
          closeMockPop();
          showMockOsd("Audio: " + lang);
        };
        pop.appendChild(b);
      });
    });
  });

  mockSubBtn?.addEventListener("click", () => {
    openMockPop("sub", false, pop => {
      const grid = document.createElement("div");
      grid.className = "mp-sub-grid";

      const left = document.createElement("div");
      left.className = "mp-sub-list";
      left.innerHTML = '<div class="mp-head">Subtítulos</div>';
      ["Desactivados", "Español", "Inglés", "Francés"].forEach(lang => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "mp-item" + (lang === subLang ? " active" : "");
        b.textContent = lang;
        b.onclick = () => {
          subLang = lang;
          renderSubState();
          closeMockPop();
        };
        left.appendChild(b);
      });

      const right = document.createElement("div");
      right.className = "mp-sub-ctrl";

      const syncBtn = document.createElement("button");
      syncBtn.type = "button";
      syncBtn.className = "mp-sync-btn";
      syncBtn.textContent = Math.abs(subOffset) >= 0.05 ? ("Sync (" + fmtOffset(subOffset) + ")") : "Sync";
      syncBtn.onclick = () => {
        closeMockPop();
        mockStage?.classList.add("sync-mode");
      };
      right.appendChild(syncBtn);

      const addStep = (label, getVal, dec, inc) => {
        const box = document.createElement("div");
        const l = document.createElement("div");
        l.className = "mp-step-lbl";
        l.textContent = label;
        const r = document.createElement("div");
        r.className = "mp-step-row";
        const v = document.createElement("span");
        v.className = "mp-step-v";
        v.textContent = getVal();
        const bDec = document.createElement("button");
        bDec.type = "button";
        bDec.className = "mp-step-b";
        bDec.textContent = "−";
        bDec.onclick = () => { dec(); v.textContent = getVal(); renderSubState(); };
        const bInc = document.createElement("button");
        bInc.type = "button";
        bInc.className = "mp-step-b";
        bInc.textContent = "+";
        bInc.onclick = () => { inc(); v.textContent = getVal(); renderSubState(); };
        r.append(bDec, v, bInc);
        box.append(l, r);
        right.appendChild(box);
      };

      addStep("Tamaño", () => subSize + "%", () => { subSize = Math.max(70, subSize - 10); }, () => { subSize = Math.min(180, subSize + 10); });
      addStep("Posición", () => (subPos >= 0 ? "+" : "") + subPos, () => { subPos = Math.max(-30, subPos - 14); }, () => { subPos = Math.min(140, subPos + 14); });

      grid.append(left, right);
      pop.appendChild(grid);
    });
  });

  // Mantener pulsado + / - acelera el salto igual que en el reproductor real
  const bindMockHold = (btn, dir) => {
    if (!btn) return;
    let timer = null;
    let started = 0;
    let holding = false;
    const stop = () => {
      holding = false;
      if (timer) { clearTimeout(timer); timer = null; }
    };
    const tick = () => {
      if (!holding) return;
      const el = Date.now() - started;
      const step = el > 3200 ? 1.0 : el > 1800 ? 0.5 : el > 900 ? 0.2 : 0.1;
      subOffset = Math.round((subOffset + dir * step) * 10) / 10;
      renderSubState();
      timer = setTimeout(tick, el > 1800 ? 70 : 95);
    };
    btn.addEventListener("pointerdown", e => {
      e.preventDefault();
      stop();
      holding = true;
      started = Date.now();
      subOffset = Math.round((subOffset + dir * 0.1) * 10) / 10;
      renderSubState();
      timer = setTimeout(tick, 280);
    });
    btn.addEventListener("pointerup", stop);
    btn.addEventListener("pointerleave", stop);
    btn.addEventListener("pointercancel", stop);
  };
  bindMockHold(mockSyncMinus, -1);
  bindMockHold(mockSyncPlus, 1);
  mockSyncVal?.addEventListener("click", () => { subOffset = 0; renderSubState(); });
  mockSyncDone?.addEventListener("click", () => mockStage?.classList.remove("sync-mode"));

  mockPartyBtn?.addEventListener("click", () => {
    partyOn = !partyOn;
    mockPartyBtn.classList.toggle("active", partyOn);
    if (mockViewerNum) mockViewerNum.textContent = partyOn ? "3" : "1";
    showMockOsd(partyOn ? "Watch Together! activo (3 personas)" : "Modo libre individual");
  });

  mockAspectBtn?.addEventListener("click", () => {
    aspectIdx = (aspectIdx + 1) % ASPECTS.length;
    const mode = ASPECTS[aspectIdx];
    if (mockCinemaFrame) {
      mockCinemaFrame.className = "mock-cinema-frame" + (mode.cls ? " " + mode.cls : "");
    }
    if (mockAspectBadge) mockAspectBadge.textContent = mode.badge;
    mockAspectBtn.classList.toggle("accent", aspectIdx !== 0);
    showMockOsd("Pantalla: " + mode.name);
  });

  mockStatsBtn?.addEventListener("click", () => {
    openMockPop("stats", true, pop => {
      pop.innerHTML = `
        <div class="mp-head" style="color:#fff;font-size:13px;text-transform:none">Estadísticas</div>
        <div class="mp-stats-grid">
          <div><div class="mp-stat-k">Espectadores</div><div class="mp-stat-v">${partyOn ? 3 : 1}</div></div>
          <div><div class="mp-stat-k">Velocidad</div><div class="mp-stat-v">14.8 MB/s</div></div>
          <div><div class="mp-stat-k">Completado</div><div class="mp-stat-v">${((curSec / TOTAL_SEC) * 100 + 4.2).toFixed(1)}%</div></div>
          <div><div class="mp-stat-k">Buffer</div><div class="mp-stat-v">+38s</div></div>
          <div><div class="mp-stat-k">Latencia</div><div class="mp-stat-v">24 ms</div></div>
          <div><div class="mp-stat-k">Vídeo</div><div class="mp-stat-v">1080p • H264 HW</div></div>
        </div>
        <div class="mp-stats-hash"><span>opMKVZP2HE1t8wpFsC</span><span style="color:#f59e0b">Directo 1:1</span></div>
      `;
    });
  });

  mockNativeBtn?.addEventListener("click", () => {
    openMockPop("native", true, pop => {
      pop.innerHTML = '<div class="mp-head">Reproductor nativo</div>';
      [
        "Descargar .m3u (VLC / mpv / PotPlayer)",
        "Copiar enlace directo de stream"
      ].forEach(txt => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "mp-item";
        b.textContent = txt;
        b.onclick = () => {
          closeMockPop();
          showMockOsd("Listo para abrir en mpv / VLC");
        };
        pop.appendChild(b);
      });
    });
  });

  /* =====================================================================
     4. SIMULADOR RICH PRESENCE (TMDB + WATCH TOGETHER)
     ===================================================================== */
  const rpcBtns = Array.from(document.querySelectorAll(".selector-btn[data-rpc]"));
  const rpcPosterArt = document.getElementById("rpcPosterArt");
  const rpcPosterYear = document.getElementById("rpcPosterYear");
  const rpcPosterLabel = document.getElementById("rpcPosterLabel");
  const rpcTitle = document.getElementById("rpcTitle");
  const rpcState = document.getElementById("rpcState");
  const rpcTimeline = document.getElementById("rpcTimeline");
  const rpcBarFill = document.getElementById("rpcBarFill");
  const rpcElapsed = document.getElementById("rpcElapsed");
  const rpcDuration = document.getElementById("rpcDuration");

  const RPC_PRESETS = {
    movie: {
      title: "Acero puro (2011)",
      state: "Watch Together! • 3 viendo",
      year: "2011",
      art: "ACERO PURO",
      series: false,
      elapsed: "00:42:18",
      duration: "02:06:43",
      pct: "34%",
      showBar: true
    },
    series: {
      title: "Breaking Bad (2008)",
      state: "Temporada 2 - Episodio 5 • Watch Together! • 2 viendo",
      year: "2008",
      art: "BREAKING BAD",
      series: true,
      elapsed: "00:24:10",
      duration: "00:47:12",
      pct: "51%",
      showBar: true
    },
    paused: {
      title: "Acero puro (2011)",
      state: "Pausado • Watch Together! • 3 viendo",
      year: "2011",
      art: "ACERO PURO",
      series: false,
      elapsed: "00:42:18",
      duration: "02:06:43",
      pct: "34%",
      showBar: false
    }
  };

  rpcBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      const preset = RPC_PRESETS[btn.dataset.rpc || "movie"];
      if (!preset) return;
      rpcBtns.forEach(b => b.classList.toggle("active", b === btn));
      if (rpcTitle) rpcTitle.textContent = preset.title;
      if (rpcState) rpcState.textContent = preset.state;
      if (rpcPosterYear) rpcPosterYear.textContent = preset.year;
      if (rpcPosterLabel) rpcPosterLabel.textContent = preset.art;
      if (rpcPosterArt) rpcPosterArt.classList.toggle("series", preset.series);
      if (rpcElapsed) rpcElapsed.textContent = preset.elapsed;
      if (rpcDuration) rpcDuration.textContent = preset.duration;
      if (rpcBarFill) rpcBarFill.style.width = preset.pct;
      if (rpcTimeline) rpcTimeline.style.display = preset.showBar ? "block" : "none";
    });
  });

  /* =====================================================================
     5. BOTONES DE COPIAR CÓDIGO
     ===================================================================== */
  document.querySelectorAll(".copy-code-btn").forEach(btn => {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy")
        || (btn.id === "btnCopyLinuxCurl" ? (document.getElementById("linuxCurlCmd")?.textContent || "") : "");
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text.trim());
        const prev = btn.textContent;
        btn.textContent = "Copiado";
        setTimeout(() => { btn.textContent = prev; }, 1500);
      } catch {}
    });
  });

  /* =====================================================================
     6. MODAL DE INSTALACIÓN LINUX
     ===================================================================== */
  const linuxModal = document.getElementById("linuxModal");
  const btnLinuxCascade = document.getElementById("btnLinuxCascade");
  const linuxModalClose = document.getElementById("linuxModalClose");

  const openLinuxModal = () => {
    if (!linuxModal) return;
    linuxModal.classList.add("open");
    linuxModal.setAttribute("aria-hidden", "false");
  };
  const closeLinuxModal = () => {
    if (!linuxModal) return;
    linuxModal.classList.remove("open");
    linuxModal.setAttribute("aria-hidden", "true");
  };

  btnLinuxCascade?.addEventListener("click", openLinuxModal);
  linuxModalClose?.addEventListener("click", closeLinuxModal);
  linuxModal?.addEventListener("click", e => {
    if (e.target === linuxModal) closeLinuxModal();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && linuxModal?.classList.contains("open")) {
      closeLinuxModal();
    }
  });

  const linuxModalCopyBtn = document.getElementById("linuxModalCopyBtn");
  linuxModalCopyBtn?.addEventListener("click", async () => {
    const cmd = linuxModalCopyBtn.getAttribute("data-copy") || "";
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      linuxModalCopyBtn.classList.add("copied");
      setTimeout(() => linuxModalCopyBtn.classList.remove("copied"), 1500);
    } catch {}
  });
})();
