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
  const resumeBtn = document.getElementById("pResumeBtn");
  const cancelBtn = document.getElementById("pCancelBtn");
  const estopBtn = document.getElementById("pEstopBtn");
  const camToggle = document.getElementById("pCamToggleBtn");
  let camTimer = null;
  let lastExtTarget = 0;
  let lastBedTarget = 0;
  let lastChamberTarget = 0;
  let chamberHeaterName = null;

  async function pollPrinter() {
    if (document.hidden || !bar) return;
    try {
      const r = await fetch("/api/printer/status");
      const d = await r.json();
      if (!d.enabled) { bar.style.display = "none"; return; }
      bar.style.display = "block";
      const st = d.state || "standby";
      badge.dataset.state = st;
      const stKey = "state_" + st;
      const stTr = window.t ? window.t(stKey) : st;
      badge.textContent = (stTr && stTr !== stKey) ? stTr : st;
      badge.className = "state-badge state-" + st;
      if (d.extruder && extBtn) {
        lastExtTarget = d.extruder.target || 0;
        extBtn.textContent = `🔥 ${d.extruder.temp}° / ${d.extruder.target}°`;
      }
      if (d.bed && bedBtn) {
        lastBedTarget = d.bed.target || 0;
        bedBtn.textContent = `🛏 ${d.bed.temp}° / ${d.bed.target}°`;
      }
      if (d.chamber && chBtn) {
        chBtn.style.display = "";
        chamberHeaterName = d.chamber.heater || null;
        lastChamberTarget = d.chamber.target || 0;
        chBtn.textContent = d.chamber.target !== null && d.chamber.target !== undefined
          ? `🌡 ${d.chamber.temp}° / ${d.chamber.target}°`
          : `🌡 ${d.chamber.temp}°`;
        chBtn.style.cursor = chamberHeaterName ? "pointer" : "default";
      } else if (chBtn) {
        chBtn.style.display = "none";
      }
      const active = st === "printing" || st === "paused";
      jobRow.style.display = active ? "block" : "none";
      if (active) {
        jobName.textContent = d.filename || "—";
        jobPct.textContent = `${d.progress || 0}%`;
        jobBar.style.width = `${Math.min(100, Math.max(0, d.progress || 0))}%`;
      }
      pauseBtn.style.display = st === "printing" ? "" : "none";
      resumeBtn.style.display = st === "paused" ? "" : "none";
      cancelBtn.style.display = active ? "" : "none";
      const fwBtn = document.getElementById("pFwRestartBtn");
      if (fwBtn) fwBtn.style.display = (st === "shutdown" || st === "error") ? "" : "none";
      const zVal = document.getElementById("toolZVal");
      if (zVal && typeof d.z_offset === "number") zVal.textContent = `${d.z_offset >= 0 ? "+" : ""}${d.z_offset.toFixed(3)} mm`;
    } catch {}
  }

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
      console.error("Temp error:", e);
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
      b.textContent = pv === 0 ? (window.t ? window.t('temp_off') : 'Off (0°)') : `${pv}°C`;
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

  extBtn?.addEventListener("click", () => openTempModal("extruder", lastExtTarget, window.t ? window.t("heater_extruder") : "🔥 Extruder", 320, [0, 180, 200, 220, 240, 260]));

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
        console.error("Preheat error:", e);
      }
    });
  });
  bedBtn?.addEventListener("click", () => openTempModal("heater_bed", lastBedTarget, window.t ? window.t("heater_bed") : "🛏 Bed", 120, [0, 55, 60, 70, 80, 100]));
  chBtn?.addEventListener("click", () => {
    if (chamberHeaterName) openTempModal(chamberHeaterName, lastChamberTarget, window.t ? window.t("heater_chamber") : "🌡 Chamber", 70, [0, 40, 50, 60]);
  });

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

  async function sendControl(action, confirmKey) {
    if (confirmKey) {
      const msg = window.t ? window.t(confirmKey) : confirmKey;
      if (!(await uiConfirm(msg, true))) return;
    }
    try {
      const r = await fetch(`/api/printer/control/${action}`, { method: "POST" });
      if (!r.ok) throw new Error(r.statusText);
      pollPrinter();
    } catch (e) {
      setStatus("err", "status_control_error", { error: e.message });
    }
  }

  pauseBtn?.addEventListener("click", () => sendControl("pause"));
  resumeBtn?.addEventListener("click", () => sendControl("resume"));
  cancelBtn?.addEventListener("click", () => sendControl("cancel", "printer_confirm_cancel"));
  estopBtn?.addEventListener("click", () => sendControl("estop", "printer_confirm_estop"));

  const liveCamModal = document.getElementById("liveCamModal");
  const liveCamImg = document.getElementById("liveCamImg");
  const liveCamMsg = document.getElementById("liveCamMsg");
  const liveCamRefreshBtn = document.getElementById("liveCamRefreshBtn");
  const liveCamCloseBtn = document.getElementById("liveCamCloseBtn");

  function refreshLiveCam(showLoading = false) {
    if (!liveCamImg || !liveCamMsg) return;
    if (showLoading) {
      liveCamImg.style.display = "none";
      liveCamMsg.style.display = "block";
      liveCamMsg.textContent = window.t ? window.t("cam_loading") : "Ładowanie podglądu z kamery...";
    }
    const next = new Image();
    next.onload = () => {
      liveCamImg.src = next.src;
      liveCamMsg.style.display = "none";
      liveCamImg.style.display = "block";
    };
    next.onerror = () => {
      if (liveCamImg.style.display === "none") {
        liveCamMsg.style.display = "block";
        liveCamMsg.textContent = window.t ? window.t("cam_no_image") : "Brak obrazu z kamery.";
      }
    };
    next.src = "/camera-snapshot?t=" + Date.now();
  }

  function closeLiveCam() {
    liveCamModal?.classList.remove("open");
    if (camTimer) { clearInterval(camTimer); camTimer = null; }
  }

  camToggle?.addEventListener("click", () => {
    if (!liveCamModal) return;
    liveCamModal.classList.add("open");
    refreshLiveCam(true);
    if (camTimer) clearInterval(camTimer);
    camTimer = setInterval(() => {
      if (!document.hidden && liveCamModal.classList.contains("open")) refreshLiveCam(false);
    }, 2000);
  });
  liveCamRefreshBtn?.addEventListener("click", () => refreshLiveCam(true));
  liveCamCloseBtn?.addEventListener("click", closeLiveCam);
  liveCamModal?.addEventListener("click", (e) => { if (e.target === liveCamModal) closeLiveCam(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && liveCamModal?.classList.contains("open")) closeLiveCam(); });

  pollPrinter();
  setInterval(pollPrinter, 4000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pollPrinter(); });

  // --- Modal szpuli (2 tryby: Nowa z SpoolmanDB / Istniejąca spoza boxa) ---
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
      ? extFilaments.filter(f => {
          const hay = `${f.vendor} ${f.name} ${f.material}`.toLowerCase();
          return terms.every(t => hay.includes(t));
        })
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
      setStatus("err", "status_spool_save_error", { error: e.message });
    } finally {
      saveSpoolBtn.disabled = false;
    }
  });

  // --- Firmware Restart ---
  document.getElementById("pFwRestartBtn")?.addEventListener("click", async () => {
    const msg = window.t ? window.t("printer_confirm_fw") : "Uruchomić ponownie firmware Klippera (FIRMWARE_RESTART)?";
    if (!(await uiConfirm(msg, false))) return;
    try {
      const r = await fetch("/api/printer/firmware-restart", { method: "POST" });
      if (!r.ok) throw new Error(r.statusText);
      setStatus("info", "status_fw_restarting");
      setTimeout(pollPrinter, 3000);
    } catch (e) {
      setStatus("err", "status_control_error", { error: e.message });
    }
  });

  function applySlotLoadedLabels() {
    const sel = document.getElementById("slotSelect");
    if (!sel) return;
    const tag = window.t ? window.t("slot_loaded_badge") : "Załadowany";
    for (const opt of sel.options) {
      if (!opt.dataset.baseLabel) opt.dataset.baseLabel = opt.textContent;
      opt.textContent = opt.dataset.loaded === "1"
        ? `● ${opt.dataset.baseLabel} [${tag}]`
        : opt.dataset.baseLabel;
    }
  }

  function syncToolSlotSelect() {
    const mainSel = document.getElementById("slotSelect");
    const toolSel = document.getElementById("toolSlotSelect");
    if (!mainSel || !toolSel) return;
    const prev = toolSel.value;
    toolSel.innerHTML = "";
    for (const opt of mainSel.options) {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.textContent;
      toolSel.appendChild(o);
    }
    toolSel.value = prev !== "" ? prev : mainSel.value;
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
      syncToolSlotSelect();
    } catch {}
  }

  applySlotLoadedLabels();
  document.addEventListener("orclipper:i18n-changed", () => {
    applySlotLoadedLabels();
    syncToolSlotSelect();
    if (badge && badge.dataset.state) {
      const k = "state_" + badge.dataset.state;
      const tr = window.t ? window.t(k) : badge.dataset.state;
      badge.textContent = (tr && tr !== k) ? tr : badge.dataset.state;
    }
  });

  // --- Narzędzia drukarki (Home, Z-offset, Load/Unload) ---
  const toolsModal = document.getElementById("toolsModal");
  document.getElementById("pToolsBtn")?.addEventListener("click", () => {
    syncToolSlotSelect();
    const mainSel = document.getElementById("slotSelect");
    const toolSel = document.getElementById("toolSlotSelect");
    if (mainSel && toolSel) toolSel.value = mainSel.value;
    toolsModal?.classList.add("open");
    refreshLoadedFlags();
  });
  document.getElementById("toolsCloseBtn")?.addEventListener("click", () => toolsModal?.classList.remove("open"));
  toolsModal?.addEventListener("click", (e) => { if (e.target === toolsModal) toolsModal.classList.remove("open"); });

  async function runPrinterAction(action) {
    const slotVal = document.getElementById("toolSlotSelect")?.value ?? document.getElementById("slotSelect")?.value ?? "0";
    setStatus("info", "status_action_running");
    try {
      const fd = new FormData();
      fd.append("action", action);
      fd.append("slot", slotVal);
      const r = await fetch("/api/printer/action", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      setStatus("ok", "status_action_done");
      pollPrinter();
      if (action === "load_slot" || action === "unload_slot") refreshLoadedFlags();
    } catch (e) {
      setStatus("err", "status_control_error", { error: e.message });
    }
  }
  document.getElementById("toolHomeBtn")?.addEventListener("click", () => runPrinterAction("home"));
  document.getElementById("toolZDownBtn")?.addEventListener("click", () => runPrinterAction("z_down"));
  document.getElementById("toolZUpBtn")?.addEventListener("click", () => runPrinterAction("z_up"));
  document.getElementById("toolLoadBtn")?.addEventListener("click", () => runPrinterAction("load_slot"));
  document.getElementById("toolUnloadBtn")?.addEventListener("click", () => runPrinterAction("unload_slot"));

  // --- Pliki G-code na drukarce (modal z zakładkami Szczegóły / Podgląd 3D) ---
  const filesModal = document.getElementById("filesModal");
  const filesList = document.getElementById("printerFilesList");
  const detailModal = document.getElementById("fileDetailModal");
  const detailTitle = document.getElementById("fileDetailTitle");
  const detailTabDetails = document.getElementById("fileTabDetails");
  const detailTab3d = document.getElementById("fileTab3d");
  const detailPaneDetails = document.getElementById("filePaneDetails");
  const detailPane3d = document.getElementById("filePane3d");
  const detailThumbWrap = document.getElementById("fileDetailThumbWrap");
  const detailThumb = document.getElementById("fileDetailThumb");
  const detailMeta = document.getElementById("fileDetailMeta");
  const detailSlotWrap = document.getElementById("fileDetailSlotWrap");
  const detailSlotSel = document.getElementById("fileDetailSlot");
  const detailSlotHint = document.getElementById("fileDetailSlotHint");
  const detailMatWarn = document.getElementById("fileDetailMatWarn");
  const detailCloseBtn = document.getElementById("fileDetailCloseBtn");
  const detailPrintBtn = document.getElementById("fileDetailPrintBtn");
  let activeDetailFile = null;
  let loadedModal3dPath = null;
  let detailBackdropMouseDown = false;

  document.getElementById("filesCloseBtn")?.addEventListener("click", () => filesModal?.classList.remove("open"));
  filesModal?.addEventListener("click", (e) => { if (e.target === filesModal) filesModal.classList.remove("open"); });
  detailCloseBtn?.addEventListener("click", () => detailModal?.classList.remove("open"));
  detailModal?.addEventListener("mousedown", (e) => { detailBackdropMouseDown = (e.target === detailModal); });
  detailModal?.addEventListener("click", (e) => {
    if (e.target === detailModal && detailBackdropMouseDown) detailModal.classList.remove("open");
    detailBackdropMouseDown = false;
  });

  function setFileDetailTab(mode) {
    const is3d = mode === "3d";
    detailTabDetails?.classList.toggle("active", !is3d);
    detailTab3d?.classList.toggle("active", is3d);
    if (detailPaneDetails) detailPaneDetails.style.display = is3d ? "none" : "block";
    if (detailPane3d) detailPane3d.style.display = is3d ? "block" : "none";
    if (is3d && activeDetailFile && loadedModal3dPath !== activeDetailFile.path) {
      loadedModal3dPath = activeDetailFile.path;
      requestAnimationFrame(() => {
        window.loadModalGcodePreview?.(activeDetailFile.path, activeDetailFile.sizeMb);
      });
    }
  }
  detailTabDetails?.addEventListener("click", () => setFileDetailTab("details"));
  detailTab3d?.addEventListener("click", () => setFileDetailTab("3d"));

  function fmtDur(sec) {
    const s = Math.round(Number(sec) || 0);
    if (s <= 0) return "";
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h > 0 ? `${h}h ${m}m` : (m > 0 ? `${m}m` : `${s}s`);
  }

  function materialsCompatible(slotMat, fileMat) {
    const norm = (s) => (s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const a = norm(slotMat), b = norm(fileMat);
    if (!a || !b) return true;
    if (a === b) return true;
    for (const base of ["PLA", "PETG", "ABS", "ASA", "TPU", "PA", "PC"]) {
      if (a.startsWith(base) && b.startsWith(base)) return true;
    }
    return false;
  }

  function populateDetailSlots(detectedSlot) {
    const mainSel = document.getElementById("slotSelect");
    if (!detailSlotWrap || !detailSlotSel) return;
    if (!window.HAS_SPOOLMAN || !mainSel || !mainSel.options.length) {
      detailSlotWrap.style.display = "none";
      return;
    }
    detailSlotWrap.style.display = "block";
    detailSlotSel.innerHTML = "";
    for (const opt of mainSel.options) {
      const o = document.createElement("option");
      o.value = opt.value;
      o.textContent = opt.textContent;
      o.dataset.material = opt.dataset.material || "";
      detailSlotSel.appendChild(o);
    }
    if (detectedSlot !== null && detectedSlot !== undefined && [...detailSlotSel.options].some(o => o.value === String(detectedSlot))) {
      detailSlotSel.value = String(detectedSlot);
    } else {
      detailSlotSel.value = mainSel.value;
    }
    updateDetailSlotHints();
  }

  function updateDetailSlotHints() {
    if (!activeDetailFile || !detailSlotSel || !detailSlotHint || !detailMatWarn) return;
    const det = activeDetailFile.detectedSlot;
    const chosen = Number(detailSlotSel.value);
    const chosenOpt = detailSlotSel.options[detailSlotSel.selectedIndex];
    const slotMat = chosenOpt?.dataset?.material || "";
    const fileMat = activeDetailFile.materialType || "";

    const parts = [];
    if (det !== null && det !== undefined) {
      parts.push(window.t ? window.t("file_slot_detected", { slot: det + 1, idx: det }) : `Zapisany w G-code: Slot ${det + 1} (T${det}).`);
      if (chosen !== det) {
        parts.push(window.t ? window.t("file_slot_remap_note") : "Wybrano inny slot niż w pliku — zostanie utworzona kopia z nowym slotem.");
      }
    } else {
      parts.push(window.t ? window.t("file_slot_unknown") : "Nie wykryto slotu w G-code — użyje wybranego.");
    }
    detailSlotHint.textContent = parts.join(" ");

    if (fileMat && slotMat && !materialsCompatible(slotMat, fileMat)) {
      detailMatWarn.textContent = window.t
        ? window.t("file_slot_mismatch", { slotMat, fileMat })
        : `⚠ Materiał w wybranym slocie (${slotMat}) różni się od materiału w G-code (${fileMat}).`;
      detailMatWarn.style.display = "block";
    } else {
      detailMatWarn.style.display = "none";
      detailMatWarn.textContent = "";
    }
  }
  detailSlotSel?.addEventListener("change", updateDetailSlotHints);

  function startPrinterFilePrintFlow() {
    if (!activeDetailFile) return;
    const f = activeDetailFile;
    const useSlot = window.HAS_SPOOLMAN && detailSlotSel && detailSlotWrap && detailSlotWrap.style.display !== "none";
    const chosenSlot = useSlot ? detailSlotSel.value : null;
    const chosenSlotTxt = useSlot ? (detailSlotSel.options[detailSlotSel.selectedIndex]?.textContent || "") : "";

    detailModal?.classList.remove("open");
    filesModal?.classList.remove("open");

    const tr = (k, fb) => (window.t ? window.t(k) : fb);
    const lines = [`<b>${tr("summary_file", "Plik")}:</b> ${f.path}`];
    if (chosenSlotTxt) lines.push(`<b>${tr("summary_slot", "Slot")}:</b> ${chosenSlotTxt}`);
    if (f.materialLabel) lines.push(`<b>${tr("meta_material", "Materiał")}:</b> ${f.materialLabel}`);
    if (f.tempsLabel) lines.push(`<b>${tr("meta_temps", "Temperatury")}:</b> ${f.tempsLabel}`);
    if (f.durationLabel) lines.push(`<b>${tr("summary_time", "Czas")}:</b> ${f.durationLabel}`);
    if (detailMatWarn && detailMatWarn.style.display !== "none" && detailMatWarn.textContent) {
      lines.push(`<span style="color:#fbbf24;">${detailMatWarn.textContent}</span>`);
    }
    const summaryHtml = lines.join("<br>");

    const openConfirm = () => {
      if (window.openPrintConfirmModal) {
        window.openPrintConfirmModal(summaryHtml, async () => {
          window.setStatus?.("info", "status_action_running");
          try {
            const fd = new FormData();
            fd.append("filename", f.path);
            if (chosenSlot !== null && chosenSlot !== "") fd.append("slot", chosenSlot);
            const pr = await fetch("/api/printer/gcodes/print", { method: "POST", body: fd });
            const pd = await pr.json().catch(() => ({}));
            if (!pr.ok) throw new Error(pd.detail || pr.statusText);
            window.setStatus?.("ok", "status_sent_print", { file: pd.filename || f.path });
            pollPrinter();
          } catch (e) {
            window.setStatus?.("err", "status_control_error", { error: e.message });
          }
        });
      }
    };

    if (window.openPrePrintCameraCheck) {
      window.openPrePrintCameraCheck(openConfirm);
    } else {
      openConfirm();
    }
  }

  async function openFileDetail(path, sizeMb) {
    activeDetailFile = {
      path,
      sizeMb,
      detectedSlot: null,
      materialType: "",
      materialLabel: "",
      tempsLabel: "",
      durationLabel: "",
    };
    loadedModal3dPath = null;
    window.clearModalGcodePreview?.();
    setFileDetailTab("details");
    detailTitle.textContent = path;
    detailThumbWrap.style.display = "none";
    detailThumb.src = "";
    detailMeta.innerHTML = '<div style="grid-column:1/-1;color:#888;">...</div>';
    if (detailMatWarn) detailMatWarn.style.display = "none";
    populateDetailSlots(null);
    detailModal?.classList.add("open");

    try {
      const r = await fetch(`/api/printer/gcodes/metadata?filename=${encodeURIComponent(path)}`);
      const m = await r.json();
      if (!r.ok) throw new Error(m.detail || r.statusText);

      if (m.thumbnail_url) {
        detailThumb.onload = () => { detailThumbWrap.style.display = "block"; };
        detailThumb.onerror = () => { detailThumbWrap.style.display = "none"; };
        detailThumb.src = m.thumbnail_url;
      }

      const tr = (k, fb) => (window.t ? window.t(k) : fb);
      const rows = [];
      const dur = fmtDur(m.estimated_time);
      if (dur) rows.push([tr("meta_time", "Czas"), dur]);
      if (m.filament_weight_total) rows.push([tr("meta_weight", "Waga"), `${Number(m.filament_weight_total).toFixed(1)} g`]);
      else if (m.filament_total) rows.push([tr("meta_weight", "Waga"), `${(Number(m.filament_total) / 1000).toFixed(2)} m`]);
      const mat = [m.filament_type, m.filament_name].filter(Boolean).join(" · ");
      if (mat) rows.push([tr("meta_material", "Materiał"), mat]);
      if (m.layer_height) rows.push([tr("meta_layer", "Warstwa"), `${m.layer_height} mm`]);
      let tempsStr = "";
      if (m.first_layer_extr_temp || m.first_layer_bed_temp) {
        const tParts = [];
        if (m.first_layer_extr_temp) tParts.push(`🔥 ${Math.round(m.first_layer_extr_temp)}°`);
        if (m.first_layer_bed_temp) tParts.push(`🛏 ${Math.round(m.first_layer_bed_temp)}°`);
        if (m.chamber_temp) tParts.push(`🌡 ${Math.round(m.chamber_temp)}°`);
        tempsStr = tParts.join(" / ");
        rows.push([tr("meta_temps", "Temperatury"), tempsStr]);
      }
      if (m.object_height) rows.push([tr("meta_height", "Wysokość"), `${Number(m.object_height).toFixed(1)} mm`]);
      if (m.nozzle_diameter) rows.push([tr("meta_nozzle", "Dysza"), `${m.nozzle_diameter} mm`]);
      rows.push([tr("meta_size", "Rozmiar"), `${m.size_mb ?? sizeMb} MB`]);

      activeDetailFile.detectedSlot = m.detected_slot ?? null;
      activeDetailFile.materialType = m.filament_type || "";
      activeDetailFile.materialLabel = mat;
      activeDetailFile.tempsLabel = tempsStr;
      activeDetailFile.durationLabel = dur;

      detailMeta.innerHTML = "";
      for (const [k, v] of rows) {
        const cell = document.createElement("div");
        cell.style.cssText = "background:#141417;border:1px solid #2c2c2e;border-radius:8px;padding:6px 8px;min-width:0;";
        cell.innerHTML = `<div style="font-size:11px;color:#8e8e93;">${k}</div><div style="color:#eee;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${String(v).replaceAll('"', '&quot;')}">${v}</div>`;
        detailMeta.appendChild(cell);
      }
      populateDetailSlots(activeDetailFile.detectedSlot);
    } catch {
      detailMeta.innerHTML = `<div style="grid-column:1/-1;color:#aeaeb2;">${window.t ? window.t("file_no_meta") : "Brak metadanych w pliku G-code."}</div>`;
      populateDetailSlots(null);
    }
  }

  detailPrintBtn?.addEventListener("click", startPrinterFilePrintFlow);

  async function loadPrinterFiles() {
    if (!filesList) return;
    filesList.innerHTML = '<div style="color:#888;font-size:13px;">...</div>';
    try {
      const r = await fetch("/api/printer/gcodes");
      const d = await r.json();
      const arr = d.files || [];
      filesList.innerHTML = "";
      if (!arr.length) {
        filesList.innerHTML = `<div style="color:#888;font-size:13px;">${window.t ? window.t("files_empty") : "Brak plików G-code"}</div>`;
        return;
      }
      for (const f of arr) {
        const row = document.createElement("div");
        row.className = "queue-item";
        const info = document.createElement("div");
        info.className = "queue-item-info";
        info.style.cursor = "pointer";
        info.title = f.path;
        info.innerHTML = `<strong>${f.path}</strong><span class="queue-item-meta">${f.size_mb} MB</span>`;
        info.addEventListener("click", () => openFileDetail(f.path, f.size_mb));

        const acts = document.createElement("div");
        acts.className = "queue-item-actions";

        const pBtn = document.createElement("button");
        pBtn.type = "button";
        pBtn.className = "btn-danger";
        pBtn.style.cssText = "width:auto;margin:0;padding:4px 8px;font-size:12px;min-height:28px;";
        pBtn.textContent = window.t ? window.t("btn_print") : "Drukuj";
        pBtn.addEventListener("click", () => openFileDetail(f.path, f.size_mb));

        const dBtn = document.createElement("button");
        dBtn.type = "button";
        dBtn.className = "queue-del";
        dBtn.style.cssText = "width:28px;height:28px;";
        dBtn.textContent = "✕";
        dBtn.addEventListener("click", async () => {
          const msg = window.t ? window.t("files_confirm_del", { file: f.path }) : `Usunąć plik ${f.path}?`;
          if (!(await uiConfirm(msg, true))) return;
          const dr = await fetch(`/api/printer/gcodes?filename=${encodeURIComponent(f.path)}`, { method: "DELETE" });
          if (dr.ok) loadPrinterFiles();
        });

        acts.append(pBtn, dBtn);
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

  // --- Magazyn szpul (waga, sloty, archiwizacja) ---
  const invBtn = document.getElementById("manageSpoolsBtn");
  const invModal = document.getElementById("inventoryModal");
  const invList = document.getElementById("invList");
  if (invBtn && !window.HAS_SPOOLMAN) invBtn.style.display = "none";
  document.getElementById("invCloseBtn")?.addEventListener("click", () => invModal?.classList.remove("open"));
  invModal?.addEventListener("click", (e) => { if (e.target === invModal) invModal.classList.remove("open"); });

  async function loadInventory() {
    if (!invList) return;
    invList.innerHTML = '<div style="color:#888;font-size:13px;">...</div>';
    try {
      const r = await fetch("/api/spoolman/spools");
      const d = await r.json();
      const spools = d.spools || [];
      invList.innerHTML = "";
      for (const s of spools) {
        const card = document.createElement("div");
        card.style.cssText = "padding:8px 10px;background:#26262a;border:1px solid #3a3a3f;border-radius:10px;display:flex;flex-direction:column;gap:6px;";
        const top = document.createElement("div");
        top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
        const dot = s.color_hex ? `<span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#${s.color_hex};border:1px solid #555;margin-right:6px;vertical-align:middle;"></span>` : "";
        const loadedTxt = window.t ? window.t("slot_loaded_badge") : "Załadowany";
        const loadedBadge = s.loaded ? `<span style="font-size:11px;padding:2px 6px;border-radius:6px;background:#163020;color:#7ef2a6;border:1px solid #30d158;font-weight:700;">● ${loadedTxt}</span>` : "";
        const slotBadge = s.slot ? `<span style="font-size:11px;padding:2px 6px;border-radius:6px;background:#0a84ff;color:#fff;font-weight:700;">Slot ${s.slot}</span>` : "";
        const badges = (loadedBadge || slotBadge) ? `<div style="display:flex;gap:4px;flex-shrink:0;">${loadedBadge}${slotBadge}</div>` : "";
        top.innerHTML = `<div style="font-size:13px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${dot}<strong>${s.vendor ? s.vendor + " " : ""}${s.name}</strong> <span style="color:#aeaeb2;">(${s.material})</span></div>${badges}`;

        const controls = document.createElement("div");
        controls.style.cssText = "display:flex;align-items:center;gap:6px;flex-wrap:wrap;";

        const wInp = document.createElement("input");
        wInp.type = "number";
        wInp.min = "0";
        wInp.step = "1";
        wInp.value = String(s.remaining_weight);
        wInp.style.cssText = "width:76px;height:30px;margin:0;padding:2px 6px;font-size:12px;";

        const saveWBtn = document.createElement("button");
        saveWBtn.type = "button";
        saveWBtn.className = "btn-secondary";
        saveWBtn.style.cssText = "width:auto;height:30px;margin:0;padding:0 8px;font-size:12px;";
        saveWBtn.textContent = "g ✓";
        saveWBtn.addEventListener("click", async () => {
          const fd = new FormData();
          fd.append("remaining_weight", wInp.value);
          const pr = await fetch(`/api/spoolman/spools/${s.id}`, { method: "PATCH", body: fd });
          if (pr.ok) setStatus("ok", "status_spool_updated");
        });

        const slotPick = document.createElement("select");
        slotPick.style.cssText = "width:auto;height:30px;margin:0;padding:0 6px;font-size:12px;";
        slotPick.innerHTML = `<option value="">${window.t ? window.t("inv_no_slot") : "Poza boxem"}</option><option value="0">Slot 1</option><option value="1">Slot 2</option><option value="2">Slot 3</option><option value="3">Slot 4</option>`;
        if (s.slot) slotPick.value = String(s.slot - 1);
        slotPick.addEventListener("change", async () => {
          if (slotPick.value === "") {
            if (!s.slot) return;
            await fetch(`/api/slots/${s.slot - 1}/unassign`, { method: "POST" });
          } else {
            const fd = new FormData();
            fd.append("spool_id", String(s.id));
            fd.append("slot", slotPick.value);
            await fetch("/api/spoolman/spools/assign", { method: "POST", body: fd });
          }
          window.location.reload();
        });

        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "btn-secondary";
        archBtn.style.cssText = "width:auto;height:30px;margin:0;padding:0 8px;font-size:12px;color:#ffb4a9;";
        archBtn.textContent = window.t ? window.t("inv_archive") : "Zużyta";
        archBtn.addEventListener("click", async () => {
          const msg = window.t ? window.t("inv_confirm_archive", { name: s.name }) : `Oznaczyć szpulę "${s.name}" jako zużytą (archiwizuj)?`;
          if (!(await uiConfirm(msg, true))) return;
          const fd = new FormData();
          fd.append("archived", "true");
          const ar = await fetch(`/api/spoolman/spools/${s.id}`, { method: "PATCH", body: fd });
          if (ar.ok) window.location.reload();
        });

        controls.append(wInp, saveWBtn, slotPick, archBtn);
        card.append(top, controls);
        invList.appendChild(card);
      }
    } catch {
      invList.innerHTML = '<div style="color:#ff9c9c;font-size:13px;">Error</div>';
    }
  }
  invBtn?.addEventListener("click", () => {
    invModal?.classList.add("open");
    loadInventory();
  });

})();
