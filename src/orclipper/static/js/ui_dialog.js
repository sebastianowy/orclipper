(() => {
  const tr = (key, fallback) => (window.t ? window.t(key) : fallback);

  let queue = Promise.resolve();
  let active = null;

  function getEls() {
    return {
      modal: document.getElementById("uiDialogModal"),
      title: document.getElementById("uiDialogTitle"),
      msg: document.getElementById("uiDialogMsg"),
      input: document.getElementById("uiDialogInput"),
      cancelBtn: document.getElementById("uiDialogCancelBtn"),
      okBtn: document.getElementById("uiDialogOkBtn"),
    };
  }

  function finish(value) {
    if (!active) return;
    const { modal, resolve } = active;
    active = null;
    modal.classList.remove("open");
    resolve(value);
  }

  function openDialog(mode, message, opts = {}) {
    const run = () => new Promise((resolve) => {
      const els = getEls();
      if (!els.modal || !els.title || !els.msg || !els.input || !els.cancelBtn || !els.okBtn) {
        resolve(mode === "prompt" ? null : false);
        return;
      }

      const defaultTitle = mode === "alert"
        ? tr("dialog_alert_title", "Informacja")
        : mode === "prompt"
          ? tr("dialog_prompt_title", "Wprowadź wartość")
          : tr("dialog_confirm_title", "Potwierdzenie");

      els.title.textContent = opts.title || defaultTitle;
      els.msg.textContent = String(message ?? "");

      const isPrompt = mode === "prompt";
      const isAlert = mode === "alert";

      els.input.style.display = isPrompt ? "block" : "none";
      if (isPrompt) {
        els.input.value = String(opts.defaultValue ?? "");
        els.input.placeholder = String(opts.placeholder ?? "");
      }

      els.cancelBtn.style.display = isAlert ? "none" : "";
      els.cancelBtn.textContent = opts.cancelText || tr("btn_cancel", "Anuluj");

      els.okBtn.textContent = opts.okText || tr("btn_ok", "OK");
      els.okBtn.classList.remove("btn-primary", "btn-danger");
      els.okBtn.classList.add(opts.danger ? "btn-danger" : "btn-primary");

      active = { mode, modal: els.modal, input: els.input, cancelBtn: els.cancelBtn, resolve };
      els.modal.classList.add("open");

      requestAnimationFrame(() => {
        if (isPrompt) {
          els.input.focus();
          els.input.select();
        } else {
          els.okBtn.focus();
        }
      });
    });

    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next;
  }

  document.addEventListener("click", (e) => {
    if (!active) return;
    const els = getEls();
    if (e.target === els.okBtn) {
      finish(active.mode === "prompt" ? active.input.value : (active.mode === "alert" ? undefined : true));
    } else if (e.target === els.cancelBtn || e.target === els.modal) {
      finish(active.mode === "alert" ? undefined : (active.mode === "prompt" ? null : false));
    }
  });

  document.addEventListener("keydown", (e) => {
    if (!active) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      finish(active.mode === "alert" ? undefined : (active.mode === "prompt" ? null : false));
    } else if (e.key === "Enter") {
      if (active.mode === "prompt" || document.activeElement !== active.cancelBtn) {
        e.preventDefault();
        e.stopImmediatePropagation();
        finish(active.mode === "prompt" ? active.input.value : (active.mode === "alert" ? undefined : true));
      }
    }
  }, true);

  window.uiConfirm = (message, opts = {}) => openDialog("confirm", message, opts);
  window.uiAlert = (message, opts = {}) => openDialog("alert", message, opts);
  window.uiPrompt = (message, defaultValue = "", opts = {}) => openDialog("prompt", message, { ...opts, defaultValue });
})();
