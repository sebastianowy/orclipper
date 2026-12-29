(function() {
  // --- Panel drukarki + ręczne temperatury ---
  const bar = document.getElementById("printerBar");
  const badge = document.getElementById("pStateBadge");
  const extBtn = document.getElementById("pExtTempBtn");
  const bedBtn = document.getElementById("pBedTempBtn");
  const chBtn = document.getElementById("pChamberTempBtn");
  const jobRow = document.getElementById("pJobRow");
  const jobName = document.getElementById("pJobName");
  const jobPct = document.getElementById("pJobPct");
  const jobBar = document.getElementById("pJobBar");
  const pauseBtn = document.getElementById("pPauseBtn");
  const progress3dBtn = document.getElementById("pProgress3dBtn");
  const excludeObjBtn = document.getElementById("pExcludeObjBtn");
  const jobTrack = document.getElementById("pJobTrack");
  let currentJobFile = "";
  let currentJobProgress = 0;
  let currentJobMeta = null;
  const resumeBtn = document.getElementById("pResumeBtn");
  const cancelBtn = document.getElementById("pCancelBtn");
  const estopBtn = document.getElementById("pEstopBtn");
  const camToggle = document.getElementById("pCamToggleBtn");
  let camTimer = null;
  let currentPrinterState = "offline";
  let currentHasBgTask = false;
  let currentPrinterBusy = false;
  let boxActionBusy = false;
  let jobTransition = null;
  let lastExtTarget = 0;
  let lastBedTarget = 0;
  let lastChamberTarget = 0;
  let chamberHeaterName = null;

  async function pollPrinter() {
    if (document.hidden || !bar) return;
    try {
      const r = await fetch("/api/printer/status");
      const d = await r.json();
      if (!d.enabled) {
        if (window.HAS_SPOOLMAN) {
          bar.style.display = "flex";
          bar.querySelector(".p-row-head")?.style.setProperty("display", "none");
          bar.querySelector(".p-row-temps")?.style.setProperty("display", "none");
          if (jobRow) jobRow.style.display = "none";
          ["pCamToggleBtn", "pFilesBtn", "pToolsBtn"].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = "none";
          });
          const toolsRow = bar.querySelector(".p-row-tools");
          if (toolsRow) {
            toolsRow.style.borderTop = "none";
            toolsRow.style.paddingTop = "0";
            toolsRow.style.gridTemplateColumns = "1fr";
          }
        } else {
          bar.style.display = "none";
        }
        return;
      }
      bar.style.display = "flex";
      const st = d.state || "standby";
      const wasActive = currentPrinterState === "printing" || currentPrinterState === "paused";
      const nowActive = st === "printing" || st === "paused";
      const _prevState = currentPrinterState;
      currentPrinterState = st;
      if (st === "printing" && _prevState !== "printing") {
        const stBox = document.getElementById("statusBox");
        if (stBox && stBox.classList.contains("info") && window.setStatus) {
          window.setStatus("ok", "status_print_started");
        }
      }
      const bgTask = d.bg_task && typeof d.bg_task === "object" ? d.bg_task : null;
      const hasBgTask = Boolean(bgTask && (bgTask.kind === "print" || bgTask.kind === "box"));
      const _isBusyPrint = st === "printing" || st === "paused" || hasBgTask;
      const _busyReason = _isBusyPrint
        ? (window.t ? window.t("printer_busy_disabled") : "Niedostępne podczas aktywnego wydruku / rozgrzewania")
        : "";
      const _busyControls = [
        document.getElementById("pPreheatBtn"),
        document.getElementById("toolHomeBtn"),
        document.getElementById("toolZDownBtn"),
        document.getElementById("toolZUpBtn"),
        document.getElementById("tempApplyBtn"),
        ...document.querySelectorAll(".p-row-temps button, #preheatModal .preheat-opt"),
      ];
      _busyControls.forEach((el) => {
        if (!el) return;
        el.disabled = _isBusyPrint;
        el.title = _isBusyPrint
          ? _busyReason
          : (el.dataset.i18nTitle && window.t ? window.t(el.dataset.i18nTitle) : "");
      });
      const wasBusy = currentPrinterBusy;
      currentHasBgTask = hasBgTask;
      currentPrinterBusy = _isBusyPrint;
      window.orclipperPrinterBusy = _isBusyPrint;
      window.orclipperPrinterBusyReason = _busyReason;
      if (wasBusy !== _isBusyPrint) {
        document.dispatchEvent(new CustomEvent("orclipper:printer-busy-changed", {
          detail: { busy: _isBusyPrint, state: st, hasBgTask, reason: _busyReason },
        }));
      }
      if (!boxActionBusy && (wasActive !== nowActive || wasBusy !== _isBusyPrint) && document.getElementById("inventoryModal")?.classList.contains("open")) {
        if (typeof loadInventory === "function") loadInventory();
      }
      if (wasActive !== nowActive && document.getElementById("filesModal")?.classList.contains("open")) {
        if (typeof loadPrinterFiles === "function") loadPrinterFiles();
      }
      let badgeState = st;
      let badgeCss = "state-" + st;
      if (hasBgTask && !nowActive && st !== "error" && st !== "shutdown") {
        if (bgTask.kind === "box") {
          badgeState = "box_busy";
        } else {
          const validPhases = new Set(["switching_filament", "remapping", "uploading", "starting"]);
          badgeState = validPhases.has(bgTask.phase) ? bgTask.phase : "preparing";
        }
        badgeCss = "state-preparing";
      }
      badge.dataset.state = badgeState;
      const stKey = "state_" + badgeState;
      const stTr = window.t ? window.t(stKey) : badgeState;
      let badgeText = (stTr && stTr !== stKey) ? stTr : badgeState;
      const pauseReason = d.pause_reason || null;
      const printerAlert = d.printer_alert && typeof d.printer_alert === "object" ? d.printer_alert : null;
      const tr = (k, fb) => (window.t ? (window.t(k) !== k ? window.t(k) : fb) : fb);

      if (st === "paused") {
        if (pauseReason === "filament") {
          badgeText += ` · ${tr("pause_reason_filament", "Oczekuje na filament")}`;
          badgeCss += " state-paused-alert";
        } else if (printerAlert?.code) {
          badgeText += ` · ${printerAlert.code}`;
          badgeCss += " state-paused-alert";
        }
      }
      badge.textContent = badgeText;
      badge.className = "state-badge " + badgeCss;

      // Baner i powiadomienie przy pauzie z brakiem filamentu / błędem QDE_*
      let alertBanner = document.getElementById("printerAlertBanner");
      if (!alertBanner && bar) {
        alertBanner = document.createElement("div");
        alertBanner.id = "printerAlertBanner";
        alertBanner.className = "printer-alert-banner";
        alertBanner.style.display = "none";
        bar.appendChild(alertBanner);
      }
      const alertKey = st === "paused" && (pauseReason || printerAlert)
        ? `${pauseReason || ""}:${printerAlert?.code || ""}:${printerAlert?.message || ""}`
        : "";
      if (alertBanner) {
        if (alertKey) {
          let title = pauseReason === "filament"
            ? tr("alert_filament_title", "Brak filamentu — oczekuje na wymianę")
            : tr("alert_printer_title", "Drukarka wstrzymana — wymaga uwagi");
          let detail = "";
          if (printerAlert?.code) {
            detail = `${printerAlert.code}: ${printerAlert.message || ""}`.trim();
          } else if (pauseReason === "filament") {
            detail = tr("alert_filament_desc", "Załaduj nowy filament do slotu i kliknij Wznów.");
          }
          alertBanner.innerHTML = `<span class="printer-alert-ico">⚠️</span><div class="printer-alert-body"><strong>${title}</strong>${detail ? `<span>${detail}</span>` : ""}</div>`;
          alertBanner.style.display = "flex";

          if (window._orclipperLastAlertKey !== alertKey) {
            window._orclipperLastAlertKey = alertKey;
            if ("Notification" in window && Notification.permission === "granted") {
              try {
                new Notification(`Orclipper · ${title}`, { body: detail || badgeText });
              } catch {}
            }
          }
        } else {
          alertBanner.style.display = "none";
          alertBanner.innerHTML = "";
          window._orclipperLastAlertKey = "";
        }
      }
      if (d.extruder && extBtn) {
        lastExtTarget = d.extruder.target || 0;
        extBtn.textContent = `🔥 ${d.extruder.temp}/${d.extruder.target}°`;
      }
      if (d.bed && bedBtn) {
        lastBedTarget = d.bed.target || 0;
        bedBtn.textContent = `🛏 ${d.bed.temp}/${d.bed.target}°`;
      }
      if (d.chamber && chBtn) {
        chBtn.style.display = "";
        chamberHeaterName = d.chamber.heater || null;
        lastChamberTarget = d.chamber.target || 0;
        chBtn.textContent = d.chamber.target !== null && d.chamber.target !== undefined
          ? `🌡 ${d.chamber.temp}/${d.chamber.target}°`
          : `🌡 ${d.chamber.temp}°`;
        chBtn.style.cursor = _isBusyPrint ? "not-allowed" : (chamberHeaterName ? "pointer" : "default");
      } else if (chBtn) {
        chBtn.style.display = "none";
      }
      const active = st === "printing" || st === "paused";
      jobRow.style.display = active ? "block" : "none";
      if (active) {
        jobName.textContent = d.filename || "—";
        jobPct.textContent = `${d.progress || 0}%`;
        jobBar.style.width = `${Math.min(100, Math.max(0, d.progress || 0))}%`;
        currentJobFile = d.filename || "";
        currentJobProgress = Number(d.progress || 0);
        if (progress3dBtn) progress3dBtn.style.display = currentJobFile ? "inline-flex" : "none";
        if (excludeObjBtn) {
          const eoTotal = Number(d.exclude_objects_count || 0);
          const eoExcl = Number(d.excluded_objects_count || 0);
          if (eoTotal > 1) {
            excludeObjBtn.style.display = "inline-flex";
            const baseLbl = window.t ? window.t("printer_exclude_objects") : "🧩 Obiekty";
            excludeObjBtn.textContent = eoExcl > 0 ? `${baseLbl} (${eoTotal - eoExcl}/${eoTotal})` : `${baseLbl} (${eoTotal})`;
          } else {
            excludeObjBtn.style.display = "none";
          }
        }
        const rawLayer = typeof d.current_layer === "number" ? d.current_layer : null;
        const rawFilePos = typeof d.file_position === "number" ? d.file_position : null;
        const rawFileSize = typeof d.file_size === "number" ? d.file_size : null;
        const isNotStartedYet = currentJobProgress <= 0 && !(rawLayer !== null && rawLayer > 0) && !(rawFilePos !== null && rawFilePos > 0);
        currentJobMeta = {
          z: isNotStartedYet ? null : (typeof d.current_z === "number" ? d.current_z : null),
          layer: isNotStartedYet ? 0 : rawLayer,
          totalLayers: typeof d.total_layer === "number" ? d.total_layer : null,
          filePos: isNotStartedYet ? 0 : rawFilePos,
          fileSize: rawFileSize,
        };
        window.orclipperUpdatePrintProgress3D?.(currentJobProgress, currentJobFile, currentJobMeta);
      }
      const pendingAct = d.pending_action || null;
      if (pendingAct && (!jobTransition || jobTransition.type !== pendingAct)) {
        jobTransition = {
          type: pendingAct,
          target: pendingAct === "pause" ? "paused" : (pendingAct === "resume" ? "printing" : "cancelled"),
          until: Date.now() + 180000,
          settleMs: pendingAct === "pause" ? 4000 : 2000,
          settledAt: 0,
        };
      }
      if (jobTransition) {
        const now = Date.now();
        if (!active || now >= jobTransition.until) {
          jobTransition = null;
        } else if (pendingAct === jobTransition.type) {
          jobTransition.until = Math.max(jobTransition.until, now + 15000);
        } else if (st === jobTransition.target || (jobTransition.type === "cancel" && !active)) {
          if (!jobTransition.settledAt) jobTransition.settledAt = now + jobTransition.settleMs;
          if (now >= jobTransition.settledAt) jobTransition = null;
        }
      }
      [pauseBtn, resumeBtn, cancelBtn].forEach((b) => {
        if (b && b.dataset.origHtml && (!jobTransition || (
          (jobTransition.type === "pause" && b !== pauseBtn) ||
          (jobTransition.type === "resume" && b !== resumeBtn) ||
          (jobTransition.type === "cancel" && b !== cancelBtn)
        ))) {
          b.innerHTML = b.dataset.origHtml;
          delete b.dataset.origHtml;
        }
      });
      if (jobTransition) {
        const tr = (k, fb) => (window.t ? window.t(k) : fb);
        const t = jobTransition.type;
        if (t === "cancel") {
          pauseBtn.style.display = st === "printing" ? "" : "none";
          resumeBtn.style.display = st === "paused" ? "" : "none";
          cancelBtn.style.display = active ? "" : "none";
          if (pauseBtn) pauseBtn.disabled = true;
          if (resumeBtn) resumeBtn.disabled = true;
          if (cancelBtn) {
            cancelBtn.disabled = true;
            if (!cancelBtn.dataset.origHtml) cancelBtn.dataset.origHtml = cancelBtn.innerHTML;
            cancelBtn.innerHTML = `<span class="inv-spin"></span> ${tr("printer_cancelling", "Anulowanie…")}`;
          }
        } else {
          const isPausing = t === "pause";
          pauseBtn.style.display = isPausing ? "" : "none";
          resumeBtn.style.display = isPausing ? "none" : "";
          cancelBtn.style.display = active ? "" : "none";
          pauseBtn.disabled = true;
          resumeBtn.disabled = true;
          if (cancelBtn) cancelBtn.disabled = false;
          const activeBtn = isPausing ? pauseBtn : resumeBtn;
          const lbl = isPausing ? tr("printer_pausing", "Pauzowanie…") : tr("printer_resuming", "Wznawianie…");
          if (!activeBtn.dataset.origHtml) activeBtn.dataset.origHtml = activeBtn.innerHTML;
          activeBtn.innerHTML = `<span class="inv-spin"></span> ${lbl}`;
        }
      } else {
        [pauseBtn, resumeBtn, cancelBtn].forEach((b) => {
          if (b && b.dataset.origHtml) {
            b.innerHTML = b.dataset.origHtml;
            delete b.dataset.origHtml;
          }
          if (b) b.disabled = false;
        });
        pauseBtn.style.display = st === "printing" ? "" : "none";
        resumeBtn.style.display = st === "paused" ? "" : "none";
        cancelBtn.style.display = active ? "" : "none";
      }
      const fwBtn = document.getElementById("pFwRestartBtn");
      if (fwBtn) fwBtn.style.display = (st === "shutdown" || st === "error") ? "" : "none";
      const zVal = document.getElementById("toolZVal");
      if (zVal && typeof d.z_offset === "number") zVal.textContent = `${d.z_offset >= 0 ? "+" : ""}${d.z_offset.toFixed(3)} mm`;
    } catch {}
  }

  // --- Modal temperatur ---
  const tempModal = document.getElementById("tempModal");
  const tempTitle = document.getElementById("tempModalTitle");
  const tempPresets = document.getElementById("tempPresets");
  const tempInput = document.getElementById("tempInput");
  const tempCancelBtn = document.getElementById("tempCancelBtn");
  const tempApplyBtn = document.getElementById("tempApplyBtn");
  let activeHeater = null;

  async function applyTemp(heater, val) {
    if (!heater || Number.isNaN(val) || val < 0) return;
    try {
      const fd = new FormData();
      fd.append("heater", heater);
      fd.append("target", String(val));
      const r = await fetch("/api/printer/temperature", { method: "POST", body: fd });
      if (!r.ok) throw new Error(r.statusText);
      tempModal?.classList.remove("open");
      pollPrinter();
    } catch (e) {
      window.setStatus?.("err", "status_control_error", { error: e.message });
    }
  }

  function openTempModal(heater, currentTarget, label, maxVal, presets) {
    activeHeater = heater;
    tempTitle.textContent = label;
    tempInput.max = String(maxVal);
    tempInput.value = String(Math.round(currentTarget || 0));
    tempPresets.innerHTML = "";
    for (const pv of presets) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn-secondary";
      b.style.cssText = "width:auto;margin:0;padding:6px 10px;font-size:12px;";
      b.textContent = pv === 0 ? (window.t ? window.t("temp_off") : "Wył. (0°)") : `${pv}°C`;
      b.addEventListener("click", () => applyTemp(heater, pv));
      tempPresets.appendChild(b);
    }
    tempModal.classList.add("open");
    tempInput.focus();
    tempInput.select();
  }

  tempCancelBtn?.addEventListener("click", () => tempModal.classList.remove("open"));
  tempModal?.addEventListener("click", (e) => { if (e.target === tempModal) tempModal.classList.remove("open"); });
  tempApplyBtn?.addEventListener("click", () => applyTemp(activeHeater, parseFloat(tempInput.value)));
  tempInput?.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); applyTemp(activeHeater, parseFloat(tempInput.value)); } });

  extBtn?.addEventListener("click", () => openTempModal("extruder", lastExtTarget, window.t ? window.t("heater_extruder") : "🔥 Dysza", 320, [0, 180, 200, 220, 240, 260]));
  bedBtn?.addEventListener("click", () => openTempModal("heater_bed", lastBedTarget, window.t ? window.t("heater_bed") : "🛏 Stół", 120, [0, 55, 60, 70, 80, 100]));
  chBtn?.addEventListener("click", () => {
    if (chamberHeaterName) openTempModal(chamberHeaterName, lastChamberTarget, window.t ? window.t("heater_chamber") : "🌡 Komora", 70, [0, 40, 50, 60]);
  });

  // --- Szybkie grzanie (Preheat) ---
  const preheatBtn = document.getElementById("pPreheatBtn");
  const preheatModal = document.getElementById("preheatModal");
  const preheatCancelBtn = document.getElementById("preheatCancelBtn");
  preheatBtn?.addEventListener("click", () => preheatModal?.classList.add("open"));
  preheatCancelBtn?.addEventListener("click", () => preheatModal?.classList.remove("open"));
  preheatModal?.addEventListener("click", (e) => { if (e.target === preheatModal) preheatModal.classList.remove("open"); });
  document.querySelectorAll(".preheat-opt").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const fd = new FormData();
      fd.append("preset", btn.dataset.preset);
      try {
        const r = await fetch("/api/printer/preheat", { method: "POST", body: fd });
        if (!r.ok) throw new Error(r.statusText);
        preheatModal?.classList.remove("open");
        pollPrinter();
      } catch (e) {
        window.setStatus?.("err", "status_control_error", { error: e.message });
      }
    });
  });

  // --- Potwierdzanie akcji destrukcyjnych ---
  function uiConfirm(msg, danger = false) {
    const m = document.getElementById("actionConfirmModal");
    const msgEl = document.getElementById("actionConfirmMsg");
    const okBtn = document.getElementById("actionConfirmOk");
    const cancelBtn = document.getElementById("actionConfirmCancel");
    if (!m || !msgEl || !okBtn || !cancelBtn) return Promise.resolve(false);
    msgEl.textContent = msg;
    okBtn.style.background = danger ? "#ff453a" : "#30d158";
    okBtn.style.color = danger ? "#fff" : "#000";
    m.classList.add("open");
    return new Promise((resolve) => {
      const cleanup = (res) => {
        m.classList.remove("open");
        okBtn.removeEventListener("click", onOk);
        cancelBtn.removeEventListener("click", onCancel);
        m.removeEventListener("click", onBg);
        resolve(res);
      };
      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);
      const onBg = (e) => { if (e.target === m) cleanup(false); };
      okBtn.addEventListener("click", onOk);
      cancelBtn.addEventListener("click", onCancel);
      m.addEventListener("click", onBg);
    });
  }

  async function sendControl(action, confirmKey, rethrow = false) {
    if (confirmKey) {
      const msg = window.t ? window.t(confirmKey) : confirmKey;
      if (!(await uiConfirm(msg, true))) return false;
    }
    try {
      const r = await fetch(`/api/printer/control/${action}`, { method: "POST" });
      if (!r.ok) throw new Error(r.statusText);
      pollPrinter();
      return true;
    } catch (e) {
      window.setStatus?.("err", "status_control_error", { error: e.message });
      if (rethrow) throw e;
      return false;
    }
  }

  async function triggerJobTransition(type) {
    if (jobTransition && type !== "cancel") return;
    const tr = (k, fb) => (window.t ? window.t(k) : fb);
    if (type === "pause") {
      const ok = await uiConfirm(tr("printer_confirm_pause", "Wstrzymać bieżący wydruk?"), false);
      if (!ok) return;
    } else if (type === "cancel") {
      const ok = await uiConfirm(tr("printer_confirm_cancel", "Anulować bieżący wydruk?"), true);
      if (!ok) return;
    }
    jobTransition = {
      type,
      target: type === "pause" ? "paused" : (type === "resume" ? "printing" : "cancelled"),
      until: Date.now() + 180000,
      settleMs: type === "pause" ? 4000 : 2000,
      settledAt: 0,
    };
    const btn = type === "pause" ? pauseBtn : (type === "resume" ? resumeBtn : cancelBtn);
    if (btn) {
      if (!btn.dataset.origHtml) btn.dataset.origHtml = btn.innerHTML;
      btn.disabled = true;
      const lbl = type === "pause"
        ? tr("printer_pausing", "Pauzowanie…")
        : (type === "resume" ? tr("printer_resuming", "Wznawianie…") : tr("printer_cancelling", "Anulowanie…"));
      btn.innerHTML = `<span class="inv-spin"></span> ${lbl}`;
    }
    if (pauseBtn) pauseBtn.disabled = true;
    if (resumeBtn) resumeBtn.disabled = true;
    if (type === "cancel" && cancelBtn) cancelBtn.disabled = true;
    try {
      await sendControl(type, null, true);
    } catch {
      jobTransition = null;
      pollPrinter();
    }
  }
  pauseBtn?.addEventListener("click", () => triggerJobTransition("pause"));
  resumeBtn?.addEventListener("click", () => triggerJobTransition("resume"));
  cancelBtn?.addEventListener("click", () => triggerJobTransition("cancel"));
  estopBtn?.addEventListener("click", () => sendControl("estop", "printer_confirm_estop"));

  // --- Kamera na żywo w modalu ---
  const liveCamModal = document.getElementById("liveCamModal");
  const liveCamImg = document.getElementById("liveCamImg");
  const liveCamMsg = document.getElementById("liveCamMsg");
  const liveCamRefreshBtn = document.getElementById("liveCamRefreshBtn");
  const liveCamCloseBtn = document.getElementById("liveCamCloseBtn");
  let liveCamTimer = null;
  let liveCamUsingStream = true;

  function stopLiveCamTimers() {
    if (liveCamTimer) {
      clearInterval(liveCamTimer);
      liveCamTimer = null;
    }
  }

  function refreshLiveCamSnapshot(showLoading) {
    if (!liveCamImg || !liveCamMsg) return;
    if (showLoading) {
      liveCamImg.style.display = "none";
      liveCamMsg.style.display = "block";
      liveCamMsg.textContent = window.t ? window.t("cam_loading") : "Loading camera preview…";
    }
    const next = new Image();
    next.onload = () => {
      if (!liveCamModal?.classList.contains("open")) return;
      liveCamImg.src = next.src;
      liveCamMsg.style.display = "none";
      liveCamImg.style.display = "block";
    };
    next.onerror = () => {
      if (liveCamImg.style.display === "none") {
        liveCamMsg.style.display = "block";
        liveCamMsg.textContent = window.t ? window.t("cam_no_image") : "Camera preview unavailable.";
      }
    };
    next.src = "/camera-snapshot?t=" + Date.now();
  }

  function startLiveCamStream() {
    if (!liveCamImg || !liveCamMsg) return;
    stopLiveCamTimers();
    liveCamUsingStream = true;
    liveCamImg.style.display = "none";
    liveCamMsg.style.display = "block";
    liveCamMsg.textContent = window.t ? window.t("cam_loading") : "Loading camera preview…";
    liveCamImg.onload = () => {
      if (!liveCamModal?.classList.contains("open")) return;
      liveCamMsg.style.display = "none";
      liveCamImg.style.display = "block";
    };
    liveCamImg.onerror = () => {
      if (!liveCamModal?.classList.contains("open")) return;
      if (liveCamUsingStream) {
        liveCamUsingStream = false;
        refreshLiveCamSnapshot(true);
        stopLiveCamTimers();
        liveCamTimer = setInterval(() => {
          if (!document.hidden && liveCamModal.classList.contains("open")) refreshLiveCamSnapshot(false);
        }, 2000);
      }
    };
    liveCamImg.src = "/camera-stream?t=" + Date.now();
  }

  function closeLiveCam() {
    stopLiveCamTimers();
    if (liveCamImg) {
      liveCamImg.onload = null;
      liveCamImg.onerror = null;
      liveCamImg.src = "";
    }
    liveCamModal?.classList.remove("open");
  }

  camToggle?.addEventListener("click", () => {
    if (!liveCamModal) return;
    liveCamModal.classList.add("open");
    startLiveCamStream();
  });

  const openCurrentPrint3D = () => {
    if (!currentJobFile) return;
    window.orclipperOpenPrintProgress3D?.(currentJobFile, currentJobProgress, currentJobMeta);
  };
  progress3dBtn?.addEventListener("click", openCurrentPrint3D);
  jobTrack?.addEventListener("click", openCurrentPrint3D);

  // --- Wizualna mapa Exclude Object (z zoomem, etykietami bbox i odświeżaniem live) ---
  const excludeObjModal = document.getElementById("excludeObjModal");
  const eoCloseBtn = document.getElementById("eoCloseBtn");
  const eoRefreshBtn = document.getElementById("eoRefreshBtn");
  const eoZoomResetBtn = document.getElementById("eoZoomResetBtn");
  const eoSummary = document.getElementById("eoSummary");
  const eoSvgViewport = document.getElementById("eoSvgViewport");
  const eoBedSvg = document.getElementById("eoBedSvg");
  const eoSelectionBox = document.getElementById("eoSelectionBox");
  const eoSelectedName = document.getElementById("eoSelectedName");
  const eoConfirmExcludeBtn = document.getElementById("eoConfirmExcludeBtn");
  const eoObjList = document.getElementById("eoObjList");

  let eoState = { objects: [], excluded: new Set(), current: null, bedMin: [0, 0], bedMax: [270, 270] };
  let eoSelected = "";
  let eoBusy = false;
  let eoPollTimer = null;
  let eoLastDragAt = 0;

  let eoScale = 1, eoTx = 0, eoTy = 0;

  const eoTr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);

  function clampEoZoom() {
    if (!eoSvgViewport || !eoBedSvg) return;
    const r = eoSvgViewport.getBoundingClientRect();
    if (eoScale <= 1.001) {
      eoScale = 1; eoTx = 0; eoTy = 0;
    } else {
      const minX = r.width * (1 - eoScale);
      const minY = r.height * (1 - eoScale);
      eoTx = Math.min(0, Math.max(minX, eoTx));
      eoTy = Math.min(0, Math.max(minY, eoTy));
    }
    eoBedSvg.style.transform = eoScale === 1 ? "" : `translate(${eoTx}px, ${eoTy}px) scale(${eoScale})`;
    eoSvgViewport.classList.toggle("is-zoomed", eoScale > 1);
    if (eoZoomResetBtn) {
      eoZoomResetBtn.style.display = eoScale > 1 ? "inline-flex" : "none";
      eoZoomResetBtn.textContent = `${eoScale.toFixed(1)}× ↺`;
    }
  }

  function zoomEoAt(factor, clientX, clientY) {
    if (!eoSvgViewport) return;
    const r = eoSvgViewport.getBoundingClientRect();
    const cx = clientX - r.left;
    const cy = clientY - r.top;
    const ix = (cx - eoTx) / eoScale;
    const iy = (cy - eoTy) / eoScale;
    eoScale = Math.min(6, Math.max(1, eoScale * factor));
    eoTx = cx - ix * eoScale;
    eoTy = cy - iy * eoScale;
    clampEoZoom();
  }

  function resetEoZoom() {
    eoScale = 1; eoTx = 0; eoTy = 0;
    clampEoZoom();
  }

  if (eoSvgViewport && eoBedSvg && !eoSvgViewport.dataset.zoomBound) {
    eoSvgViewport.dataset.zoomBound = "1";
    let dragging = false, dragX = 0, dragY = 0, downX = 0, downY = 0;
    let pinchDist = 0, pinchMidX = 0, pinchMidY = 0;
    let lastTap = 0;

    eoSvgViewport.addEventListener("wheel", (e) => {
      e.preventDefault();
      const factor = e.ctrlKey ? Math.exp(-e.deltaY * 0.012) : (e.deltaY < 0 ? 1.18 : 1 / 1.18);
      zoomEoAt(factor, e.clientX, e.clientY);
    }, { passive: false });

    eoSvgViewport.addEventListener("dblclick", (e) => {
      if (eoScale > 1) {
        e.preventDefault();
        resetEoZoom();
      }
    });

    eoSvgViewport.addEventListener("mousedown", (e) => {
      if (eoScale <= 1 || e.button !== 0) return;
      dragging = true;
      downX = dragX = e.clientX;
      downY = dragY = e.clientY;
    });

    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - dragX;
      const dy = e.clientY - dragY;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 4) {
        eoLastDragAt = Date.now();
        eoSvgViewport.classList.add("is-dragging");
      }
      eoTx += dx; eoTy += dy;
      dragX = e.clientX; dragY = e.clientY;
      clampEoZoom();
    });

    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      eoSvgViewport.classList.remove("is-dragging");
    });

    const tDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    eoSvgViewport.addEventListener("touchstart", (e) => {
      if (e.touches.length === 2) {
        dragging = false;
        pinchDist = tDist(e.touches[0], e.touches[1]);
        pinchMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        pinchMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      } else if (e.touches.length === 1) {
        const now = Date.now();
        if (eoScale > 1 && now - lastTap < 280) {
          resetEoZoom();
          eoLastDragAt = now;
          lastTap = 0;
          return;
        }
        lastTap = now;
        if (eoScale > 1) {
          dragging = true;
          downX = dragX = e.touches[0].clientX;
          downY = dragY = e.touches[0].clientY;
        }
      }
    }, { passive: true });

    eoSvgViewport.addEventListener("touchmove", (e) => {
      if (e.touches.length === 2 && pinchDist > 0) {
        e.preventDefault();
        eoLastDragAt = Date.now();
        const d = tDist(e.touches[0], e.touches[1]);
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        eoTx += midX - pinchMidX;
        eoTy += midY - pinchMidY;
        zoomEoAt(d / pinchDist, midX, midY);
        pinchDist = d; pinchMidX = midX; pinchMidY = midY;
      } else if (e.touches.length === 1 && dragging && eoScale > 1) {
        e.preventDefault();
        const txNow = e.touches[0].clientX;
        const tyNow = e.touches[0].clientY;
        if (Math.hypot(txNow - downX, tyNow - downY) > 5) {
          eoLastDragAt = Date.now();
        }
        eoTx += txNow - dragX;
        eoTy += tyNow - dragY;
        dragX = txNow; dragY = tyNow;
        clampEoZoom();
      }
    }, { passive: false });

    eoSvgViewport.addEventListener("touchend", (e) => {
      if (e.touches.length < 2) pinchDist = 0;
      if (e.touches.length === 0) dragging = false;
    });
  }

  eoZoomResetBtn?.addEventListener("click", resetEoZoom);

  function updateEoSelectionUI() {
    if (!eoSelectedName || !eoConfirmExcludeBtn) return;
    if (!eoSelected) {
      eoSelectedName.textContent = eoTr("eo_hint_select", "Dotknij obiekt na mapie lub liście poniżej, aby go wykluczyć.");
      eoConfirmExcludeBtn.style.display = "none";
      eoSelectionBox?.classList.remove("has-selection");
      return;
    }
    const isExcluded = eoState.excluded.has(eoSelected);
    eoSelectionBox?.classList.add("has-selection");
    if (isExcluded) {
      eoSelectedName.textContent = `${eoSelected} — ${eoTr("eo_already_excluded", "już wykluczony")}`;
      eoConfirmExcludeBtn.style.display = "none";
    } else {
      eoSelectedName.textContent = eoSelected;
      eoConfirmExcludeBtn.style.display = "inline-flex";
      eoConfirmExcludeBtn.disabled = eoBusy;
    }
  }

  function renderExcludeObjectsMap() {
    if (!eoBedSvg || !eoObjList) return;
    const minX = Number(eoState.bedMin[0] || 0);
    const minY = Number(eoState.bedMin[1] || 0);
    const maxX = Math.max(minX + 10, Number(eoState.bedMax[0] || window.BED_X || 270));
    const maxY = Math.max(minY + 10, Number(eoState.bedMax[1] || window.BED_Y || 270));
    const w = maxX - minX;
    const h = maxY - minY;
    eoBedSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);

    const parts = [];
    const step = 30;
    for (let gx = step; gx < w; gx += step) {
      parts.push(`<line x1="${gx}" y1="0" x2="${gx}" y2="${h}" stroke="#26262d" stroke-width="0.6" />`);
    }
    for (let gy = step; gy < h; gy += step) {
      parts.push(`<line x1="0" y1="${gy}" x2="${w}" y2="${gy}" stroke="#26262d" stroke-width="0.6" />`);
    }

    eoState.objects.forEach((obj, idx) => {
      const name = String(obj.name || `obj_${idx + 1}`);
      const escName = name.replace(/"/g, "&quot;");
      const isExcl = eoState.excluded.has(name);
      const isCur = eoState.current === name;
      const isSel = eoSelected === name;
      const poly = Array.isArray(obj.polygon) ? obj.polygon : [];
      const center = Array.isArray(obj.center) && obj.center.length >= 2 ? obj.center : null;

      let fill = "rgba(48, 209, 88, 0.28)";
      let stroke = "#30d158";
      if (isExcl) {
        fill = "rgba(255, 69, 58, 0.16)";
        stroke = "#ff453a";
      } else if (isCur) {
        fill = "rgba(10, 132, 255, 0.38)";
        stroke = "#0a84ff";
      }
      if (isSel) {
        stroke = "#ffd60a";
      }
      const sw = isSel ? Math.max(1.4, w * 0.007) : Math.max(0.7, w * 0.0038);

      let cx = 0, cy = 0, span = 0;
      if (poly.length >= 3) {
        let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity;
        const pts = poly.map((pt) => {
          const sx = Number(pt[0]) - minX;
          const sy = maxY - Number(pt[1]);
          if (sx < minPx) minPx = sx;
          if (sx > maxPx) maxPx = sx;
          if (sy < minPy) minPy = sy;
          if (sy > maxPy) maxPy = sy;
          return `${sx.toFixed(1)},${sy.toFixed(1)}`;
        }).join(" ");
        cx = (minPx + maxPx) / 2;
        cy = (minPy + maxPy) / 2;
        span = Math.min(maxPx - minPx, maxPy - minPy);
        parts.push(
          `<polygon class="eo-poly" data-eo-name="${escName}" points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"${isExcl ? ' stroke-dasharray="2.5 1.8"' : ''} />`
        );
      } else if (center) {
        cx = Number(center[0]) - minX;
        cy = maxY - Number(center[1]);
        const r = Math.max(3.5, w * 0.02);
        span = r * 1.8;
        parts.push(
          `<circle class="eo-poly" data-eo-name="${escName}" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" />`
        );
      }
      if (span >= 3.5) {
        const digits = String(idx + 1).length;
        const fs = Math.max(2.4, Math.min(8.5, (span * 0.52) / (digits > 1 ? 1.25 : 1.0)));
        parts.push(
          `<text x="${cx.toFixed(1)}" y="${(cy + fs * 0.35).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(2)}" fill="${isExcl ? '#ff8a80' : '#f2f2f7'}" stroke="#121215" stroke-width="${(fs * 0.24).toFixed(2)}" paint-order="stroke" pointer-events="none" font-weight="700">${idx + 1}</text>`
        );
      }
    });

    eoBedSvg.innerHTML = parts.join("");
    eoBedSvg.querySelectorAll(".eo-poly").forEach((el) => {
      el.addEventListener("click", () => {
        if (Date.now() - eoLastDragAt < 250) return;
        eoSelected = el.getAttribute("data-eo-name") || "";
        renderExcludeObjectsMap();
        updateEoSelectionUI();
      });
    });

    eoObjList.innerHTML = "";
    eoState.objects.forEach((obj, idx) => {
      const name = String(obj.name || `obj_${idx + 1}`);
      const isExcl = eoState.excluded.has(name);
      const isCur = eoState.current === name;
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "eo-chip" + (isExcl ? " is-excluded" : "") + (isCur ? " is-current" : "") + (eoSelected === name ? " is-selected" : "");
      chip.textContent = `#${idx + 1} ${name}`;
      chip.addEventListener("click", () => {
        eoSelected = name;
        renderExcludeObjectsMap();
        updateEoSelectionUI();
      });
      eoObjList.appendChild(chip);
    });

    if (eoSummary) {
      const tot = eoState.objects.length;
      const excl = eoState.excluded.size;
      eoSummary.textContent = `${eoTr("eo_active_count", "Aktywne")}: ${tot - excl} / ${tot}` + (excl > 0 ? ` · ${eoTr("eo_excluded_count", "Wykluczone")}: ${excl}` : "");
    }
    updateEoSelectionUI();
  }

  async function loadExcludeObjects(silent = false) {
    if (!excludeObjModal) return;
    if (!silent && eoSummary) eoSummary.textContent = eoTr("eo_loading", "Wczytywanie mapy obiektów...");
    try {
      const r = await fetch("/api/printer/exclude-objects", { cache: "no-store" });
      const data = await r.json();
      if (!r.ok || data.status !== "ok") {
        if (!silent && eoSummary) eoSummary.textContent = data.detail || "Błąd pobierania obiektów";
        return;
      }
      eoState = {
        objects: Array.isArray(data.objects) ? data.objects : [],
        excluded: new Set(Array.isArray(data.excluded_objects) ? data.excluded_objects : []),
        current: data.current_object || null,
        bedMin: Array.isArray(data.axis_minimum) ? data.axis_minimum : [0, 0],
        bedMax: Array.isArray(data.axis_maximum) ? data.axis_maximum : [window.BED_X || 270, window.BED_Y || 270],
      };
      renderExcludeObjectsMap();
    } catch (err) {
      if (!silent && eoSummary) eoSummary.textContent = String(err);
    }
  }

  function closeExcludeObjModal() {
    if (eoPollTimer) {
      clearInterval(eoPollTimer);
      eoPollTimer = null;
    }
    excludeObjModal?.classList.remove("open");
    resetEoZoom();
  }

  excludeObjBtn?.addEventListener("click", () => {
    if (!excludeObjModal) return;
    eoSelected = "";
    resetEoZoom();
    excludeObjModal.classList.add("open");
    loadExcludeObjects(false);
    if (eoPollTimer) clearInterval(eoPollTimer);
    eoPollTimer = setInterval(() => {
      if (excludeObjModal.classList.contains("open")) {
        loadExcludeObjects(true);
      } else {
        closeExcludeObjModal();
      }
    }, 3000);
  });
  eoRefreshBtn?.addEventListener("click", () => loadExcludeObjects(false));
  eoCloseBtn?.addEventListener("click", closeExcludeObjModal);
  excludeObjModal?.addEventListener("click", (e) => {
    if (e.target === excludeObjModal) closeExcludeObjModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && excludeObjModal?.classList.contains("open")) {
      closeExcludeObjModal();
    }
  });

  eoConfirmExcludeBtn?.addEventListener("click", async () => {
    if (!eoSelected || eoBusy || eoState.excluded.has(eoSelected)) return;
    eoBusy = true;
    eoConfirmExcludeBtn.disabled = true;
    try {
      const r = await fetch("/api/printer/exclude-object", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: eoSelected }),
      });
      const data = await r.json();
      if (r.ok && data.status === "ok") {
        eoState.excluded.add(eoSelected);
        renderExcludeObjectsMap();
        if (window.setStatus) window.setStatus("ok", `${eoTr("eo_excluded_toast", "Wykluczono obiekt")}: ${eoSelected}`);
      } else {
        alert(data.detail || data.status || "Nie udało się wykluczyć obiektu");
      }
    } catch (err) {
      alert(String(err));
    } finally {
      eoBusy = false;
      updateEoSelectionUI();
    }
  });

  liveCamRefreshBtn?.addEventListener("click", () => startLiveCamStream());
  liveCamCloseBtn?.addEventListener("click", closeLiveCam);
  liveCamModal?.addEventListener("click", (e) => { if (e.target === liveCamModal) closeLiveCam(); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const openModals = [...document.querySelectorAll(".modal-bg.open")];
    if (!openModals.length) return;
    openModals.sort((a, b) => (parseInt(getComputedStyle(a).zIndex, 10) || 0) - (parseInt(getComputedStyle(b).zIndex, 10) || 0));
    const topModal = openModals[openModals.length - 1];
    e.preventDefault();
    if (topModal.id === "liveCamModal") closeLiveCam();
    else if (topModal.id === "actionConfirmModal") document.getElementById("actionConfirmCancel")?.click();
    else topModal.classList.remove("open");
  });

  pollPrinter();
  setInterval(pollPrinter, 4000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollPrinter(); });

  // --- Oznaczenia załadowanego slotu ---
  function syncStep2LoadedFromMain() {
    const mainSel = document.getElementById("slotSelect");
    const step2Sel = document.getElementById("step2SlotSelect");
    if (!mainSel || !step2Sel) return;
    const byVal = new Map([...mainSel.options].map((o) => [String(o.value), o]));
    for (const o2 of step2Sel.options) {
      const src = byVal.get(String(o2.value));
      if (!src) continue;
      o2.dataset.loaded = src.dataset.loaded || "0";
      o2.textContent = src.textContent;
    }
  }

  function applySlotLoadedLabels() {
    const sel = document.getElementById("slotSelect");
    if (!sel) return;
    const tag = window.t ? window.t("slot_loaded_badge") : "Załadowany";
    for (const opt of sel.options) {
      if (!opt.dataset.baseLabel) opt.dataset.baseLabel = opt.textContent;
      opt.textContent = opt.dataset.loaded === "1"
        ? `${opt.dataset.baseLabel} [${tag}]`
        : opt.dataset.baseLabel;
    }
    syncStep2LoadedFromMain();
  }

  async function refreshLoadedFlags() {
    try {
      const r = await fetch("/api/slots");
      const d = await r.json();
      const sel = document.getElementById("slotSelect");
      if (!sel || !d.slots) return;
      for (const opt of sel.options) {
        const info = d.slots[opt.value] || d.slots[Number(opt.value)];
        if (info) opt.dataset.loaded = info.loaded ? "1" : "0";
      }
      applySlotLoadedLabels();
    } catch {}
  }

  applySlotLoadedLabels();
  document.addEventListener("orclipper:i18n-changed", () => {
    applySlotLoadedLabels();
    if (badge && badge.dataset.state) {
      const k = "state_" + badge.dataset.state;
      const tr = window.t ? window.t(k) : badge.dataset.state;
      badge.textContent = (tr && tr !== k) ? tr : badge.dataset.state;
    }
  });

  // --- Narzędzia drukarki (Home, Z-offset, Load/Unload) ---
  const toolsModal = document.getElementById("toolsModal");
  document.getElementById("pToolsBtn")?.addEventListener("click", () => {
    toolsModal?.classList.add("open");
  });
  document.getElementById("toolsCloseBtn")?.addEventListener("click", () => toolsModal?.classList.remove("open"));
  toolsModal?.addEventListener("click", (e) => { if (e.target === toolsModal) toolsModal.classList.remove("open"); });

  async function runPrinterAction(action) {
    window.setStatus?.("info", "status_action_running");
    try {
      const fd = new FormData();
      fd.append("action", action);
      const r = await fetch("/api/printer/action", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      window.setStatus?.("ok", "status_action_done");
      pollPrinter();
    } catch (e) {
      window.setStatus?.("err", "status_control_error", { error: e.message });
    }
  }
  document.getElementById("toolHomeBtn")?.addEventListener("click", () => runPrinterAction("home"));
  document.getElementById("toolZDownBtn")?.addEventListener("click", () => runPrinterAction("z_down"));
  document.getElementById("toolZUpBtn")?.addEventListener("click", () => runPrinterAction("z_up"));

  // --- Firmware Restart ---
  document.getElementById("pFwRestartBtn")?.addEventListener("click", async () => {
    const msg = window.t ? window.t("printer_confirm_fw") : "Uruchomić ponownie firmware Klippera (FIRMWARE_RESTART)?";
    if (!(await uiConfirm(msg, false))) return;
    try {
      const r = await fetch("/api/printer/firmware-restart", { method: "POST" });
      if (!r.ok) throw new Error(r.statusText);
      window.setStatus?.("info", "status_fw_restarting");
      setTimeout(pollPrinter, 3000);
    } catch (e) {
      window.setStatus?.("err", "status_control_error", { error: e.message });
    }
  });

  // --- Pliki G-code na drukarce (wybór otwiera Krok 2) ---
  const filesModal = document.getElementById("filesModal");
  const filesList = document.getElementById("printerFilesList");
  document.getElementById("filesCloseBtn")?.addEventListener("click", () => filesModal?.classList.remove("open"));
  filesModal?.addEventListener("click", (e) => { if (e.target === filesModal) filesModal.classList.remove("open"); });

  async function loadPrinterFiles() {
    if (!filesList) return;
    filesList.innerHTML = '<div style="color:#888;font-size:13px;">...</div>';
    try {
      const fmtFileBytes = (bytes, fallbackMb) => {
        const b = Number(bytes);
        if (!Number.isFinite(b) || b < 0) return `${fallbackMb ?? 0} MB`;
        if (b < 1024) return `${Math.round(b)} B`;
        if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} KB`;
        if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
        return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
      };
      const r = await fetch("/api/printer/gcodes");
      const d = await r.json();
      const fSortSel = document.getElementById("filesSortSelect");
      if (fSortSel && !fSortSel.dataset.bound) {
        fSortSel.dataset.bound = "1";
        const saved = localStorage.getItem("orclipper_files_sort");
        if (saved) fSortSel.value = saved;
        fSortSel.addEventListener("change", () => {
          localStorage.setItem("orclipper_files_sort", fSortSel.value);
          loadPrinterFiles();
        });
      }
      const arr = Array.isArray(d.files) ? [...d.files] : [];
      const fSortMode = fSortSel?.value || "date_desc";
      const fileBytes = (f) => Number.isFinite(Number(f.size_bytes)) ? Number(f.size_bytes) : (Number(f.size_mb) || 0) * 1024 * 1024;
      if (fSortMode === "size_desc") {
        arr.sort((a, b) => fileBytes(b) - fileBytes(a));
      } else if (fSortMode === "size_asc") {
        arr.sort((a, b) => fileBytes(a) - fileBytes(b));
      } else if (fSortMode === "name_asc") {
        arr.sort((a, b) => String(a.path || "").localeCompare(String(b.path || ""), undefined, { numeric: true, sensitivity: "base" }));
      } else if (fSortMode === "date_asc") {
        if (arr.some((f) => f.modified != null)) {
          arr.sort((a, b) => (Number(a.modified) || 0) - (Number(b.modified) || 0));
        } else {
          arr.reverse();
        }
      } else if (arr.some((f) => f.modified != null)) {
        arr.sort((a, b) => (Number(b.modified) || 0) - (Number(a.modified) || 0));
      }
      let totalFileBytes = Number(d.total_bytes || 0);
      let totalFileCount = Number(d.total_count ?? arr.length);
      const filesSumEl = document.getElementById("filesDiskSummary");
      const renderFilesSummary = () => {
        if (!filesSumEl) return;
        if (totalFileBytes <= 0 || totalFileCount <= 0) {
          filesSumEl.style.display = "none";
          filesSumEl.textContent = "";
          return;
        }
        const sz = fmtFileBytes(totalFileBytes, 0);
        filesSumEl.textContent = `💾 ${window.t ? window.t("disk_usage_files", { size: sz, count: totalFileCount }) : `Total G-code size: ${sz} (${totalFileCount})`}`;
        filesSumEl.style.display = "block";
      };
      renderFilesSummary();
      filesList.innerHTML = "";
      if (!arr.length) {
        filesList.innerHTML = `<div style="color:#888;font-size:13px;">${window.t ? window.t("files_empty") : "Brak plików G-code"}</div>`;
        return;
      }
      const normPath = (p) => String(p || "").trim().replace(/^\/+/, "");
      const activeJobPath = (currentPrinterState === "printing" || currentPrinterState === "paused")
        ? normPath(currentJobFile)
        : "";
      for (const f of arr) {
        const isActiveFile = Boolean(activeJobPath && normPath(f.path) === activeJobPath);
        const row = document.createElement("div");
        row.className = "queue-item";
        const info = document.createElement("div");
        info.className = "queue-item-info";
        info.style.cursor = "pointer";
        info.title = f.path;
        const activeTag = isActiveFile
          ? ` · 🖨️ ${window.t ? window.t("files_printing_now") : "Trwa druk"}`
          : "";
        info.innerHTML = `<strong>${f.path}</strong><span class="queue-item-meta">💾 ${fmtFileBytes(f.size_bytes, f.size_mb)}${activeTag}</span>`;
        const openInStep2 = () => {
          filesModal?.classList.remove("open");
          window.openPrinterGcodeInStep2?.(f.path, f.size_mb);
        };
        info.addEventListener("click", openInStep2);

        const acts = document.createElement("div");
        acts.className = "queue-item-actions";

        const pBtn = document.createElement("button");
        pBtn.type = "button";
        pBtn.className = "btn-primary";
        pBtn.style.cssText = "width:auto;margin:0;padding:4px 10px;font-size:12px;min-height:28px;";
        pBtn.textContent = window.t ? window.t("btn_open_step2") : "Wybierz";
        pBtn.addEventListener("click", openInStep2);

        const dBtn = document.createElement("button");
        dBtn.type = "button";
        dBtn.className = "queue-del";
        dBtn.style.cssText = "width:28px;height:28px;";
        dBtn.textContent = "✕";
        if (isActiveFile) {
          dBtn.disabled = true;
          dBtn.title = window.t ? window.t("files_delete_locked_active") : "Nie można usunąć pliku podczas jego drukowania";
        }
        dBtn.addEventListener("click", async () => {
          if (dBtn.disabled) return;
          const msg = window.t ? window.t("files_confirm_del", { file: f.path }) : `Usunąć plik ${f.path}?`;
          if (!(await uiConfirm(msg, true))) return;
          const dr = await fetch(`/api/printer/gcodes?filename=${encodeURIComponent(f.path)}`, { method: "DELETE" });
          if (dr.ok) {
            row.remove();
            totalFileBytes = Math.max(0, totalFileBytes - Number(f.size_bytes || 0));
            totalFileCount = Math.max(0, totalFileCount - 1);
            renderFilesSummary();
            if (!filesList.children.length) {
              if (totalFileCount > 0) {
                loadPrinterFiles();
              } else {
                filesList.innerHTML = `<div style="color:#888;font-size:13px;">${window.t ? window.t("files_empty") : "No G-code files"}</div>`;
              }
            }
            window.orclipperRefreshStorage?.(true);
          }
        });

        if (f.project_id) {
          const eBtn = document.createElement("button");
          eBtn.type = "button";
          eBtn.className = "btn-secondary";
          eBtn.style.cssText = "width:auto;margin:0;padding:4px 8px;font-size:12px;min-height:28px;color:#8cc8ff;border-color:rgba(10,132,255,0.45);";
          eBtn.textContent = window.t ? window.t("btn_edit_project") : "✎ Edytuj";
          eBtn.addEventListener("click", () => {
            filesModal?.classList.remove("open");
            window.orclipperLoadProject?.(f.project_id, null);
          });
          acts.append(eBtn, pBtn, dBtn);
        } else {
          acts.append(pBtn, dBtn);
        }
        row.append(info, acts);
        filesList.appendChild(row);
      }
    } catch {
      filesList.innerHTML = '<div style="color:#ff9c9c;font-size:13px;">Error</div>';
    }
  }
  document.getElementById("pFilesBtn")?.addEventListener("click", () => {
    filesModal?.classList.add("open");
    loadPrinterFiles();
  });

  // --- Magazyn szpul (waga, cena, sloty, Load/Unload/Uninstall, archiwizacja) ---
  const invBtn = document.getElementById("manageSpoolsBtn");
  const invModal = document.getElementById("inventoryModal");
  const invList = document.getElementById("invList");
  const toolsRowEl = document.querySelector(".p-row-tools");
  if (window.HAS_SPOOLMAN) {
    toolsRowEl?.classList.add("has-spools");
  } else if (invBtn) {
    invBtn.style.display = "none";
  }
  document.getElementById("invCloseBtn")?.addEventListener("click", () => invModal?.classList.remove("open"));
  invModal?.addEventListener("click", (e) => { if (e.target === invModal) invModal.classList.remove("open"); });

  let invMsgEl = null;
  function showInvMsg(kind, text) {
    if (!invModal || !invList) return;
    if (!invMsgEl) {
      invMsgEl = document.createElement("div");
      invMsgEl.style.cssText = "display:none;margin:8px 0 0;padding:8px 10px;border-radius:8px;font-size:12px;line-height:1.35;";
      invList.parentElement.insertBefore(invMsgEl, invList);
    }
    if (!text) {
      invMsgEl.style.display = "none";
      invMsgEl.textContent = "";
      return;
    }
    if (kind === "err") {
      invMsgEl.style.background = "rgba(239,68,68,0.16)";
      invMsgEl.style.border = "1px solid rgba(239,68,68,0.45)";
      invMsgEl.style.color = "#fca5a5";
    } else if (kind === "info") {
      invMsgEl.style.background = "rgba(10,132,255,0.16)";
      invMsgEl.style.border = "1px solid rgba(10,132,255,0.45)";
      invMsgEl.style.color = "#9cd0ff";
    } else {
      invMsgEl.style.background = "rgba(48,209,88,0.16)";
      invMsgEl.style.border = "1px solid rgba(48,209,88,0.45)";
      invMsgEl.style.color = "#7ef2a6";
    }
    invMsgEl.textContent = text;
    invMsgEl.style.display = "block";
  }

  async function refreshSlotsFromApi() {
    try {
      const r = await fetch("/api/slots");
      if (!r.ok) return;
      const d = await r.json();
      const slots = d.slots || {};
      const mainSel = document.getElementById("slotSelect");
      if (mainSel) {
        for (const opt of mainSel.options) {
          const info = slots[opt.value] || slots[Number(opt.value)];
          if (!info) continue;
          opt.textContent = info.label || `Slot ${Number(opt.value) + 1}`;
          opt.dataset.baseText = opt.textContent;
          opt.dataset.material = info.material || "";
          opt.dataset.color = info.color || "";
          opt.dataset.profile = info.orca_profile || "";
          opt.dataset.spoolId = info.spool_id !== null && info.spool_id !== undefined ? String(info.spool_id) : "";
          opt.dataset.loaded = info.loaded ? "1" : "0";
          opt.dataset.conflict = info.conflict || "";
        }
        applySlotLoadedLabels();
        mainSel.dispatchEvent(new Event("change"));
      }
      const step2Sel = document.getElementById("step2SlotSelect");
      if (step2Sel && mainSel) {
        const prev = step2Sel.value;
        step2Sel.innerHTML = mainSel.innerHTML;
        if (prev !== "") step2Sel.value = prev;
        step2Sel.dispatchEvent(new Event("change"));
      }
    } catch {}
  }

  async function runSpoolBoxAction(action, slotIdx, btnEl, busyLabel) {
    if (boxActionBusy) return;
    const tr = (k, fb, vars) => (window.t ? window.t(k, vars) : fb);
    boxActionBusy = true;
    const origHtml = btnEl.innerHTML;
    const controlsToLock = [...(invList?.querySelectorAll(".inv-box-btn, .inv-footer select, .inv-arch-btn") || [])];
    const prevDisabled = new Map(controlsToLock.map((el) => [el, el.disabled]));
    controlsToLock.forEach((el) => { el.disabled = true; });
    btnEl.classList.add("is-busy");
    btnEl.innerHTML = `<span class="inv-spin"></span><span>${busyLabel}</span>`;
    showInvMsg("info", tr("inv_box_running", `Slot ${slotIdx + 1}: ${busyLabel}`, { slot: slotIdx + 1, action: busyLabel }));

    try {
      const fd = new FormData();
      fd.append("action", action);
      fd.append("slot", String(slotIdx));
      const res = await fetch("/api/printer/action", { method: "POST", body: fd });
      const pd = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(pd.detail || pd.status || res.statusText || `HTTP ${res.status}`);

      if (pd.status === "started" && pd.task_id) {
        const deadline = Date.now() + 310000;
        let netFails = 0;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 2000));
          let stRes;
          try {
            stRes = await fetch(`/api/printer/action/status?task_id=${encodeURIComponent(pd.task_id)}`);
            if (!stRes.ok) throw new Error(`HTTP ${stRes.status}`);
            netFails = 0;
          } catch (pollErr) {
            netFails += 1;
            if (netFails >= 4) throw pollErr;
            continue;
          }
          const st = await stRes.json().catch(() => ({}));
          if (st.done || !st.running) {
            if (st.error) throw new Error(st.error);
            break;
          }
        }
      }

      showInvMsg("ok", tr("inv_box_done", `Zakończono akcję dla Slotu ${slotIdx + 1}.`, { slot: slotIdx + 1 }));
      boxActionBusy = false;
      await refreshSlotsFromApi();
      await loadInventory();
    } catch (e) {
      boxActionBusy = false;
      btnEl.classList.remove("is-busy");
      btnEl.innerHTML = origHtml;
      controlsToLock.forEach((el) => { el.disabled = prevDisabled.get(el) || false; });
      showInvMsg("err", tr("inv_box_err", `Błąd akcji Boxa: ${e.message || "nieznany błąd"}`, { error: e.message || "nieznany błąd" }));
    }
  }

  async function loadInventory() {
    if (!invList) return;
    invList.innerHTML = '<div style="color:#888;font-size:13px;">...</div>';
    try {
      const r = await fetch("/api/spoolman/spools");
      const d = await r.json();
      const spools = d.spools || [];
      const isPrintActive = Boolean(d.printing) || currentPrinterState === "printing" || currentPrinterState === "paused" || currentHasBgTask;
      const hasBox = Boolean(d.has_box);
      const moonrakerEnabled = d.moonraker_enabled !== false;
      invList.innerHTML = "";
      const tr = (k, fb) => (window.t ? window.t(k) : fb);

      for (const s of spools) {
        const boxState = (s.box_state !== null && s.box_state !== undefined) ? Number(s.box_state) : null;
        const isLoaded = boxState !== null ? (boxState === 2) : Boolean(s.loaded);
        const inUse = Boolean(s.in_use) || (isPrintActive && isLoaded);
        const card = document.createElement("div");
        card.className = "inv-card";

        const top = document.createElement("div");
        top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
        const dot = s.color_hex ? `<span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#${s.color_hex};border:1px solid #555;margin-right:6px;vertical-align:middle;"></span>` : "";

        let stateBadge = "";
        if (inUse) {
          stateBadge = `<span class="inv-lock-badge">🔒 ${tr("inv_in_use_badge", "W druku")}</span>`;
        } else if (isLoaded) {
          stateBadge = `<span style="font-size:11px;padding:2px 6px;border-radius:6px;background:#163020;color:#7ef2a6;border:1px solid #30d158;font-weight:700;">● ${tr("inv_state_loaded", "W głowicy")}</span>`;
        } else if (s.slot && boxState === 1) {
          stateBadge = `<span class="inv-state-box">● ${tr("inv_state_in_box", "W boxie")}</span>`;
        } else if (s.slot && boxState === 0) {
          stateBadge = `<span class="inv-state-empty">○ ${tr("inv_state_uninstalled", "Wyjęty")}</span>`;
        }
        const slotBadge = s.slot ? `<span style="font-size:11px;padding:2px 6px;border-radius:6px;background:#0a84ff;color:#fff;font-weight:700;">Slot ${s.slot}</span>` : "";
        const badges = (stateBadge || slotBadge) ? `<div style="display:flex;gap:4px;flex-shrink:0;">${stateBadge}${slotBadge}</div>` : "";
        top.innerHTML = `<div style="font-size:13px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${dot}<strong>${s.vendor ? s.vendor + " " : ""}${s.name}</strong> <span style="color:#aeaeb2;">(${s.material})</span></div>${badges}`;

        const fields = document.createElement("div");
        fields.className = "inv-fields";

        const remWrap = document.createElement("label");
        remWrap.className = "inv-field";
        remWrap.innerHTML = `<span>${inUse ? "🔒 " : ""}${tr("inv_remaining", "Pozostało (g)")}</span>`;
        const remInp = document.createElement("input");
        remInp.type = "number";
        remInp.min = "0";
        remInp.step = "1";
        remInp.value = String(s.remaining_weight ?? 0);
        if (inUse) {
          remInp.disabled = true;
          remInp.title = tr("inv_locked_printing", "Edycja zablokowana — ta szpula jest teraz używana w trakcie druku");
        }
        remWrap.appendChild(remInp);

        const initWrap = document.createElement("label");
        initWrap.className = "inv-field";
        initWrap.innerHTML = `<span>${tr("inv_initial", "Pełna (g)")}</span>`;
        const initInp = document.createElement("input");
        initInp.type = "number";
        initInp.min = "1";
        initInp.step = "1";
        initInp.placeholder = "1000";
        initInp.value = s.initial_weight !== null && s.initial_weight !== undefined ? String(s.initial_weight) : "";
        initWrap.appendChild(initInp);

        const priceWrap = document.createElement("label");
        priceWrap.className = "inv-field";
        priceWrap.innerHTML = `<span>${tr("inv_price", "Cena")}</span>`;
        const priceInp = document.createElement("input");
        priceInp.type = "number";
        priceInp.min = "0";
        priceInp.step = "0.01";
        priceInp.placeholder = "—";
        priceInp.value = s.price !== null && s.price !== undefined ? String(s.price) : "";
        priceWrap.appendChild(priceInp);

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "inv-save-btn";
        saveBtn.textContent = tr("inv_save", "Zapisz");
        saveBtn.addEventListener("click", async () => {
          const fd = new FormData();
          if (!remInp.disabled && remInp.value.trim() !== "") fd.append("remaining_weight", remInp.value.trim());
          if (initInp.value.trim() !== "") fd.append("initial_weight", initInp.value.trim());
          if (priceInp.value.trim() !== "") fd.append("price", priceInp.value.trim());
          saveBtn.disabled = true;
          try {
            const pr = await fetch(`/api/spoolman/spools/${s.id}`, { method: "PATCH", body: fd });
            const pd = await pr.json().catch(() => ({}));
            if (!pr.ok) throw new Error(pd.detail || pr.statusText);
            if (pd.remaining_weight !== null && pd.remaining_weight !== undefined) remInp.value = String(pd.remaining_weight);
            if (pd.initial_weight !== null && pd.initial_weight !== undefined) initInp.value = String(pd.initial_weight);
            if (pd.price !== null && pd.price !== undefined) priceInp.value = String(pd.price);
            showInvMsg("ok", tr("status_spool_updated", "Zapisano zmiany szpuli."));
            window.loadPricing?.();
          } catch (e) {
            showInvMsg("err", e.message);
          } finally {
            saveBtn.disabled = false;
          }
        });

        fields.append(remWrap, initWrap, priceWrap, saveBtn);

        let boxRow = null;
        if (s.slot && moonrakerEnabled) {
          const slotIdx = s.slot - 1;
          boxRow = document.createElement("div");
          boxRow.className = hasBox ? "inv-box-actions" : "inv-box-actions two-cols";

          const loadBtn = document.createElement("button");
          loadBtn.type = "button";
          loadBtn.className = "inv-box-btn inv-box-btn-load";
          loadBtn.textContent = tr("tools_load", "Załaduj");
          const canLoad = !isPrintActive && !boxActionBusy && !isLoaded && !(hasBox && boxState === 0);
          loadBtn.disabled = !canLoad;
          if (!canLoad) {
            loadBtn.title = isPrintActive
              ? tr("inv_locked_printing", "Zablokowane podczas druku")
              : (isLoaded ? tr("inv_tip_already_loaded", "Filament jest już załadowany w głowicy") : tr("inv_tip_no_filament", "Brak filamentu w podajniku slotu — wsuń filament do Boxa"));
          }
          loadBtn.addEventListener("click", () => runSpoolBoxAction("load_slot", slotIdx, loadBtn, tr("inv_loading", "Ładowanie…")));

          const unloadBtn = document.createElement("button");
          unloadBtn.type = "button";
          unloadBtn.className = "inv-box-btn inv-box-btn-unload";
          unloadBtn.textContent = tr("tools_unload", "Wysuń");
          const canUnload = !isPrintActive && !boxActionBusy && isLoaded;
          unloadBtn.disabled = !canUnload;
          if (!canUnload) {
            unloadBtn.title = isPrintActive
              ? tr("inv_locked_printing", "Zablokowane podczas druku")
              : tr("inv_tip_not_loaded", "Ta szpula nie jest obecnie załadowana w głowicy");
          }
          unloadBtn.addEventListener("click", () => runSpoolBoxAction("unload_slot", slotIdx, unloadBtn, tr("inv_unloading", "Wysuwanie…")));

          boxRow.append(loadBtn, unloadBtn);

          if (hasBox) {
            const uninstallBtn = document.createElement("button");
            uninstallBtn.type = "button";
            uninstallBtn.className = "inv-box-btn inv-box-btn-uninstall";
            uninstallBtn.textContent = tr("tools_uninstall", "Odinstaluj");
            const canUninstall = !isPrintActive && !boxActionBusy && !isLoaded && boxState === 1;
            uninstallBtn.disabled = !canUninstall;
            if (!canUninstall) {
              uninstallBtn.title = isPrintActive
                ? tr("inv_locked_printing", "Zablokowane podczas druku")
                : (isLoaded ? tr("inv_tip_unload_first", "Najpierw wysuń filament z głowicy (Wysuń)") : tr("inv_tip_already_uninstalled", "Slot jest już pusty / odinstalowany"));
            }
            uninstallBtn.addEventListener("click", () => runSpoolBoxAction("uninstall_slot", slotIdx, uninstallBtn, tr("inv_uninstalling", "Odinstalowywanie…")));
            boxRow.appendChild(uninstallBtn);
          }
        }

        const footer = document.createElement("div");
        footer.className = "inv-footer";

        const slotPick = document.createElement("select");
        slotPick.innerHTML = `<option value="">${tr("inv_no_slot", "Poza boxem")}</option><option value="0">Slot 1</option><option value="1">Slot 2</option><option value="2">Slot 3</option><option value="3">Slot 4</option>`;
        if (s.slot) slotPick.value = String(s.slot - 1);
        if (inUse || boxActionBusy) {
          slotPick.disabled = true;
          slotPick.title = tr("inv_locked_printing", "Edycja zablokowana — ta szpula jest teraz używana w trakcie druku");
        }
        slotPick.addEventListener("change", async () => {
          const prevVal = s.slot ? String(s.slot - 1) : "";
          showInvMsg("", "");
          slotPick.disabled = true;
          try {
            let res;
            if (slotPick.value === "") {
              if (!s.slot) return;
              res = await fetch(`/api/slots/${s.slot - 1}/unassign`, { method: "POST" });
            } else {
              const fd = new FormData();
              fd.append("spool_id", String(s.id));
              fd.append("slot", slotPick.value);
              res = await fetch("/api/spoolman/spools/assign", { method: "POST", body: fd });
            }
            const pd = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(pd.detail || pd.status || res.statusText || `HTTP ${res.status}`);
            await refreshSlotsFromApi();
            await loadInventory();
            window.loadPricing?.();
          } catch (e) {
            slotPick.value = prevVal;
            showInvMsg("err", `Błąd zmiany slotu: ${e.message}`);
          } finally {
            slotPick.disabled = false;
          }
        });

        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "btn-secondary inv-arch-btn";
        archBtn.style.cssText = "width:auto;height:30px;margin:0;padding:0 10px;font-size:12px;color:#ffb4a9;";
        archBtn.textContent = tr("inv_archive", "Zużyta");
        if (inUse || boxActionBusy) {
          archBtn.disabled = true;
          archBtn.title = tr("inv_locked_printing", "Edycja zablokowana — ta szpula jest teraz używana w trakcie druku");
        }
        archBtn.addEventListener("click", async () => {
          const msg = window.t ? window.t("inv_confirm_archive", { name: s.name }) : `Oznaczyć szpulę "${s.name}" jako zużytą (archiwizuj)?`;
          if (!(await uiConfirm(msg, true))) return;
          const fd = new FormData();
          fd.append("archived", "true");
          const ar = await fetch(`/api/spoolman/spools/${s.id}`, { method: "PATCH", body: fd });
          const ad = await ar.json().catch(() => ({}));
          if (!ar.ok) {
            showInvMsg("err", `Błąd archiwizacji: ${ad.detail || ad.status || ar.statusText || `HTTP ${ar.status}`}`);
            return;
          }
          await refreshSlotsFromApi();
          await loadInventory();
          window.loadPricing?.();
        });

        footer.append(slotPick, archBtn);
        if (boxRow) card.append(top, fields, boxRow, footer);
        else card.append(top, fields, footer);
        invList.appendChild(card);
      }
    } catch {
      invList.innerHTML = '<div style="color:#ff9c9c;font-size:13px;">Error</div>';
    }
  }
  invBtn?.addEventListener("click", () => {
    showInvMsg("", "");
    invModal?.classList.add("open");
    loadInventory();
  });

  // --- Modal dodawania szpuli (2 tryby) ---
  const addBtn = document.getElementById("addSpoolBtn");
  const modal = document.getElementById("spoolModal");
  const tabNew = document.getElementById("spoolTabNew");
  const tabExisting = document.getElementById("spoolTabExisting");
  const paneNew = document.getElementById("spoolPaneNew");
  const paneExisting = document.getElementById("spoolPaneExisting");
  const searchEl = document.getElementById("spoolSearch");
  const filSel = document.getElementById("spoolFilSelect");
  const existingSel = document.getElementById("spoolExistingSelect");
  const slotSelModal = document.getElementById("spoolSlotSelect");
  const mainSlotSel = document.getElementById("slotSelect");
  const weightEl = document.getElementById("spoolWeight");
  const priceEl = document.getElementById("spoolPrice");
  const cancelSpoolBtn = document.getElementById("spoolCancelBtn");
  const saveSpoolBtn = document.getElementById("spoolSaveBtn");
  let spoolMode = "new";
  let extFilaments = [];

  if (addBtn && !window.HAS_SPOOLMAN) addBtn.style.display = "none";

  function setSpoolMode(mode) {
    spoolMode = mode;
    tabNew.classList.toggle("active", mode === "new");
    tabExisting.classList.toggle("active", mode === "existing");
    paneNew.style.display = mode === "new" ? "" : "none";
    paneExisting.style.display = mode === "existing" ? "" : "none";
  }
  tabNew?.addEventListener("click", () => setSpoolMode("new"));
  tabExisting?.addEventListener("click", () => setSpoolMode("existing"));

  function renderExtFilaments(filterTxt) {
    const terms = (filterTxt || "").toLowerCase().trim().split(/\s+/).filter(Boolean);
    const matches = terms.length
      ? extFilaments.filter(f => `${f.vendor} ${f.name} ${f.material}`.toLowerCase().includes(terms[0]) && terms.every(t => `${f.vendor} ${f.name} ${f.material}`.toLowerCase().includes(t)))
      : extFilaments;
    filSel.innerHTML = "";
    for (const f of matches.slice(0, 100)) {
      const opt = document.createElement("option");
      opt.value = String(f.id);
      opt.textContent = `${f.vendor ? f.vendor + " — " : ""}${f.name}${f.material ? " (" + f.material + ")" : ""}`;
      filSel.appendChild(opt);
    }
  }

  async function loadUnassigned() {
    existingSel.innerHTML = '<option value="">...</option>';
    try {
      const r = await fetch("/api/spoolman/unassigned");
      const d = await r.json();
      const list = d.spools || [];
      existingSel.innerHTML = "";
      if (!list.length) {
        existingSel.innerHTML = '<option value="">—</option>';
        return;
      }
      for (const s of list) {
        const opt = document.createElement("option");
        opt.value = String(s.id);
        opt.textContent = `#${s.id} ${s.vendor ? s.vendor + " " : ""}${s.name} (${s.material}, ${s.remaining_weight} g)`;
        existingSel.appendChild(opt);
      }
    } catch {
      existingSel.innerHTML = '<option value="">—</option>';
    }
  }

  addBtn?.addEventListener("click", async () => {
    if (mainSlotSel) slotSelModal.value = mainSlotSel.value;
    searchEl.value = "";
    weightEl.value = "";
    priceEl.value = "";
    setSpoolMode("new");
    modal.classList.add("open");
    loadUnassigned();
    if (!extFilaments.length) {
      filSel.innerHTML = '<option value="">...</option>';
      try {
        const r = await fetch("/api/spoolman/external-filaments");
        const d = await r.json();
        extFilaments = d.filaments || [];
      } catch {}
    }
    renderExtFilaments("");
    searchEl.focus();
  });

  searchEl?.addEventListener("input", () => renderExtFilaments(searchEl.value));
  cancelSpoolBtn?.addEventListener("click", () => modal.classList.remove("open"));
  modal?.addEventListener("click", (e) => { if (e.target === modal) modal.classList.remove("open"); });

  saveSpoolBtn?.addEventListener("click", async () => {
    saveSpoolBtn.disabled = true;
    try {
      const fd = new FormData();
      fd.append("slot", slotSelModal.value);
      let url = "";
      if (spoolMode === "new") {
        if (!filSel.value) return;
        url = "/api/spoolman/spools/external";
        fd.append("external_id", filSel.value);
        if (weightEl.value) fd.append("remaining_weight", weightEl.value);
        if (priceEl.value) fd.append("price", priceEl.value);
      } else {
        if (!existingSel.value) return;
        url = "/api/spoolman/spools/assign";
        fd.append("spool_id", existingSel.value);
      }
      const r = await fetch(url, { method: "POST", body: fd });
      if (!r.ok) throw new Error(r.statusText);
      modal.classList.remove("open");
      window.location.reload();
    } catch (e) {
      window.setStatus?.("err", "status_spool_save_error", { error: e.message });
    } finally {
      saveSpoolBtn.disabled = false;
    }
  });
})();
