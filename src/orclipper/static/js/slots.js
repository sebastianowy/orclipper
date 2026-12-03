(function() {
  const slotSel = document.getElementById("slotSelect");
  const filSel = document.getElementById("filamentSelect");
  const warnEl = document.getElementById("filamentWarn");
  if (!slotSel || !filSel || !warnEl) return;

  function syncSlotFilament() {
    const opt = slotSel.options[slotSel.selectedIndex];
    if (!opt) return;
    const prof = (opt.dataset.profile || "").trim();
    const profStem = prof.replace(/\.json$/i, "");
    const mat = (opt.dataset.material || "").trim();
    const opts = Array.from(filSel.options);

    let match = null;
    if (prof) {
      match = opts.find(o => o.value === prof || o.value === profStem || o.text.trim() === profStem);
    }
    if (!match && mat) {
      const esc = mat.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const rx = new RegExp("(^|[^A-Z0-9+])" + esc.toUpperCase() + "($|[^A-Z0-9+])");
      match = opts.find(o => rx.test(o.text.toUpperCase()) || rx.test(o.value.toUpperCase()));
    }

    if (match) {
      filSel.value = match.value;
      warnEl.style.display = "none";
      warnEl.textContent = "";
      return;
    }

    if (mat) {
      warnEl.textContent = window.t ? window.t("filament_no_match", { material: mat }) : ("⚠ Brak dopasowanego profilu dla materiału " + mat + " — wybierz profil ręcznie.");
      warnEl.style.display = "block";
    } else {
      warnEl.style.display = "none";
      warnEl.textContent = "";
    }
  }

  const syncBtn = document.getElementById("syncBoxBtn");
  const hasSpoolman = slotSel.options.length > 0 && slotSel.options[0].dataset.spoolman === "1";
  if (syncBtn && !hasSpoolman) {
    syncBtn.style.display = "none";
  }

  const conflicts = Array.from(slotSel.options).map(o => (o.dataset.conflict || "").trim()).filter(Boolean);
  if (conflicts.length && slotSel.parentElement) {
    const slotWarn = document.createElement("div");
    slotWarn.id = "slotWarn";
    slotWarn.style.cssText = "margin-top:4px;font-size:12px;color:#fca5a5;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.45);border-radius:6px;padding:6px 8px;";
    slotWarn.textContent = "⚠ " + conflicts.join(" | ");
    slotSel.parentElement.insertAdjacentElement("afterend", slotWarn);
    if (syncBtn) {
      syncBtn.disabled = true;
      syncBtn.dataset.i18nTitle = "sync_slot_conflict";
      syncBtn.title = t("sync_slot_conflict");
      syncBtn.style.opacity = "0.5";
      syncBtn.style.cursor = "not-allowed";
    }
  }

  slotSel.addEventListener("change", syncSlotFilament);
  filSel.addEventListener("change", () => { warnEl.style.display = "none"; });
  syncSlotFilament();
})();

(function() {
  const btn = document.getElementById("syncBoxBtn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      const res = await fetch("/api/slots/sync-box", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || data.status || res.statusText);
      setStatus('ok', 'status_synced');
    } catch (err) {
      setStatus('err', 'status_sync_error');

      console.error("Sync Box error:", err);
    } finally {
      setTimeout(() => { btn.disabled = false; }, 2000);
    }
  });
})();
