(function() {
  const qBtn = document.getElementById("pQueueBtn");
  const qBadge = document.getElementById("pQueueCount");
  const qModal = document.getElementById("queueModal");
  const qList = document.getElementById("printQueueList");
  const qMsg = document.getElementById("queueModalMsg");
  const qStartBtn = document.getElementById("queueStartNextBtn");
  let lastQueueItemsCount = 0;
  let qStartRunning = false;

  function syncQueueStartBtnState() {
    if (!qStartBtn) return;
    const isBusy = Boolean(window.orclipperPrinterBusy) || document.getElementById("pJobRow")?.style.display === "block";
    qStartBtn.disabled = qStartRunning || lastQueueItemsCount === 0 || isBusy;
    qStartBtn.title = isBusy
      ? (window.orclipperPrinterBusyReason || tr("queue_printer_busy", "Poczekaj na zakończenie bieżącego wydruku i wyjęcie modelu"))
      : "";
  }
  document.addEventListener("orclipper:printer-busy-changed", syncQueueStartBtnState);
  const qCloseBtn = document.getElementById("queueCloseBtn");

  const tr = (k, fb, vars) => (window.t ? window.t(k, vars) : fb);

  function showQMsg(kind, text) {
    if (!qMsg) return;
    if (!text) {
      qMsg.style.display = "none";
      qMsg.textContent = "";
      return;
    }
    qMsg.style.background = kind === "err" ? "rgba(239,68,68,0.16)" : (kind === "info" ? "rgba(10,132,255,0.16)" : "rgba(48,209,88,0.16)");
    qMsg.style.border = kind === "err" ? "1px solid rgba(239,68,68,0.45)" : (kind === "info" ? "1px solid rgba(10,132,255,0.45)" : "1px solid rgba(48,209,88,0.45)");
    qMsg.style.color = kind === "err" ? "#fca5a5" : (kind === "info" ? "#9cd0ff" : "#7ef2a6");
    qMsg.textContent = text;
    qMsg.style.display = "block";
  }

  function updateQueueBadge(count) {
    if (!qBadge) return;
    qBadge.textContent = String(count);
    qBadge.style.display = count > 0 ? "inline-flex" : "none";
  }

  function getSlotOptionsHtml(selectedSlot) {
    const mainSel = document.getElementById("slotSelect");
    const opts = [];
    for (let i = 0; i < 4; i++) {
      const mOpt = mainSel?.querySelector(`option[value="${i}"]`);
      const lbl = mOpt ? (mOpt.dataset.baseText || mOpt.textContent) : `Slot ${i + 1}`;
      const sel = selectedSlot === i ? " selected" : "";
      opts.push(`<option value="${i}"${sel}>${lbl}</option>`);
    }
    return opts.join("");
  }

  function fmtDiskBytes(bytes) {
    const b = Number(bytes);
    if (!Number.isFinite(b) || b < 0) return "";
    if (b < 1024) return `${Math.round(b)} B`;
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(b < 10 * 1024 ? 1 : 0)} KB`;
    if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function updateSummaryEl(el, totalBytes, key, fallbackLabel, extraVars = {}) {
    if (!el) return;
    const b = Number(totalBytes);
    if (!Number.isFinite(b) || b <= 0) {
      el.style.display = "none";
      el.textContent = "";
      return;
    }
    const sizeStr = fmtDiskBytes(b);
    el.textContent = `💾 ${window.t ? window.t(key, { size: sizeStr, ...extraVars }) : `${fallbackLabel}: ${sizeStr}`}`;
    el.style.display = "block";
  }

  async function refreshQueue(renderList = true) {
    try {
      const r = await fetch("/api/queue");
      if (!r.ok) return;
      const d = await r.json();
      const items = Array.isArray(d.items) ? d.items : [];
      updateQueueBadge(items.length);
      updateSummaryEl(
        document.getElementById("queueDiskSummary"),
        d.total_bytes,
        "disk_usage_queue",
        "Disk usage (queued G-code)",
      );
      lastQueueItemsCount = items.length;
      syncQueueStartBtnState();
      if (!renderList) {
        if (qList) {
          if (!items.length) {
            qList.innerHTML = `<div style="color:#8e8e93;font-size:13px;padding:10px 0;">${tr("queue_empty", "Kolejka wydruków jest pusta.")}</div>`;
          } else {
            // Re-number remaining visible queue cards in place without re-rendering
            [...qList.querySelectorAll(".pq-card .pq-title")].forEach((el, i) => {
              el.textContent = el.textContent.replace(/^#\d+\s+/, `#${i + 1} `);
            });
          }
        }
        return;
      }
      if (!qList) return;
      qList.innerHTML = "";

      if (!items.length) {
        qList.innerHTML = `<div style="color:#8e8e93;font-size:13px;padding:10px 0;">${tr("queue_empty", "Kolejka wydruków jest pusta.")}</div>`;
        return;
      }

      items.forEach((it, idx) => {
        const card = document.createElement("div");
        card.className = "pq-card";

        const head = document.createElement("div");
        head.className = "pq-head";
        head.innerHTML = `<div class="pq-title" title="${it.filename}">#${idx + 1} ${it.filename}</div><span style="font-size:11px;color:#8e8e93;flex-shrink:0;">${it.added_at || ""}</span>`;

        const metaParts = [];
        if (it.est_time) metaParts.push(`⏱ ${it.est_time}`);
        if (it.est_weight) metaParts.push(`⚖ ${it.est_weight}`);
        if (it.cost_text) metaParts.push(`💰 ${it.cost_text}`);
        if (typeof it.size_bytes === "number" && it.size_bytes > 0) metaParts.push(`💾 ${fmtDiskBytes(it.size_bytes)}`);
        const meta = document.createElement("div");
        meta.className = "pq-meta";
        meta.textContent = metaParts.join("  ·  ") || "G-code";

        const acts = document.createElement("div");
        acts.className = "pq-actions";

        if (window.HAS_SPOOLMAN) {
          const sel = document.createElement("select");
          sel.innerHTML = getSlotOptionsHtml(it.slot);
          sel.addEventListener("change", async () => {
            const fd = new FormData();
            fd.append("slot", sel.value);
            await fetch(`/api/queue/${encodeURIComponent(it.id)}`, { method: "PATCH", body: fd });
          });
          acts.appendChild(sel);
        }

        const upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.className = "pq-btn";
        upBtn.textContent = "↑";
        upBtn.disabled = idx === 0;
        upBtn.addEventListener("click", async () => {
          const fd = new FormData();
          fd.append("item_id", it.id);
          fd.append("direction", "up");
          await fetch("/api/queue/reorder", { method: "POST", body: fd });
          refreshQueue(true);
        });

        const dnBtn = document.createElement("button");
        dnBtn.type = "button";
        dnBtn.className = "pq-btn";
        dnBtn.textContent = "↓";
        dnBtn.disabled = idx === items.length - 1;
        dnBtn.addEventListener("click", async () => {
          const fd = new FormData();
          fd.append("item_id", it.id);
          fd.append("direction", "down");
          await fetch("/api/queue/reorder", { method: "POST", body: fd });
          refreshQueue(true);
        });

        acts.append(upBtn, dnBtn);

        if (it.editable && it.project_id) {
          const edBtn = document.createElement("button");
          edBtn.type = "button";
          edBtn.className = "pq-btn pq-btn-edit";
          edBtn.textContent = tr("btn_edit_project", "✎ Edytuj");
          edBtn.addEventListener("click", () => {
            qModal?.classList.remove("open");
            window.orclipperLoadProject?.(it.project_id, it.id);
          });
          acts.appendChild(edBtn);
        }

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "pq-btn pq-btn-del";
        delBtn.textContent = "✕";
        delBtn.addEventListener("click", async () => {
          const qMsg = window.t ? window.t("confirm_delete_queue", { file: it.filename || it.id }) : `Usunąć "${it.filename || it.id}" z kolejki?`;
          if (!(await window.uiConfirm(qMsg, { danger: true, okText: tr("btn_delete", "Usuń") }))) return;
          const dr = await fetch(`/api/queue/${encodeURIComponent(it.id)}`, { method: "DELETE" });
          if (dr.ok) {
            card.remove();
            refreshQueue(false);
          }
        });
        acts.appendChild(delBtn);

        card.append(head, meta, acts);
        qList.appendChild(card);
      });
    } catch {}
  }

  qStartBtn?.addEventListener("click", async () => {
    if (qStartBtn.disabled || qStartRunning || window.orclipperPrinterBusy) return;
    qStartRunning = true;
    showQMsg("info", tr("queue_starting", "Uruchamianie następnego wydruku (wymiana filamentu jeśli potrzebna)…"));
    syncQueueStartBtnState();
    try {
      const fetchFn = window._orclipperFetchPrint || fetch;
      const res = await fetchFn("/api/queue/start-next", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || data.status || `HTTP ${res.status}`);
      showQMsg("ok", tr("queue_started", "Wydruk został uruchomiony!"));
      await refreshQueue(true);
    } catch (e) {
      showQMsg("err", e.message || "Error");
    } finally {
      qStartRunning = false;
      syncQueueStartBtnState();
    }
  });

  qBtn?.addEventListener("click", () => {
    showQMsg("", "");
    qModal?.classList.add("open");
    refreshQueue(true);
  });
  qCloseBtn?.addEventListener("click", () => qModal?.classList.remove("open"));
  qModal?.addEventListener("click", (e) => { if (e.target === qModal) qModal.classList.remove("open"); });

  window.orclipperRefreshQueue = refreshQueue;
  refreshQueue(false);

  // --- Modal Zapisanych Projektów ---
  const pBtn = document.getElementById("pProjectsBtn");
  const pModal = document.getElementById("projectsModal");
  const pList = document.getElementById("projectsList");
  const pCloseBtn = document.getElementById("projectsCloseBtn");
  const pSortSel = document.getElementById("projectsSortSelect");
  if (pSortSel) {
    const saved = localStorage.getItem("orclipper_projects_sort");
    if (saved) pSortSel.value = saved;
    pSortSel.addEventListener("change", () => {
      localStorage.setItem("orclipper_projects_sort", pSortSel.value);
      refreshProjects();
    });
  }

  async function refreshProjects() {
    if (!pList) return;
    pList.innerHTML = '<div style="color:#8e8e93;font-size:13px;padding:8px 0;">...</div>';
    try {
      const r = await fetch("/api/projects");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json();
      const items = Array.isArray(d.items) ? [...d.items] : [];
      const sortMode = pSortSel?.value || "date_desc";
      if (sortMode === "size_desc") {
        items.sort((a, b) => (Number(b.size_bytes) || 0) - (Number(a.size_bytes) || 0));
      } else if (sortMode === "size_asc") {
        items.sort((a, b) => (Number(a.size_bytes) || 0) - (Number(b.size_bytes) || 0));
      } else if (sortMode === "name_asc") {
        items.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), undefined, { numeric: true, sensitivity: "base" }));
      } else if (sortMode === "date_asc") {
        items.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
      } else {
        items.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
      }
      updateSummaryEl(
        document.getElementById("projectsDiskSummary"),
        d.total_bytes,
        "disk_usage_projects",
        "Disk usage (deduplicated)",
      );
      pList.innerHTML = "";
      if (!items.length) {
        pList.innerHTML = `<div style="color:#8e8e93;font-size:13px;padding:10px 0;">${tr("projects_empty", "Brak zapisanych projektów.")}</div>`;
        return;
      }
      items.forEach((it) => {
        const card = document.createElement("div");
        card.className = "pq-card";

        const head = document.createElement("div");
        head.className = "pq-head";
        head.innerHTML = `<div class="pq-title" title="${it.name}">${it.name}</div><span style="font-size:11px;color:#8e8e93;flex-shrink:0;">${it.created_at || ""}</span>`;

        const tags = [];
        if (it.types?.length) tags.push(it.types.join("+").toUpperCase());
        if (it.items_count) tags.push(`${it.items_count}x`);
        if (it.slot !== null && it.slot !== undefined) tags.push(`Slot ${Number(it.slot) + 1}`);
        if (typeof it.size_bytes === "number" && it.size_bytes > 0) tags.push(`💾 ${fmtDiskBytes(it.size_bytes)}`);
        const meta = document.createElement("div");
        meta.className = "pq-meta";
        meta.textContent = tags.join("  ·  ");

        const acts = document.createElement("div");
        acts.className = "pq-actions";

        const loadBtn = document.createElement("button");
        loadBtn.type = "button";
        loadBtn.className = "pq-btn pq-btn-edit";
        loadBtn.style.flex = "1 1 auto";
        loadBtn.textContent = tr("btn_load_project", "📂 Wczytaj");
        loadBtn.addEventListener("click", () => {
          pModal?.classList.remove("open");
          window.orclipperLoadProject?.(it.id, null);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "pq-btn pq-btn-del";
        delBtn.textContent = "✕";
        delBtn.addEventListener("click", async () => {
          const msg = window.t
            ? window.t("confirm_delete_project", { name: it.name })
            : `Usunąć projekt "${it.name}"?`;
          if (!(await window.uiConfirm(msg, { danger: true, okText: tr("btn_delete", "Usuń") }))) return;
          const r = await fetch(`/api/projects/${encodeURIComponent(it.id)}`, { method: "DELETE" });
          if (r.ok) {
            card.remove();
            if (!pList.children.length) {
              pList.innerHTML = `<div style="color:#8e8e93;font-size:13px;padding:10px 0;">${tr("projects_empty", "Brak zapisanych projektów.")}</div>`;
              updateSummaryEl(document.getElementById("projectsDiskSummary"), 0, "disk_usage_projects", "Disk usage (deduplicated)");
            }
            refreshStorageStatus(true);
            fetch("/api/projects").then((res) => (res.ok ? res.json() : null)).then((pd) => {
              if (pd) updateSummaryEl(document.getElementById("projectsDiskSummary"), pd.total_bytes, "disk_usage_projects", "Disk usage (deduplicated)");
            }).catch(() => {});
          }
        });

        acts.append(loadBtn, delBtn);
        card.append(head, meta, acts);
        pList.appendChild(card);
      });
    } catch {
      pList.innerHTML = '<div style="color:#fca5a5;font-size:13px;">Error</div>';
    }
  }

  pBtn?.addEventListener("click", () => {
    pModal?.classList.add("open");
    refreshProjects();
  });
  pCloseBtn?.addEventListener("click", () => pModal?.classList.remove("open"));
  pModal?.addEventListener("click", (e) => { if (e.target === pModal) pModal.classList.remove("open"); });


  // --- Low disk space monitor (Orclipper host & printer) ---
  const diskBanner = document.getElementById("diskWarnBanner");

  function fmtFreeSpace(stats) {
    if (!stats) return "";
    const mb = Number(stats.free_mb || 0);
    return mb < 1024 ? `${Math.round(mb)} MB` : `${Number(stats.free_gb || 0).toFixed(2)} GB`;
  }

  async function refreshStorageStatus(force = false) {
    if (!diskBanner) return;
    try {
      const url = force ? "/api/system/storage?force=1" : "/api/system/storage";
      const r = await fetch(url);
      if (!r.ok) return;
      const d = await r.json();
      const lines = [];
      let hasCrit = false;

      const targets = [
        { key: "orclipper", stats: d.orclipper },
        { key: "printer", stats: d.printer },
      ];
      for (const item of targets) {
        const st = item.stats;
        if (!st || (st.level !== "warn" && st.level !== "crit")) continue;
        if (st.level === "crit") hasCrit = true;
        const tKey = `disk_${st.level}_${item.key}`;
        const freeStr = fmtFreeSpace(st);
        const pctStr = String(st.free_pct ?? 0);
        const totalStr = `${Number(st.total_gb || 0).toFixed(1)} GB`;
        const fallback = item.key === "printer"
          ? `Low disk space on printer: ${freeStr} free (${pctStr}% of ${totalStr}).`
          : `Low disk space on Orclipper host: ${freeStr} free (${pctStr}% of ${totalStr}).`;
        const msg = window.t
          ? window.t(tKey, { free: freeStr, pct: pctStr, total: totalStr })
          : fallback;
        lines.push(`${st.level === "crit" ? "⛔" : "⚠"} ${msg}`);
      }

      if (!lines.length) {
        diskBanner.style.display = "none";
        diskBanner.innerHTML = "";
        diskBanner.classList.remove("crit");
        return;
      }

      diskBanner.classList.toggle("crit", hasCrit);
      diskBanner.innerHTML = "";
      lines.forEach((ln) => {
        const row = document.createElement("div");
        row.textContent = ln;
        diskBanner.appendChild(row);
      });
      diskBanner.style.display = "flex";
    } catch {
      // Ignore transient network errors
    }
  }

  window.orclipperRefreshStorage = refreshStorageStatus;
  refreshStorageStatus(false);
  setInterval(() => refreshStorageStatus(false), 60000);

})();
