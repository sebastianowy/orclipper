(() => {
  const pushBox = document.getElementById("pushSettingsBox");
  const toggleBtn = document.getElementById("pushToggleBtn");
  const testBtn = document.getElementById("pushTestBtn");
  const pruneBtn = document.getElementById("pushPruneBtn");
  const statusEl = document.getElementById("pushStatusText");
  const hintEl = document.getElementById("pushHintBox");
  const prefsBox = document.getElementById("pushPrefsBox");
  const prefEls = {
    print_status: document.getElementById("pushPrefPrintStatus"),
    print_progress: document.getElementById("pushPrefPrintProgress"),
    print_errors: document.getElementById("pushPrefPrintErrors"),
    slicing: document.getElementById("pushPrefSlicing"),
    disk: document.getElementById("pushPrefDisk"),
  };
  if (!toggleBtn || !statusEl) return;

  const tr = (key, fallback, vars) => {
    const val = window.t ? window.t(key, vars) : fallback;
    return (val && val !== key) ? val : fallback;
  };

  let serverStatus = null;
  let currentSub = null;
  let swReg = null;
  let currentPrefs = {
    print_status: true,
    print_progress: true,
    print_errors: true,
    slicing: true,
    disk: true,
  };

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const rawData = window.atob(base64);
    const out = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; i += 1) {
      out[i] = rawData.charCodeAt(i);
    }
    return out;
  }

  function isIOS() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  }

  function isStandalonePWA() {
    return window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true;
  }

  function setHint(text, isWarn = false) {
    if (!hintEl) return;
    if (!text) {
      hintEl.style.display = "none";
      hintEl.textContent = "";
      hintEl.classList.remove("warn");
      return;
    }
    hintEl.textContent = text;
    hintEl.classList.toggle("warn", isWarn);
    hintEl.style.display = "block";
  }

  function applyPrefsToUI() {
    Object.entries(prefEls).forEach(([key, el]) => {
      if (el) el.checked = currentPrefs[key] !== false;
    });
  }

  function readPrefsFromUI() {
    const out = {};
    Object.entries(prefEls).forEach(([key, el]) => {
      out[key] = el ? Boolean(el.checked) : true;
    });
    return out;
  }

  function updatePruneBtn(visible) {
    if (!pruneBtn) return;
    const total = Number(serverStatus?.subscriptions_count || 0);
    const others = Math.max(0, total - 1);
    if (!visible || others <= 0) {
      pruneBtn.style.display = "none";
      return;
    }
    pruneBtn.textContent = tr("push_prune_others", `Wyczyść inne urządzenia (${others})`, { count: others });
    pruneBtn.style.display = "inline-flex";
  }

  function setPrefsVisibility(visible) {
    if (!prefsBox) return;
    prefsBox.style.display = visible ? "flex" : "none";
    if (visible) applyPrefsToUI();
    updatePruneBtn(visible);
  }

  function renderUI() {
    const secure = window.isSecureContext;
    const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

    if (!secure) {
      statusEl.textContent = tr("push_status_https_req", "Requires HTTPS connection.");
      toggleBtn.disabled = true;
      toggleBtn.textContent = tr("push_enable", "Enable notifications");
      if (testBtn) testBtn.style.display = "none";
      setPrefsVisibility(false);
      setHint(tr("push_hint_https", "Open Orclipper over HTTPS to enable Web Push notifications."), true);
      return;
    }

    if (isIOS() && !isStandalonePWA()) {
      statusEl.textContent = tr("push_status_ios_pwa", "Add to Home Screen required on iOS.");
      toggleBtn.disabled = true;
      toggleBtn.textContent = tr("push_enable", "Enable notifications");
      if (testBtn) testBtn.style.display = "none";
      setPrefsVisibility(false);
      setHint(tr("push_hint_ios_pwa", "On iOS: tap Share → Add to Home Screen, then open Orclipper from the Home Screen icon to enable push notifications."), true);
      return;
    }

    if (!supported) {
      statusEl.textContent = tr("push_status_unsupported", "Not supported by this browser.");
      toggleBtn.disabled = true;
      if (testBtn) testBtn.style.display = "none";
      setPrefsVisibility(false);
      setHint("", false);
      return;
    }

    if (serverStatus && !serverStatus.available) {
      statusEl.textContent = tr("push_status_server_missing", "Server push library not installed (rebuild Docker image).");
      toggleBtn.disabled = true;
      if (testBtn) testBtn.style.display = "none";
      setPrefsVisibility(false);
      setHint("", false);
      return;
    }

    if (Notification.permission === "denied") {
      statusEl.textContent = tr("push_status_denied", "Blocked in browser settings.");
      toggleBtn.disabled = true;
      if (testBtn) testBtn.style.display = "none";
      setPrefsVisibility(false);
      setHint("", false);
      return;
    }

    setHint("", false);
    toggleBtn.disabled = false;

    if (currentSub) {
      statusEl.textContent = tr("push_status_enabled", "Active on this device.");
      toggleBtn.textContent = tr("push_disable", "Disable notifications");
      toggleBtn.classList.remove("btn-primary");
      toggleBtn.classList.add("btn-secondary");
      if (testBtn) testBtn.style.display = "inline-flex";
      setPrefsVisibility(true);
    } else {
      statusEl.textContent = tr("push_status_disabled", "Disabled on this device.");
      toggleBtn.textContent = tr("push_enable", "Enable notifications");
      toggleBtn.classList.remove("btn-secondary");
      toggleBtn.classList.add("btn-primary");
      if (testBtn) testBtn.style.display = "none";
      setPrefsVisibility(false);
    }
  }

  async function syncSubToServer(explicitPrefs = null) {
    if (!currentSub) return null;
    const body = {
      subscription: currentSub.toJSON(),
      lang: window.currentLang || document.documentElement.lang || "pl",
      ua: navigator.userAgent,
    };
    if (explicitPrefs) body.prefs = explicitPrefs;
    const res = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json().catch(() => ({}));
    if (data && typeof data.prefs === "object") {
      currentPrefs = { ...currentPrefs, ...data.prefs };
    }
    if (data && typeof data.subscriptions_count === "number" && serverStatus) {
      serverStatus.subscriptions_count = data.subscriptions_count;
    }
    return data;
  }

  async function syncSubLang() {
    if (!currentSub) return;
    try {
      await syncSubToServer(null);
    } catch {
      // Ignore transient sync error
    }
  }

  async function loadSubPrefs() {
    if (!currentSub) return;
    try {
      const r = await fetch("/api/push/prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: currentSub.endpoint }),
      });
      if (!r.ok) return;
      const d = await r.json();
      if (d && typeof d.prefs === "object") {
        currentPrefs = { ...currentPrefs, ...d.prefs };
      }
      if (d && d.found === false) {
        await syncSubToServer(currentPrefs).catch(() => {});
      }
      applyPrefsToUI();
    } catch {
      // Keep defaults on transient network error
    }
  }

  async function saveSubPrefs() {
    if (!currentSub) return;
    const prev = { ...currentPrefs };
    const next = readPrefsFromUI();
    currentPrefs = next;
    try {
      const r = await fetch("/api/push/prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: currentSub.endpoint, prefs: next }),
      });
      if (r.status === 404) {
        await syncSubToServer(next);
        setHint("", false);
        return;
      }
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d = await r.json().catch(() => ({}));
      if (d && typeof d.prefs === "object") {
        currentPrefs = { ...currentPrefs, ...d.prefs };
        applyPrefsToUI();
      }
      setHint("", false);
    } catch {
      currentPrefs = prev;
      applyPrefsToUI();
      setHint(tr("push_prefs_save_err", "Failed to save notification preferences."), true);
    }
  }

  Object.values(prefEls).forEach((el) => {
    el?.addEventListener("change", saveSubPrefs);
  });

  async function refreshPushState() {
    try {
      const r = await fetch("/api/push/status");
      if (r.ok) serverStatus = await r.json();
    } catch {
      serverStatus = null;
    }

    if (!serverStatus || serverStatus.enabled !== true) {
      if (pushBox) pushBox.style.display = "none";
      return;
    }
    if (pushBox) pushBox.style.display = "";

    if (window.isSecureContext && "serviceWorker" in navigator) {
      try {
        swReg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
        if (swReg.pushManager) {
          currentSub = await swReg.pushManager.getSubscription();
        }
      } catch {
        currentSub = null;
      }
    }
    if (currentSub) {
      await loadSubPrefs();
    }
    renderUI();
  }

  toggleBtn.addEventListener("click", async () => {
    toggleBtn.disabled = true;
    try {
      if (!serverStatus) await refreshPushState();
      if (!serverStatus?.available || !serverStatus?.vapid_public_key) {
        renderUI();
        return;
      }
      if (!swReg) {
        swReg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
      }
      await navigator.serviceWorker.ready;

      if (currentSub) {
        const ep = currentSub.endpoint;
        await currentSub.unsubscribe();
        await fetch("/api/push/unsubscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: ep }),
        });
        currentSub = null;
        renderUI();
        return;
      }

      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        renderUI();
        return;
      }

      const sub = await swReg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(serverStatus.vapid_public_key),
      });
      currentSub = sub;
      currentPrefs = {
        print_status: true,
        print_errors: true,
        slicing: true,
        disk: true,
      };
      await syncSubToServer(currentPrefs);
      renderUI();
    } catch (err) {
      currentSub = null;
      setHint(err?.message || "Push subscription failed.", true);
      toggleBtn.disabled = false;
    }
  });

  testBtn?.addEventListener("click", async () => {
    if (!currentSub) return;
    testBtn.disabled = true;
    setHint("", false);
    try {
      const r = await fetch("/api/push/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: currentSub.endpoint }),
      });
      if (r.ok) {
        setHint(tr("push_test_sent", "Test notification sent!"), false);
      } else {
        const d = await r.json().catch(() => ({}));
        setHint(d.detail || tr("push_test_failed", "Failed to deliver test notification."), true);
      }
    } catch {
      setHint(tr("push_test_failed", "Failed to deliver test notification."), true);
    } finally {
      testBtn.disabled = false;
    }
  });

  pruneBtn?.addEventListener("click", async () => {
    if (!currentSub) return;
    const total = Number(serverStatus?.subscriptions_count || 0);
    const others = Math.max(0, total - 1);
    const msg = tr(
      "push_prune_confirm",
      `Usunąć ${others} pozostałych subskrypcji push i zostawić tylko to urządzenie?`,
      { count: others }
    );
    if (window.uiConfirm && !(await window.uiConfirm(msg, { danger: true, okText: tr("btn_delete", "Usuń") }))) {
      return;
    }
    pruneBtn.disabled = true;
    setHint("", false);
    try {
      const r = await fetch("/api/push/prune", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keep_endpoint: currentSub.endpoint }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || `HTTP ${r.status}`);
      if (serverStatus) serverStatus.subscriptions_count = Number(d.subscriptions_count ?? 1);
      renderUI();
      setHint(tr("push_pruned_ok", `Usunięto stare subskrypcje: ${d.removed ?? 0}`, { removed: d.removed ?? 0 }), false);
    } catch {
      setHint(tr("push_prune_failed", "Nie udało się wyczyścić starych subskrypcji."), true);
    } finally {
      pruneBtn.disabled = false;
    }
  });

  document.getElementById("pToolsBtn")?.addEventListener("click", refreshPushState);
  document.addEventListener("orclipper:i18n-changed", () => {
    renderUI();
    syncSubLang();
  });

  refreshPushState();
})();
