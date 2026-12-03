/* ORCLIPPER_SCAD_TOOLS */
(function() {
  const STORAGE_KEY = "orclipper_scad_history_v1";
  const MAX_ITEMS = 10;

  const ta = document.querySelector('textarea[name*="scad" i], textarea[id*="scad" i], textarea');
  if (!ta) return;

  function loadHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveHistory(items) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_ITEMS)));
    } catch {}
  }

  function recordCode(code) {
    const trimmed = (code || "").trim();
    if (!trimmed) return;
    const firstLine = trimmed.split(/\r?\n/).map(l => l.trim()).find(Boolean) || window.t("scad_code_fallback");
    const preview = firstLine.length > 48 ? firstLine.slice(0, 48) + "…" : firstLine;
    const now = new Date();
    const ts = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " " +
               now.toLocaleDateString([], { day: "2-digit", month: "2-digit" });

    const items = loadHistory().filter(it => it.code !== trimmed);
    items.unshift({ ts, preview, code: trimmed });
    saveHistory(items);
    renderHistory();
  }

  // Pasek narzędzi nad textarea
  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:0 0 6px 0;";

  const btnStyle = "width:auto;flex:0 0 auto;white-space:nowrap;padding:4px 8px;font-size:12px;cursor:pointer;";

  const pasteBtn = document.createElement("button");
  pasteBtn.type = "button";
  pasteBtn.textContent = window.t("scad_paste");
  pasteBtn.style.cssText = btnStyle;

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.textContent = window.t("scad_clear");
  clearBtn.style.cssText = btnStyle;

  const histSel = document.createElement("select");
  histSel.style.cssText = "flex:1 1 180px;min-width:0;padding:4px 6px;font-size:12px;";

  bar.append(pasteBtn, clearBtn, histSel);
  ta.parentElement.insertBefore(bar, ta);

  function renderHistory() {
    const items = loadHistory();
    histSel.innerHTML = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = items.length
      ? window.t("scad_history_count", {count: items.length, max: MAX_ITEMS})
      : window.t("scad_history_empty");
    histSel.appendChild(def);

    items.forEach((it, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = `${it.ts} — ${it.preview}`;
      histSel.appendChild(opt);
    });
  }

  pasteBtn.addEventListener("click", async () => {
    const orig = pasteBtn.textContent;
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      pasteBtn.textContent = window.t("scad_paste_http");
      ta.focus();
      setTimeout(() => { pasteBtn.textContent = orig; }, 2200);
      return;
    }
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        ta.value = txt;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        pasteBtn.textContent = window.t("scad_pasted");
      } else {
        pasteBtn.textContent = window.t("scad_clipboard_empty");
      }
    } catch {
      pasteBtn.textContent = window.t("scad_clipboard_denied");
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
    const items = loadHistory();
    const picked = items[Number(histSel.value)];
    if (picked) {
      ta.value = picked.code;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });

  // Zapis do historii przy wysłaniu formularza (cięciu)
  const form = ta.closest("form");
  if (form) {
    form.addEventListener("submit", () => recordCode(ta.value));
  }
  // Fallback gdyby cięcie szło przez fetch z przycisku bez natywnego submit
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const label = (btn.textContent || "").toLowerCase();
    if (label.includes("tnij") || label.includes("slice")) {
      recordCode(ta.value);
    }
  }, true);

  renderHistory();
  document.addEventListener("orclipper:i18n-changed", () => {
    pasteBtn.textContent = window.t("scad_paste");
    clearBtn.textContent = window.t("scad_clear");
    renderHistory();
  });
})();
