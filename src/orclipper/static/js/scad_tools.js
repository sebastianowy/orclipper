/* ORCLIPPER_SCAD_TOOLS */
(function() {
  let maxItems = 200;
  let historyItems = [];

  const ta = document.getElementById("scadCode") || document.querySelector('textarea[name*="scad" i], textarea[id*="scad" i], textarea');
  if (!ta) return;
  const nameInput = document.getElementById("scadName") || document.querySelector('input[name="scad_name"]');
  const previewBtn = document.getElementById("previewScadBtn");
  const editorWrap = document.getElementById("scadEditorWrap");

  const tr = (key, fallback, vars) => {
    const val = window.t ? window.t(key, vars) : fallback;
    return (val && val !== key) ? val : fallback;
  };

  function getCode() {
    if (window.orclipperScadEditor && typeof window.orclipperScadEditor.getValue === "function") {
      return window.orclipperScadEditor.getValue();
    }
    return ta.value || "";
  }

  function setCode(val) {
    const next = String(val ?? "");
    if (window.orclipperScadEditor && typeof window.orclipperScadEditor.setValue === "function") {
      window.orclipperScadEditor.setValue(next);
    } else {
      ta.value = next;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  function focusEditor() {
    if (window.orclipperScadEditor && typeof window.orclipperScadEditor.focus === "function") {
      window.orclipperScadEditor.focus();
    } else {
      ta.focus();
    }
  }

  async function copyTextToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const tmp = document.createElement("textarea");
    tmp.value = text;
    tmp.setAttribute("readonly", "");
    tmp.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0;";
    document.body.appendChild(tmp);
    tmp.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } finally {
      tmp.remove();
    }
    return ok;
  }

  let bar = document.getElementById("scadToolbar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "scadToolbar";
    bar.className = "scad-toolbar";
    if (editorWrap && editorWrap.parentElement) {
      editorWrap.parentElement.insertBefore(bar, editorWrap);
    } else {
      ta.parentElement.insertBefore(bar, ta);
    }
  } else {
    bar.innerHTML = "";
  }

  const pasteBtn = document.createElement("button");
  pasteBtn.type = "button";
  pasteBtn.className = "btn-secondary scad-tool-btn";
  pasteBtn.textContent = tr("scad_paste", "Wklej");

  const copyBtn = document.createElement("button");
  copyBtn.type = "button";
  copyBtn.className = "btn-secondary scad-tool-btn";
  copyBtn.textContent = tr("scad_copy", "Kopiuj");

  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "btn-secondary scad-tool-btn";
  clearBtn.textContent = tr("scad_clear", "Wyczyść");

  const histSel = document.createElement("select");
  histSel.className = "scad-history-select";
  histSel.setAttribute("aria-label", tr("scad_history_label", "Historia kodów SCAD"));

  bar.append(pasteBtn, copyBtn, clearBtn, histSel);

  function renderHistory() {
    const prevVal = histSel.value;
    histSel.innerHTML = "";
    const def = document.createElement("option");
    def.value = "";
    def.textContent = historyItems.length
      ? tr("scad_history_count", `Historia kodów SCAD (${historyItems.length}/${maxItems})`, { count: historyItems.length, max: maxItems })
      : tr("scad_history_empty", "Historia kodów SCAD (pusta)");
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

  function flashButton(btn, tempText, ms = 1600) {
    const orig = btn.dataset.origLabel || btn.textContent;
    btn.dataset.origLabel = orig;
    btn.textContent = tempText;
    if (btn._flashTimer) clearTimeout(btn._flashTimer);
    btn._flashTimer = setTimeout(() => {
      btn.textContent = btn.dataset.origLabel || orig;
    }, ms);
  }

  // Require project name before clicking "Preview 3D" (capture = runs before slicer.js)
  if (previewBtn) {
    previewBtn.addEventListener("click", (e) => {
      const code = getCode().trim();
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
    if (!navigator.clipboard || !navigator.clipboard.readText) {
      flashButton(pasteBtn, tr("scad_paste_http", "Ctrl+V"), 2200);
      focusEditor();
      return;
    }
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        setCode(txt);
        focusEditor();
        flashButton(pasteBtn, tr("scad_pasted", "Wklejono"));
      } else {
        flashButton(pasteBtn, tr("scad_clipboard_empty", "Pusty schowek"));
      }
    } catch {
      flashButton(pasteBtn, tr("scad_clipboard_denied", "Brak dostępu"));
      focusEditor();
    }
  });

  copyBtn.addEventListener("click", async () => {
    const code = getCode();
    if (!code.trim()) {
      flashButton(copyBtn, tr("scad_copy_empty", "Brak kodu"));
      return;
    }
    try {
      const ok = await copyTextToClipboard(code);
      flashButton(copyBtn, ok ? tr("scad_copied", "Skopiowano") : tr("scad_clipboard_denied", "Brak dostępu"));
    } catch {
      flashButton(copyBtn, tr("scad_clipboard_denied", "Brak dostępu"));
    }
  });

  clearBtn.addEventListener("click", () => {
    setCode("");
    histSel.value = "";
    focusEditor();
  });

  histSel.addEventListener("change", () => {
    if (histSel.value === "") return;
    const picked = historyItems[Number(histSel.value)];
    if (picked) {
      setCode(picked.code);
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
        recordCode(getCode());
      }
    });
  }
  document.getElementById("addToPlateBtn")?.addEventListener("click", () => {
    const paneScad = document.getElementById("paneScad");
    if (paneScad && paneScad.classList.contains("active")) {
      recordCode(getCode());
    }
  });

  renderHistory();
  fetchHistory();
  document.addEventListener("orclipper:i18n-changed", () => {
    pasteBtn.dataset.origLabel = tr("scad_paste", "Wklej");
    copyBtn.dataset.origLabel = tr("scad_copy", "Kopiuj");
    clearBtn.dataset.origLabel = tr("scad_clear", "Wyczyść");
    pasteBtn.textContent = pasteBtn.dataset.origLabel;
    copyBtn.textContent = copyBtn.dataset.origLabel;
    clearBtn.textContent = clearBtn.dataset.origLabel;
    renderHistory();
  });
})();
