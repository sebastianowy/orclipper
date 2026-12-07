(() => {
  const pushBox = document.getElementById("pushSettingsBox");
  const toggleBtn = document.getElementById("pushToggleBtn");
  const testBtn = document.getElementById("pushTestBtn");
  const statusEl = document.getElementById("pushStatusText");
  const hintEl = document.getElementById("pushHintBox");
  if (!toggleBtn || !statusEl) return;

  const tr = (key, fallback, vars) => (window.t ? window.t(key, vars) : fallback);

  let serverStatus = null;
  let currentSub = null;
  let swReg = null;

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

  function renderUI() {
    const secure = window.isSecureContext;
    const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

    if (!secure) {
      statusEl.textContent = tr("push_status_https_req", "Requires HTTPS connection.");
      toggleBtn.disabled = true;
      toggleBtn.textContent = tr("push_enable", "Enable notifications");
      if (testBtn) testBtn.style.display = "none";
      setHint(tr("push_hint_https", "Open Orclipper over HTTPS to enable Web Push notifications."), true);
      return;
    }

    if (isIOS() && !isStandalonePWA()) {
      statusEl.textContent = tr("push_status_ios_pwa", "Add to Home Screen required on iOS.");
      toggleBtn.disabled = true;
      toggleBtn.textContent = tr("push_enable", "Enable notifications");
      if (testBtn) testBtn.style.display = "none";
      setHint(tr("push_hint_ios_pwa", "On iOS: tap Share → Add to Home Screen, then open Orclipper from the Home Screen icon to enable push notifications."), true);
      return;
    }

    if (!supported) {
      statusEl.textContent = tr("push_status_unsupported", "Not supported by this browser.");
      toggleBtn.disabled = true;
      if (testBtn) testBtn.style.display = "none";
      setHint("", false);
      return;
    }

    if (serverStatus && !serverStatus.available) {
      statusEl.textContent = tr("push_status_server_missing", "Server push library not installed (rebuild Docker image).");
      toggleBtn.disabled = true;
      if (testBtn) testBtn.style.display = "none";
      setHint("", false);
      return;
    }

    if (Notification.permission === "denied") {
      statusEl.textContent = tr("push_status_denied", "Blocked in browser settings.");
      toggleBtn.disabled = true;
      if (testBtn) testBtn.style.display = "none";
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
    } else {
      statusEl.textContent = tr("push_status_disabled", "Disabled on this device.");
      toggleBtn.textContent = tr("push_enable", "Enable notifications");
      toggleBtn.classList.remove("btn-secondary");
      toggleBtn.classList.add("btn-primary");
      if (testBtn) testBtn.style.display = "none";
    }
  }

  async function syncSubLang() {
    if (!currentSub) return;
    try {
      await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscription: currentSub.toJSON(),
          lang: window.currentLang || document.documentElement.lang || "pl",
          ua: navigator.userAgent,
        }),
      });
    } catch {
      // Ignore transient sync error
    }
  }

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
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscription: sub.toJSON(),
          lang: window.currentLang || document.documentElement.lang || "pl",
          ua: navigator.userAgent,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      currentSub = sub;
      renderUI();
    } catch (err) {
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

  document.getElementById("pToolsBtn")?.addEventListener("click", refreshPushState);
  document.addEventListener("orclipper:i18n-changed", () => {
    renderUI();
    syncSubLang();
  });

  refreshPushState();
})();
