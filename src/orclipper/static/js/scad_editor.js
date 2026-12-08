(() => {
  const ta = document.getElementById("scadCode");
  const wrap = document.getElementById("scadEditorWrap");
  const cmHost = document.getElementById("scadCmHost");
  const paramsDetails = document.getElementById("scadParamsDetails");
  const paramsBadge = document.getElementById("scadParamsBadge");
  const paramsBody = document.getElementById("scadParamsBody");
  const paramsActions = document.getElementById("scadParamsActions");
  const paramsDirtyHint = document.getElementById("scadParamsDirtyHint");
  const paramsRefreshBtn = document.getElementById("scadParamsRefreshBtn");
  const paramsResetBtn = document.getElementById("scadParamsResetBtn");
  const previewBtn = document.getElementById("previewScadBtn");
  if (!ta || !wrap) return;

  const tr = (k, fb) => {
    const v = window.t ? window.t(k) : fb;
    return (v && v !== k) ? v : fb;
  };

  let cmView = null;
  let parsedParams = [];
  let initialSnapshot = new Map();
  let lastStructureKey = "";
  let paramsDirty = false;
  let parseTimer = null;
  let suppressExternalSync = false;

  const RESERVED_IDENT = new Set([
    "if", "else", "for", "let", "each", "intersection_for",
    "module", "function", "include", "use", "true", "false", "undef",
  ]);

  // -------------------------------------------------------------------------
  // OpenSCAD Customizer parameter parser & exact-range code writer
  // -------------------------------------------------------------------------
  function parseBracketSpec(commentText, baseType) {
    if (!commentText) return null;
    const m = commentText.match(/\[([^\]]+)\]/);
    if (!m) return null;
    const raw = m[1].trim();
    if (!raw) return null;

    // Numeric range: [min:max] or [min:step:max]
    if (baseType === "number" && !raw.includes(",") && raw.includes(":")) {
      const parts = raw.split(":").map((x) => x.trim());
      if (parts.length === 2 || parts.length === 3) {
        const nums = parts.map((x) => Number(x));
        if (nums.every((n) => Number.isFinite(n))) {
          const min = nums[0];
          const step = parts.length === 3 ? nums[1] : null;
          const max = parts.length === 3 ? nums[2] : nums[1];
          if (max > min && (step === null || step > 0)) {
            return { kind: "range", min, max, step };
          }
        }
      }
    }

    // Option list: [a, b, c] or [10:Small, 20:Large]
    if (raw.includes(",")) {
      const opts = raw.split(",").map((entry) => {
        const idx = entry.indexOf(":");
        if (idx !== -1) {
          return { value: entry.slice(0, idx).trim(), label: entry.slice(idx + 1).trim() };
        }
        const v = entry.trim();
        return { value: v, label: v };
      }).filter((o) => o.value !== "");
      if (opts.length >= 2) {
        return { kind: "select", options: opts };
      }
    }
    return null;
  }

  function inferNumberStep(rawNum) {
    const dot = rawNum.indexOf(".");
    if (dot === -1) return 1;
    const dec = rawNum.length - dot - 1;
    if (dec >= 2) return 0.05;
    return 0.1;
  }

  function parseScadParams(code) {
    const src = String(code || "");
    const lines = src.split("\n");
    const params = [];
    let offset = 0;
    let depth = 0;
    let inBlockComment = false;
    let currentGroup = "";
    let pendingDesc = "";

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const lineStart = offset;
      offset += line.length + 1;

      if (!inBlockComment && depth === 0) {
        const grpMatch = line.match(/^\s*\/\*\s*\[([^\]]+)\]\s*\*\/\s*$/);
        if (grpMatch) {
          currentGroup = grpMatch[1].trim();
          pendingDesc = "";
          continue;
        }

        const cmtMatch = line.match(/^\s*\/\/\s*(.+)$/);
        if (cmtMatch) {
          pendingDesc = cmtMatch[1].trim();
          continue;
        }

        if (!line.trim()) {
          pendingDesc = "";
          continue;
        }

        const assignMatch = line.match(/^([ \t]*)([a-zA-Z_$][a-zA-Z0-9_]*)[ \t]*=[ \t]*([^;\r\n]+?)[ \t]*;(?:[ \t]*\/\/(.*))?[ \t]*$/);
        if (assignMatch && currentGroup.toLowerCase() !== "hidden") {
          const name = assignMatch[2];
          const rawVal = assignMatch[3].trim();
          const trailingComment = (assignMatch[4] || "").trim();

          if (!RESERVED_IDENT.has(name)) {
            const eqPos = line.indexOf("=");
            const valRel = line.indexOf(rawVal, eqPos + 1);
            const valStart = lineStart + valRel;
            const valEnd = valStart + rawVal.length;

            let param = null;
            if (/^(true|false)$/.test(rawVal)) {
              param = {
                name,
                type: "bool",
                value: rawVal === "true",
                raw: rawVal,
              };
            } else if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) {
              const numVal = Number(rawVal);
              const spec = parseBracketSpec(trailingComment, "number");
              if (spec && spec.kind === "range") {
                param = {
                  name,
                  type: "range",
                  value: numVal,
                  raw: rawVal,
                  min: spec.min,
                  max: spec.max,
                  step: spec.step || inferNumberStep(rawVal),
                };
              } else if (spec && spec.kind === "select") {
                param = {
                  name,
                  type: "select",
                  valueType: "number",
                  value: rawVal,
                  raw: rawVal,
                  options: spec.options,
                };
              } else {
                param = {
                  name,
                  type: "number",
                  value: numVal,
                  raw: rawVal,
                  step: inferNumberStep(rawVal),
                };
              }
            } else if (/^"([^"\\\r\n]*)"$/.test(rawVal)) {
              const strVal = rawVal.slice(1, -1);
              const spec = parseBracketSpec(trailingComment, "string");
              if (spec && spec.kind === "select") {
                param = {
                  name,
                  type: "select",
                  valueType: "string",
                  value: strVal,
                  raw: rawVal,
                  options: spec.options.map((o) => ({
                    value: o.value.replace(/^"|"$/g, ""),
                    label: o.label.replace(/^"|"$/g, ""),
                  })),
                };
              } else {
                param = {
                  name,
                  type: "string",
                  value: strVal,
                  raw: rawVal,
                };
              }
            } else if (/^\[\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?){1,3}\s*\]$/.test(rawVal)) {
              const nums = rawVal.slice(1, -1).split(",").map((x) => x.trim());
              param = {
                name,
                type: "vector",
                values: nums.map((x) => Number(x)),
                steps: nums.map((x) => inferNumberStep(x)),
                raw: rawVal,
              };
            }

            if (param) {
              const hasSpec = param.type === "range" || param.type === "select";
              const inlineDesc = hasSpec
                ? trailingComment.replace(/\[[^\]]+\]/, "").trim().replace(/^[-–—:·|]\s*/, "").trim()
                : trailingComment;
              param.group = currentGroup;
              param.desc = inlineDesc || pendingDesc;
              param.valStart = valStart;
              param.valEnd = valEnd;
              params.push(param);
            }
          }
          pendingDesc = "";
        } else {
          pendingDesc = "";
        }
      }

      // Advance brace depth and block-comment state cleanly across this line
      let inStr = false;
      for (let c = 0; c < line.length; c += 1) {
        const ch = line[c];
        const nx = line[c + 1];
        if (inBlockComment) {
          if (ch === "*" && nx === "/") {
            inBlockComment = false;
            c += 1;
          }
          continue;
        }
        if (inStr) {
          if (ch === "\\") {
            c += 1;
          } else if (ch === '"') {
            inStr = false;
          }
          continue;
        }
        if (ch === "/" && nx === "/") break;
        if (ch === "/" && nx === "*") {
          inBlockComment = true;
          c += 1;
          continue;
        }
        if (ch === '"') {
          inStr = true;
          continue;
        }
        if (ch === "{") depth += 1;
        else if (ch === "}") depth = Math.max(0, depth - 1);
      }
    }
    return params;
  }

  function getEditorCode() {
    return cmView ? cmView.state.doc.toString() : ta.value;
  }

  function syncTextareaFromCm(code) {
    ta._orclipperCmSync = true;
    try {
      ta.value = code;
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    } finally {
      ta._orclipperCmSync = false;
    }
  }

  function replaceCodeSpan(from, to, insertText) {
    if (cmView) {
      cmView.dispatch({
        changes: { from, to, insert: insertText },
      });
    } else {
      const cur = ta.value;
      const next = cur.slice(0, from) + insertText + cur.slice(to);
      suppressExternalSync = true;
      try {
        ta.value = next;
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      } finally {
        suppressExternalSync = false;
      }
    }
  }

  function setDirtyState(dirty) {
    paramsDirty = Boolean(dirty);
    if (paramsDirtyHint) paramsDirtyHint.style.display = paramsDirty ? "block" : "none";
    if (paramsRefreshBtn) {
      paramsRefreshBtn.classList.toggle("btn-primary", paramsDirty);
      paramsRefreshBtn.classList.toggle("btn-secondary", !paramsDirty);
    }
    updateResetBtnState();
  }

  function updateResetBtnState() {
    if (!paramsResetBtn) return;
    let changed = false;
    for (const p of parsedParams) {
      const orig = initialSnapshot.get(p.name);
      if (orig !== undefined && orig !== p.raw) {
        changed = true;
        break;
      }
    }
    paramsResetBtn.disabled = !changed;
  }

  function applyParamChange(paramIdx, newRawLiteral) {
    const p = parsedParams[paramIdx];
    if (!p || p.raw === newRawLiteral) return;

    const code = getEditorCode();
    // Guard against stale offsets if document changed unexpectedly
    if (code.slice(p.valStart, p.valEnd) !== p.raw) {
      const fresh = parseScadParams(code);
      const found = fresh.find((x) => x.name === p.name);
      if (!found) return;
      p.valStart = found.valStart;
      p.valEnd = found.valEnd;
      p.raw = found.raw;
    }

    const delta = newRawLiteral.length - (p.valEnd - p.valStart);
    replaceCodeSpan(p.valStart, p.valEnd, newRawLiteral);
    p.raw = newRawLiteral;
    p.valEnd = p.valStart + newRawLiteral.length;
    for (let i = paramIdx + 1; i < parsedParams.length; i += 1) {
      parsedParams[i].valStart += delta;
      parsedParams[i].valEnd += delta;
    }
    setDirtyState(true);
  }

  function renderParamsPanel(resetBaseline = false) {
    if (!paramsBody || !paramsBadge) return;
    const code = getEditorCode();
    parsedParams = parseScadParams(code);

    if (resetBaseline) {
      initialSnapshot = new Map(parsedParams.map((p) => [p.name, p.raw]));
      setDirtyState(false);
    } else {
      for (const p of parsedParams) {
        if (!initialSnapshot.has(p.name)) initialSnapshot.set(p.name, p.raw);
      }
    }

    paramsBadge.textContent = String(parsedParams.length);
    paramsBadge.classList.toggle("active", parsedParams.length > 0);
    if (paramsActions) paramsActions.style.display = parsedParams.length > 0 ? "flex" : "none";

    const structKey = parsedParams.map((p) =>
      `${p.group}|${p.name}|${p.type}|${p.min ?? ""}|${p.max ?? ""}|${p.step ?? ""}|${p.desc}|${(p.options || []).map((o) => o.value).join(",")}`
    ).join(";");

    // Fast in-place value sync when parameter definitions didn't change
    if (structKey === lastStructureKey && parsedParams.length > 0) {
      parsedParams.forEach((p, idx) => {
        if (p.type === "bool") {
          const el = paramsBody.querySelector(`input[data-pidx="${idx}"][data-ptype="bool"]`);
          if (el && document.activeElement !== el) el.checked = p.value;
        } else if (p.type === "range") {
          const rEl = paramsBody.querySelector(`input[data-pidx="${idx}"][data-ptype="range"]`);
          const nEl = paramsBody.querySelector(`input[data-pidx="${idx}"][data-ptype="range-num"]`);
          if (rEl && document.activeElement !== rEl) rEl.value = String(p.value);
          if (nEl && document.activeElement !== nEl) nEl.value = String(p.value);
        } else if (p.type === "vector") {
          p.values.forEach((v, vi) => {
            const vEl = paramsBody.querySelector(`input[data-pidx="${idx}"][data-vidx="${vi}"]`);
            if (vEl && document.activeElement !== vEl) vEl.value = String(v);
          });
        } else {
          const el = paramsBody.querySelector(`[data-pidx="${idx}"]`);
          if (el && document.activeElement !== el) el.value = String(p.value);
        }
      });
      updateResetBtnState();
      return;
    }

    lastStructureKey = structKey;
    paramsBody.innerHTML = "";

    if (!parsedParams.length) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "scad-params-empty";
      emptyEl.textContent = tr(
        "scad_params_empty",
        "Dodaj zmienne liczbowe, tekstowe lub bool na górze kodu (np. grubosc = 2.0; // [1:0.2:5]), aby edytować je tutaj.",
      );
      paramsBody.appendChild(emptyEl);
      updateResetBtnState();
      return;
    }

    // Group parameters preserving declaration order
    const groups = [];
    const groupMap = new Map();
    const hasNamedGroups = parsedParams.some((p) => Boolean(p.group));
    parsedParams.forEach((p, idx) => {
      const gName = p.group || (hasNamedGroups ? tr("scad_params_general", "Ogólne") : "");
      if (!groupMap.has(gName)) {
        const list = [];
        groupMap.set(gName, list);
        groups.push({ name: gName, items: list });
      }
      groupMap.get(gName).push({ param: p, idx });
    });

    groups.forEach((grp) => {
      if (grp.name) {
        const gh = document.createElement("div");
        gh.className = "scad-param-group";
        gh.textContent = grp.name;
        paramsBody.appendChild(gh);
      }
      const grid = document.createElement("div");
      grid.className = "scad-params-grid";

      grp.items.forEach(({ param: p, idx }) => {
        const card = document.createElement("div");
        card.className = "scad-param-field" + (p.type === "range" || p.type === "vector" ? " scad-param-wide" : "");

        const labelRow = document.createElement("div");
        labelRow.className = "scad-param-label-row";
        const lbl = document.createElement("span");
        lbl.className = "scad-param-name";
        lbl.textContent = p.name;
        labelRow.appendChild(lbl);
        card.appendChild(labelRow);

        if (p.type === "bool") {
          const chkWrap = document.createElement("label");
          chkWrap.className = "scad-param-bool";
          const inp = document.createElement("input");
          inp.type = "checkbox";
          inp.checked = p.value;
          inp.dataset.pidx = String(idx);
          inp.dataset.ptype = "bool";
          const txt = document.createElement("span");
          txt.textContent = p.value ? "true" : "false";
          inp.addEventListener("change", () => {
            txt.textContent = inp.checked ? "true" : "false";
            applyParamChange(idx, inp.checked ? "true" : "false");
          });
          chkWrap.appendChild(inp);
          chkWrap.appendChild(txt);
          card.appendChild(chkWrap);
        } else if (p.type === "range") {
          const row = document.createElement("div");
          row.className = "scad-param-range-row";
          const rng = document.createElement("input");
          rng.type = "range";
          rng.min = String(p.min);
          rng.max = String(p.max);
          rng.step = String(p.step);
          rng.value = String(p.value);
          rng.dataset.pidx = String(idx);
          rng.dataset.ptype = "range";

          const num = document.createElement("input");
          num.type = "number";
          num.min = String(p.min);
          num.max = String(p.max);
          num.step = String(p.step);
          num.value = String(p.value);
          num.dataset.pidx = String(idx);
          num.dataset.ptype = "range-num";

          rng.addEventListener("input", () => {
            num.value = rng.value;
            applyParamChange(idx, rng.value);
          });
          num.addEventListener("input", () => {
            const v = num.value.trim();
            if (!/^-?\d+(?:\.\d+)?$/.test(v)) return;
            rng.value = v;
            applyParamChange(idx, v);
          });
          row.appendChild(rng);
          row.appendChild(num);
          card.appendChild(row);
        } else if (p.type === "number") {
          const num = document.createElement("input");
          num.type = "number";
          num.step = String(p.step);
          num.value = String(p.value);
          num.dataset.pidx = String(idx);
          num.addEventListener("input", () => {
            const v = num.value.trim();
            if (!/^-?\d+(?:\.\d+)?$/.test(v)) return;
            applyParamChange(idx, v);
          });
          card.appendChild(num);
        } else if (p.type === "select") {
          const sel = document.createElement("select");
          sel.dataset.pidx = String(idx);
          p.options.forEach((opt) => {
            const o = document.createElement("option");
            o.value = opt.value;
            o.textContent = opt.label;
            if (opt.value === String(p.value)) o.selected = true;
            sel.appendChild(o);
          });
          sel.addEventListener("change", () => {
            const rawLit = p.valueType === "string"
              ? `"${sel.value.replace(/["\\\r\n]/g, "")}"`
              : sel.value;
            applyParamChange(idx, rawLit);
          });
          card.appendChild(sel);
        } else if (p.type === "string") {
          const inp = document.createElement("input");
          inp.type = "text";
          inp.value = p.value;
          inp.dataset.pidx = String(idx);
          inp.addEventListener("input", () => {
            const clean = inp.value.replace(/["\\\r\n]/g, "");
            applyParamChange(idx, `"${clean}"`);
          });
          card.appendChild(inp);
        } else if (p.type === "vector") {
          const vecRow = document.createElement("div");
          vecRow.className = "scad-param-vec-row";
          const axes = ["X", "Y", "Z", "W"];
          const currentVals = [...p.values.map(String)];
          p.values.forEach((val, vi) => {
            const cell = document.createElement("label");
            cell.className = "scad-param-vec-cell";
            const ax = document.createElement("span");
            ax.textContent = axes[vi] || String(vi);
            const inp = document.createElement("input");
            inp.type = "number";
            inp.step = String(p.steps[vi] || 0.1);
            inp.value = String(val);
            inp.dataset.pidx = String(idx);
            inp.dataset.vidx = String(vi);
            inp.addEventListener("input", () => {
              const v = inp.value.trim();
              if (!/^-?\d+(?:\.\d+)?$/.test(v)) return;
              currentVals[vi] = v;
              applyParamChange(idx, `[${currentVals.join(", ")}]`);
            });
            cell.appendChild(ax);
            cell.appendChild(inp);
            vecRow.appendChild(cell);
          });
          card.appendChild(vecRow);
        }

        if (p.desc) {
          const help = document.createElement("small");
          help.className = "scad-param-desc";
          help.textContent = p.desc;
          card.appendChild(help);
        }

        grid.appendChild(card);
      });

      paramsBody.appendChild(grid);
    });

    updateResetBtnState();
  }

  function scheduleParamsSync(resetBaseline = false) {
    if (parseTimer) clearTimeout(parseTimer);
    parseTimer = setTimeout(() => renderParamsPanel(resetBaseline), resetBaseline ? 0 : 220);
  }

  // Manual 3D preview refresh button & Reset button
  paramsRefreshBtn?.addEventListener("click", () => {
    setDirtyState(false);
    previewBtn?.click();
  });

  previewBtn?.addEventListener("click", () => {
    setDirtyState(false);
  });

  paramsResetBtn?.addEventListener("click", () => {
    for (let i = parsedParams.length - 1; i >= 0; i -= 1) {
      const orig = initialSnapshot.get(parsedParams[i].name);
      if (orig !== undefined && orig !== parsedParams[i].raw) {
        applyParamChange(i, orig);
      }
    }
    lastStructureKey = "";
    renderParamsPanel(false);
    setDirtyState(true);
  });

  // Sync when code is changed externally (e.g. loading saved project) or in fallback textarea
  ta.addEventListener("orclipper:scad-external-set", (e) => {
    if (suppressExternalSync) return;
    const nextVal = String(e.detail?.value ?? ta.value ?? "");
    if (cmView && cmView.state.doc.toString() !== nextVal) {
      cmView.dispatch({
        changes: { from: 0, to: cmView.state.doc.length, insert: nextVal },
      });
    }
    lastStructureKey = "";
    scheduleParamsSync(true);
  });

  ta.addEventListener("input", () => {
    if (ta._orclipperCmSync) return;
    if (cmView && cmView.state.doc.toString() !== ta.value) {
      cmView.dispatch({
        changes: { from: 0, to: cmView.state.doc.length, insert: ta.value },
      });
    }
    scheduleParamsSync(false);
  });

  ta.addEventListener("focus", () => {
    if (cmView) cmView.focus();
  });

  ta.addEventListener("invalid", () => {
    if (cmView) cmView.focus();
  });

  const shortcutsHintEl = document.querySelector(".scad-shortcuts-hint");
  const isApplePlatform = /Mac|iPhone|iPad|iPod/i.test(
    navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || ""
  );

  function syncShortcutsHint() {
    if (!shortcutsHintEl) return;
    const key = isApplePlatform ? "scad_shortcuts_hint_mac" : "scad_shortcuts_hint";
    shortcutsHintEl.dataset.i18n = key;
    const fallback = isApplePlatform
      ? "Skróty: Ctrl+Space podpowiedzi · ⌥⇧↓ duplikuj linię · ⌘/ komentarz · ⌘F szukaj · ⌘Enter podgląd 3D"
      : "Skróty: Ctrl+Space podpowiedzi · Alt+Shift+↓ duplikuj linię · Ctrl+/ komentarz · Ctrl+F szukaj · Ctrl+Enter podgląd 3D";
    shortcutsHintEl.textContent = tr(key, fallback);
  }

  document.addEventListener("orclipper:i18n-changed", () => {
    syncShortcutsHint();
    lastStructureKey = "";
    renderParamsPanel(false);
  });

  // Initial parameter render & platform-aware shortcut hint
  syncShortcutsHint();
  renderParamsPanel(true);

  // -------------------------------------------------------------------------
  // CodeMirror 6 progressive enhancement (dynamic import -> clean fallback)
  // -------------------------------------------------------------------------
  async function bootCodeMirror() {
    if (!cmHost) return;
    try {
      const [
        cmState,
        cmViewMod,
        cmCommands,
        cmLanguage,
        cmAutocomplete,
        cmSearch,
        lezerHighlight,
      ] = await Promise.all([
        import("@codemirror/state"),
        import("@codemirror/view"),
        import("@codemirror/commands"),
        import("@codemirror/language"),
        import("@codemirror/autocomplete"),
        import("@codemirror/search"),
        import("@lezer/highlight"),
      ]);

      const { EditorState, Prec } = cmState;
      const {
        EditorView,
        keymap,
        lineNumbers,
        highlightActiveLine,
        highlightActiveLineGutter,
        drawSelection,
        dropCursor,
        highlightSpecialChars,
        placeholder,
      } = cmViewMod;
      const {
        defaultKeymap,
        history,
        historyKeymap,
        indentWithTab,
        copyLineDown,
        copyLineUp,
        moveLineDown,
        moveLineUp,
        deleteLine,
        toggleComment,
      } = cmCommands;
      const {
        StreamLanguage,
        HighlightStyle,
        syntaxHighlighting,
        bracketMatching,
        indentOnInput,
        foldGutter,
        foldKeymap,
        indentUnit,
      } = cmLanguage;
      const {
        autocompletion,
        completionKeymap,
        closeBrackets,
        closeBracketsKeymap,
        snippetCompletion,
      } = cmAutocomplete;
      const { searchKeymap, highlightSelectionMatches } = cmSearch;
      const { tags } = lezerHighlight;

      // OpenSCAD syntax tokenizer
      const SCAD_KEYWORDS = new Set([
        "module", "function", "if", "else", "for", "let", "each",
        "intersection_for", "include", "use", "assert", "echo",
      ]);
      const SCAD_BUILTINS = new Set([
        "cube", "sphere", "cylinder", "polyhedron", "circle", "square", "polygon",
        "text", "linear_extrude", "rotate_extrude", "translate", "rotate", "scale",
        "resize", "mirror", "multmatrix", "color", "offset", "hull", "minkowski",
        "union", "difference", "intersection", "render", "projection", "surface",
        "import", "children", "sin", "cos", "tan", "asin", "acos", "atan", "atan2",
        "abs", "sign", "rands", "min", "max", "round", "ceil", "floor", "pow",
        "sqrt", "exp", "ln", "log", "len", "concat", "lookup", "str", "chr", "ord",
        "search", "version", "version_num", "norm", "cross", "is_undef", "is_bool",
        "is_num", "is_string", "is_list", "is_function",
      ]);

      const openscadLang = StreamLanguage.define({
        name: "openscad",
        startState() {
          return { inComment: false };
        },
        token(stream, state) {
          if (state.inComment) {
            if (stream.skipTo("*/")) {
              stream.next();
              stream.next();
              state.inComment = false;
            } else {
              stream.skipToEnd();
            }
            return "comment";
          }
          if (stream.eatSpace()) return null;
          if (stream.match("//")) {
            stream.skipToEnd();
            return "comment";
          }
          if (stream.match("/*")) {
            state.inComment = true;
            return "comment";
          }
          if (stream.match(/^"(?:\\.|[^"\\])*"/)) return "string";
          if (stream.match(/^\$[a-zA-Z_][a-zA-Z0-9_]*/)) return "variable-2";
          if (stream.match(/^(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?/)) return "number";
          if (stream.match(/^[a-zA-Z_][a-zA-Z0-9_]*/)) {
            const w = stream.current();
            if (w === "true" || w === "false" || w === "undef" || w === "PI") return "atom";
            if (SCAD_KEYWORDS.has(w)) return "keyword";
            if (SCAD_BUILTINS.has(w)) return "builtin";
            return "variable";
          }
          if (stream.match(/^[{}()[\]]/)) return "bracket";
          if (stream.match(/^(?:==|!=|<=|>=|&&|\|\||[+\-*/%^=<>!?:])/)) return "operator";
          stream.next();
          return null;
        },
        languageData: {
          commentTokens: { line: "//", block: { open: "/*", close: "*/" } },
          closeBrackets: { brackets: ["(", "[", "{", '"'] },
        },
      });

      const openscadHighlight = HighlightStyle.define([
        { tag: tags.comment, color: "#7c7c85", fontStyle: "italic" },
        { tag: tags.keyword, color: "#c792ea", fontWeight: "600" },
        { tag: tags.standard(tags.variableName), color: "#64d2ff" },
        { tag: tags.special(tags.variableName), color: "#ff9f0a" },
        { tag: tags.atom, color: "#ff9f0a" },
        { tag: tags.number, color: "#ffd60a" },
        { tag: tags.string, color: "#30d158" },
        { tag: tags.operator, color: "#89ddff" },
        { tag: tags.bracket, color: "#aeaeb2" },
        { tag: tags.variableName, color: "#f2f2f7" },
      ]);

      // OpenSCAD snippets & dynamic symbol autocomplete
      const staticCompletions = [
        snippetCompletion("cube([${10}, ${10}, ${10}], center = ${false});", { label: "cube", type: "function", detail: "3D box" }),
        snippetCompletion("cylinder(h = ${10}, d = ${10}, center = ${false}, $fn = ${48});", { label: "cylinder", type: "function", detail: "3D cylinder" }),
        snippetCompletion("cylinder(h = ${10}, d1 = ${12}, d2 = ${6}, $fn = ${48});", { label: "cylinder_cone", type: "function", detail: "3D cone" }),
        snippetCompletion("sphere(d = ${10}, $fn = ${48});", { label: "sphere", type: "function", detail: "3D sphere" }),
        snippetCompletion("circle(d = ${10}, $fn = ${48});", { label: "circle", type: "function", detail: "2D circle" }),
        snippetCompletion("square([${10}, ${10}], center = ${false});", { label: "square", type: "function", detail: "2D square" }),
        snippetCompletion("polygon(points = [[${0}, ${0}], [${10}, ${0}], [${5}, ${10}]]);", { label: "polygon", type: "function", detail: "2D polygon" }),
        snippetCompletion('text("${text}", size = ${10}, halign = "center", valign = "center");', { label: "text", type: "function", detail: "2D text" }),
        snippetCompletion("translate([${0}, ${0}, ${0}]) {\n  ${}\n}", { label: "translate", type: "function", detail: "Move [x, y, z]" }),
        snippetCompletion("rotate([${0}, ${0}, ${90}]) {\n  ${}\n}", { label: "rotate", type: "function", detail: "Rotate [x, y, z]" }),
        snippetCompletion("scale([${1}, ${1}, ${1}]) {\n  ${}\n}", { label: "scale", type: "function", detail: "Scale [x, y, z]" }),
        snippetCompletion("mirror([${1}, ${0}, ${0}]) {\n  ${}\n}", { label: "mirror", type: "function", detail: "Mirror plane" }),
        snippetCompletion("linear_extrude(height = ${5}) {\n  ${}\n}", { label: "linear_extrude", type: "function", detail: "2D → 3D extrude" }),
        snippetCompletion("rotate_extrude(angle = ${360}, $fn = ${64}) {\n  ${}\n}", { label: "rotate_extrude", type: "function", detail: "2D → 3D lathe" }),
        snippetCompletion("offset(r = ${1}) {\n  ${}\n}", { label: "offset", type: "function", detail: "2D fillet / offset" }),
        snippetCompletion("difference() {\n  ${}\n}", { label: "difference", type: "keyword", detail: "Boolean subtract" }),
        snippetCompletion("union() {\n  ${}\n}", { label: "union", type: "keyword", detail: "Boolean union" }),
        snippetCompletion("intersection() {\n  ${}\n}", { label: "intersection", type: "keyword", detail: "Boolean intersect" }),
        snippetCompletion("hull() {\n  ${}\n}", { label: "hull", type: "keyword", detail: "Convex hull" }),
        snippetCompletion("minkowski() {\n  ${}\n}", { label: "minkowski", type: "keyword", detail: "Minkowski sum" }),
        snippetCompletion("for (i = [${0}:${1}:${5}]) {\n  ${}\n}", { label: "for", type: "keyword", detail: "Loop" }),
        snippetCompletion("module ${name}(${arg = 10}) {\n  ${}\n}", { label: "module", type: "keyword", detail: "Define module" }),
        snippetCompletion("function ${name}(${x}) = ${x};", { label: "function", type: "keyword", detail: "Define function" }),
        snippetCompletion('color("${red}") {\n  ${}\n}', { label: "color", type: "function", detail: "Preview color" }),
        snippetCompletion("projection(cut = ${false}) {\n  ${}\n}", { label: "projection", type: "function", detail: "3D → 2D slice" }),
        snippetCompletion("render() {\n  ${}\n}", { label: "render", type: "function", detail: "Force CGAL render" }),
        snippetCompletion('import("${file.stl}");', { label: "import", type: "function", detail: "Import STL/DXF/SVG" }),
        snippetCompletion("echo(${value});", { label: "echo", type: "keyword", detail: "Debug print" }),
        { label: "$fn", type: "variable", detail: "Fragments count", apply: "$fn = " },
        { label: "$fa", type: "variable", detail: "Min fragment angle", apply: "$fa = " },
        { label: "$fs", type: "variable", detail: "Min fragment size", apply: "$fs = " },
        { label: "center = true", type: "property", detail: "Center primitive" },
        { label: "true", type: "keyword" },
        { label: "false", type: "keyword" },
        { label: "undef", type: "keyword" },
        { label: "PI", type: "constant" },
      ];

      function openscadCompletions(context) {
        const word = context.matchBefore(/[$a-zA-Z_][a-zA-Z0-9_]*/);
        if (!word || (word.from === word.to && !context.explicit)) return null;

        const docText = context.state.doc.toString();
        const dynamic = [];
        const seen = new Set(staticCompletions.map((c) => c.label));

        // Variables declared in current script
        for (const m of docText.matchAll(/(?:^|\n)[ \t]*([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*=/g)) {
          const name = m[1];
          if (!seen.has(name) && !RESERVED_IDENT.has(name)) {
            seen.add(name);
            dynamic.push({ label: name, type: "variable", detail: "var" });
          }
        }
        // User-defined modules and functions
        for (const m of docText.matchAll(/\b(module|function)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(([^)]*)\)/g)) {
          const kind = m[1];
          const name = m[2];
          if (!seen.has(name)) {
            seen.add(name);
            dynamic.push({
              label: name,
              type: "function",
              detail: `${kind}(${m[3].trim()})`,
              apply: `${name}()`,
            });
          }
        }

        return {
          from: word.from,
          options: [...dynamic, ...staticCompletions],
          validFor: /^[$a-zA-Z_][a-zA-Z0-9_]*$/,
        };
      }

      // VS Code-style keybindings
      const vsCodeKeymap = Prec.high(keymap.of([
        { key: "Alt-Shift-ArrowDown", run: copyLineDown },
        { key: "Alt-Shift-ArrowUp", run: copyLineUp },
        { key: "Alt-ArrowDown", run: moveLineDown },
        { key: "Alt-ArrowUp", run: moveLineUp },
        { key: "Mod-Shift-k", run: deleteLine },
        { key: "Mod-/", run: toggleComment },
        {
          key: "Mod-x",
          run(view) {
            const sel = view.state.selection.main;
            if (!sel.empty) return false;
            const line = view.state.doc.lineAt(sel.head);
            const hasNext = line.number < view.state.doc.lines;
            const text = view.state.doc.sliceString(line.from, line.to) + "\n";
            navigator.clipboard?.writeText(text).catch(() => {});
            const delFrom = (!hasNext && line.from > 0) ? line.from - 1 : line.from;
            const delTo = hasNext ? line.to + 1 : line.to;
            view.dispatch({
              changes: { from: delFrom, to: delTo, insert: "" },
              selection: { anchor: Math.max(0, Math.min(delFrom, view.state.doc.length - (delTo - delFrom))) },
              scrollIntoView: true,
            });
            return true;
          },
        },
        {
          key: "Mod-c",
          run(view) {
            const sel = view.state.selection.main;
            if (!sel.empty) return false;
            const line = view.state.doc.lineAt(sel.head);
            const text = view.state.doc.sliceString(line.from, line.to) + "\n";
            navigator.clipboard?.writeText(text).catch(() => {});
            return true;
          },
        },
        {
          key: "Mod-Enter",
          run() {
            setDirtyState(false);
            previewBtn?.click();
            return true;
          },
        },
        indentWithTab,
      ]));

      const darkTheme = EditorView.theme({
        "&": {
          height: "100%",
          backgroundColor: "#141417",
          color: "#f2f2f7",
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
        },
        ".cm-scroller": {
          overflow: "auto",
          fontFamily: "inherit",
          lineHeight: "1.55",
        },
        ".cm-content": {
          padding: "10px 6px",
          caretColor: "#0a84ff",
        },
        ".cm-cursor, .cm-dropCursor": {
          borderLeftColor: "#0a84ff",
          borderLeftWidth: "2px",
        },
        "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
          backgroundColor: "rgba(10, 132, 255, 0.32)",
        },
        ".cm-activeLine": {
          backgroundColor: "rgba(255, 255, 255, 0.04)",
        },
        ".cm-gutters": {
          backgroundColor: "#18181d",
          color: "#6e6e78",
          borderRight: "1px solid #2b2b33",
          minWidth: "38px",
        },
        ".cm-activeLineGutter": {
          backgroundColor: "rgba(255, 255, 255, 0.06)",
          color: "#d1d1d6",
        },
        ".cm-foldGutter .cm-gutterElement": {
          padding: "0 4px",
        },
        ".cm-matchingBracket": {
          backgroundColor: "rgba(10, 132, 255, 0.28)",
          outline: "1px solid rgba(10, 132, 255, 0.65)",
        },
        ".cm-selectionMatch": {
          backgroundColor: "rgba(255, 214, 10, 0.18)",
        },
        ".cm-tooltip": {
          backgroundColor: "#1f1f27",
          border: "1px solid #3a3a46",
          borderRadius: "8px",
          color: "#f2f2f7",
          boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
        },
        ".cm-tooltip-autocomplete > ul > li": {
          padding: "4px 8px",
        },
        ".cm-tooltip-autocomplete > ul > li[aria-selected]": {
          backgroundColor: "#0a84ff",
          color: "#ffffff",
        },
        ".cm-panels": {
          backgroundColor: "#1b1b22",
          color: "#e5e5ea",
          borderTop: "1px solid #333",
        },
        ".cm-search input, .cm-search button": {
          backgroundColor: "#141417",
          color: "#f2f2f7",
          border: "1px solid #3a3a46",
          borderRadius: "6px",
          padding: "3px 7px",
        },
        ".cm-search button:hover": {
          backgroundColor: "#2c2c34",
        },
      }, { dark: true });

      const state = EditorState.create({
        doc: ta.value || "",
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightSpecialChars(),
          history(),
          foldGutter(),
          drawSelection(),
          dropCursor(),
          EditorState.allowMultipleSelections.of(true),
          indentOnInput(),
          indentUnit.of("  "),
          bracketMatching(),
          closeBrackets(),
          highlightActiveLine(),
          highlightSelectionMatches(),
          openscadLang,
          syntaxHighlighting(openscadHighlight),
          autocompletion({
            override: [openscadCompletions],
            activateOnTyping: true,
          }),
          placeholder("cube([20, 20, 10]);"),
          vsCodeKeymap,
          keymap.of([
            ...closeBracketsKeymap,
            ...defaultKeymap,
            ...searchKeymap,
            ...historyKeymap,
            ...foldKeymap,
            ...completionKeymap,
          ]),
          darkTheme,
          EditorView.updateListener.of((upd) => {
            if (!upd.docChanged) return;
            const nextCode = upd.state.doc.toString();
            syncTextareaFromCm(nextCode);
            scheduleParamsSync(false);
          }),
        ],
      });

      cmHost.innerHTML = "";
      cmView = new EditorView({ state, parent: cmHost });
      wrap.classList.add("cm-active");

      // Expose clean handle for other scripts / debugging
      window.orclipperScadEditor = {
        getValue: () => cmView.state.doc.toString(),
        setValue: (val) => {
          const s = String(val ?? "");
          cmView.dispatch({ changes: { from: 0, to: cmView.state.doc.length, insert: s } });
          lastStructureKey = "";
          renderParamsPanel(true);
        },
        focus: () => cmView.focus(),
        parseParams: () => parseScadParams(cmView.state.doc.toString()),
      };
    } catch (err) {
      // Graceful fallback to built-in textarea editor if CDN is unavailable
      console.warn("[orclipper] CodeMirror 6 unavailable, using fallback textarea:", err);
      wrap.classList.remove("cm-active");
    }
  }

  bootCodeMirror();
})();
