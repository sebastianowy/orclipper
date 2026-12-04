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
  let currentPrinterState = "offline";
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
      currentPrinterState = st;
      if (wasActive !== nowActive && document.getElementById("inventoryModal")?.classList.contains("open")) {
        if (typeof loadInventory === "function") loadInventory();
      }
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
      window.setStatus?.("err", "status_control_error", { error: e.message });
    }
  }

  pauseBtn?.addEventListener("click", () => sendControl("pause"));
  resumeBtn?.addEventListener("click", () => sendControl("resume"));
  cancelBtn?.addEventListener("click", () => sendControl("cancel", "printer_confirm_cancel"));
  estopBtn?.addEventListener("click", () => sendControl("estop", "printer_confirm_estop"));

  // --- Kamera na żywo w modalu ---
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
    window.setStatus?.("info", "status_action_running");
    try {
      const fd = new FormData();
      fd.append("action", action);
      fd.append("slot", slotVal);
      const r = await fetch("/api/printer/action", { method: "POST", body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || r.statusText);
      window.setStatus?.("ok", "status_action_done");
      pollPrinter();
      if (action === "load_slot" || action === "unload_slot") refreshLoadedFlags();
    } catch (e) {
      window.setStatus?.("err", "status_control_error", { error: e.message });
    }
  }
  document.getElementById("toolHomeBtn")?.addEventListener("click", () => runPrinterAction("home"));
  document.getElementById("toolZDownBtn")?.addEventListener("click", () => runPrinterAction("z_down"));
  document.getElementById("toolZUpBtn")?.addEventListener("click", () => runPrinterAction("z_up"));
  document.getElementById("toolLoadBtn")?.addEventListener("click", () => runPrinterAction("load_slot"));
  document.getElementById("toolUnloadBtn")?.addEventListener("click", () => runPrinterAction("unload_slot"));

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

  // --- Magazyn szpul (waga, pełna waga, cena, sloty, archiwizacja) ---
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

  async function loadInventory() {
    if (!invList) return;
    invList.innerHTML = '<div style="color:#888;font-size:13px;">...</div>';
    try {
      const r = await fetch("/api/spoolman/spools");
      const d = await r.json();
      const spools = d.spools || [];
      const isPrintActive = Boolean(d.printing) || currentPrinterState === "printing" || currentPrinterState === "paused";
      invList.innerHTML = "";
      const tr = (k, fb) => (window.t ? window.t(k) : fb);

      for (const s of spools) {
        const inUse = Boolean(s.in_use) || (isPrintActive && Boolean(s.loaded));
        const card = document.createElement("div");
        card.className = "inv-card";

        const top = document.createElement("div");
        top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;";
        const dot = s.color_hex ? `<span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:#${s.color_hex};border:1px solid #555;margin-right:6px;vertical-align:middle;"></span>` : "";
        const loadedTxt = tr("slot_loaded_badge", "Załadowany");
        const inUseTxt = tr("inv_in_use_badge", "W druku");
        const inUseBadge = inUse ? `<span class="inv-lock-badge">🔒 ${inUseTxt}</span>` : "";
        const loadedBadge = (!inUse && s.loaded) ? `<span style="font-size:11px;padding:2px 6px;border-radius:6px;background:#163020;color:#7ef2a6;border:1px solid #30d158;font-weight:700;">● ${loadedTxt}</span>` : "";
        const slotBadge = s.slot ? `<span style="font-size:11px;padding:2px 6px;border-radius:6px;background:#0a84ff;color:#fff;font-weight:700;">Slot ${s.slot}</span>` : "";
        const badges = (inUseBadge || loadedBadge || slotBadge) ? `<div style="display:flex;gap:4px;flex-shrink:0;">${inUseBadge}${loadedBadge}${slotBadge}</div>` : "";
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
            window.setStatus?.("ok", "status_spool_updated");
            window.loadPricing?.();
          } catch (e) {
            window.setStatus?.("err", "status_spool_save_error", { error: e.message });
          } finally {
            saveBtn.disabled = false;
          }
        });

        fields.append(remWrap, initWrap, priceWrap, saveBtn);

        const footer = document.createElement("div");
        footer.className = "inv-footer";

        const slotPick = document.createElement("select");
        slotPick.innerHTML = `<option value="">${tr("inv_no_slot", "Poza boxem")}</option><option value="0">Slot 1</option><option value="1">Slot 2</option><option value="2">Slot 3</option><option value="3">Slot 4</option>`;
        if (s.slot) slotPick.value = String(s.slot - 1);
        if (inUse) {
          slotPick.disabled = true;
          slotPick.title = tr("inv_locked_printing", "Edycja zablokowana — ta szpula jest teraz używana w trakcie druku");
        }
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
        archBtn.style.cssText = "width:auto;height:30px;margin:0;padding:0 10px;font-size:12px;color:#ffb4a9;";
        archBtn.textContent = tr("inv_archive", "Zużyta");
        if (inUse) {
          archBtn.disabled = true;
          archBtn.title = tr("inv_locked_printing", "Edycja zablokowana — ta szpula jest teraz używana w trakcie druku");
        }
        archBtn.addEventListener("click", async () => {
          const msg = window.t ? window.t("inv_confirm_archive", { name: s.name }) : `Oznaczyć szpulę "${s.name}" jako zużytą (archiwizuj)?`;
          if (!(await uiConfirm(msg, true))) return;
          const fd = new FormData();
          fd.append("archived", "true");
          const ar = await fetch(`/api/spoolman/spools/${s.id}`, { method: "PATCH", body: fd });
          if (ar.ok) window.location.reload();
        });

        footer.append(slotPick, archBtn);
        card.append(top, fields, footer);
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
