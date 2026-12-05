/* ORCLIPPER_SCAD_TOOLS */
(function() {
  let maxItems = 200;
  let historyItems = [];

  const ta = document.querySelector('textarea[name*="scad" i], textarea[id*="scad" i], textarea');
  if (!ta) return;
  const nameInput = document.getElementById("scadName") || document.querySelector('input[name="scad_name"]');
  const previewBtn = document.getElementById("previewScadBtn");

  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:0 0 6px 0;";

  const btnStyle = "width:auto;flex:0 0 auto;white-space:nowrap;padding:4px 8px;font-size:12px;cursor:pointer;";

  const pasteBtn = document.createElement("button");
  pasteBtn.type = "button";
  pasteBtn.textContent = window.t ? window.t("scad_paste") : "Wklej";
  pasteBtn.style.cssText = btnStyle;

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.textContent = window.t ? window.t("scad_clear") : "Wyczyść";
  clearBtn.style.cssText = btnStyle;

  const histSel = document.createElement("select");
  histSel.style.cssText = "flex:1 1 200px;min-width:0;padding:4px 6px;font-size:12px;";

  bar.append(pasteBtn, clearBtn, histSel);
  ta.parentElement.insertBefore(bar, ta);

  function renderHistory() {
    const prevVal = histSel.value;
    histSel.innerHTML = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = historyItems.length
      ? (window.t ? window.t("scad_history_count", { count: historyItems.length, max: maxItems }) : `Historia kodów SCAD (${historyItems.length}/${maxItems})`)
      : (window.t ? window.t("scad_history_empty") : "Historia kodów SCAD (pusta)");
    histSel.appendChild(def);

    historyItems.forEach((it, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      const label = (it.name || "").trim();
      opt.textContent = label ? `${label} (${it.ts})` : `${it.ts} — ${it.preview || "SCAD"}`;
      histSel.appendChild(opt);
    });
    if (prevVal !== "" && Number(prevVal) < historyItems.length) {
      histSel.value = prevVal;
    }
  }

  async function fetchHistory() {
    try {
      const r = await fetch("/api/scad/history");
      if (!r.ok) return;
      const d = await r.json();
      if (Array.isArray(d.items)) historyItems = d.items;
      if (d.max) maxItems = Number(d.max) || 200;
      renderHistory();
    } catch {}
  }

  async function recordCode(code, explicitName) {
    const trimmed = (code || "").trim();
    if (!trimmed) return;
    const rawName = ((explicitName !== undefined ? explicitName : nameInput?.value) || "").trim();
    try {
      const fd = new FormData();
      fd.append("name", rawName);
      fd.append("code", trimmed);
      const r = await fetch("/api/scad/history", { method: "POST", body: fd });
      if (!r.ok) return;
      const d = await r.json();
      if (Array.isArray(d.items)) {
        historyItems = d.items;
        if (d.max) maxItems = Number(d.max) || 200;
        renderHistory();
      }
    } catch {}
  }

  function highlightMissingName() {
    if (!nameInput) return;
    nameInput.focus();
    const prevBorder = nameInput.style.borderColor;
    nameInput.style.borderColor = "#ff453a";
    setTimeout(() => { nameInput.style.borderColor = prevBorder; }, 2200);
    if (window.setStatus) {
      window.setStatus("err", "scad_name_required");
    }
  }

  // Wymaganie nazwy przy kliknięciu "Podgląd 3D" (capture = odpala się przed slicer.js)
  if (previewBtn) {
    previewBtn.addEventListener("click", (e) => {
      const code = (ta.value || "").trim();
      const name = (nameInput?.value || "").trim();
      if (!name) {
        e.preventDefault();
        e.stopImmediatePropagation();
        highlightMissingName();
        return;
      }
      if (code) {
        recordCode(code, name);
      }
    }, true);
  }

  pasteBtn.addEventListener("click", async () => {
    const orig = pasteBtn.textContent;
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      pasteBtn.textContent = window.t ? window.t("scad_paste_http") : "Ctrl+V";
      ta.focus();
      setTimeout(() => { pasteBtn.textContent = orig; }, 2200);
      return;
    }
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        ta.value = txt;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        pasteBtn.textContent = window.t ? window.t("scad_pasted") : "Wklejono";
      } else {
        pasteBtn.textContent = window.t ? window.t("scad_clipboard_empty") : "Pusty schowek";
      }
    } catch {
      pasteBtn.textContent = window.t ? window.t("scad_clipboard_denied") : "Brak dostępu";
      ta.focus();
    } finally {
      setTimeout(() => { pasteBtn.textContent = orig; }, 1600);
    }
  });

  clearBtn.addEventListener("click", () => {
    ta.value = "";
    ta.dispatchEvent(new Event("input", { bubbles: true }));
    histSel.value = "";
    ta.focus();
  });

  histSel.addEventListener("change", () => {
    if (histSel.value === "") return;
    const picked = historyItems[Number(histSel.value)];
    if (picked) {
      ta.value = picked.code;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
      if (nameInput) {
        nameInput.value = picked.name || "";
        nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
  });

  const form = ta.closest("form");
  if (form) {
    form.addEventListener("submit", () => {
      const paneScad = document.getElementById("paneScad");
      if (paneScad && paneScad.classList.contains("active")) {
        recordCode(ta.value);
      }
    });
  }
  document.getElementById("addToPlateBtn")?.addEventListener("click", () => {
    const paneScad = document.getElementById("paneScad");
    if (paneScad && paneScad.classList.contains("active")) {
      recordCode(ta.value);
    }
  });

  renderHistory();
  fetchHistory();
  document.addEventListener("orclipper:i18n-changed", () => {
    pasteBtn.textContent = window.t ? window.t("scad_paste") : "Wklej";
    clearBtn.textContent = window.t ? window.t("scad_clear") : "Wyczyść";
    renderHistory();
  });
})();
