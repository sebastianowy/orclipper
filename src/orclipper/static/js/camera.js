(() => {
      const backdrop = document.getElementById("camBackdrop");
      const camImg = document.getElementById("camImg");
      const camMsg = document.getElementById("camMsg");
      const refreshBtn = document.getElementById("camRefreshBtn");
      const cancelBtn = document.getElementById("camCancelBtn");
      const confirmBtn = document.getElementById("camConfirmBtn");
      let pendingBtn = null;
      let bypass = false;

      function loadSnapshot() {
        camImg.style.display = "none";
        camMsg.style.display = "block";
        camMsg.textContent = window.t ? window.t("cam_loading") : "Ładowanie podglądu z kamery...";
        camImg.onload = () => { camMsg.style.display = "none"; camImg.style.display = "block"; };
        camImg.onerror = () => { camImg.style.display = "none"; camMsg.style.display = "block"; camMsg.textContent = window.t ? window.t("cam_no_image") : "Brak obrazu z kamery (możesz mimo to uruchomić druk)."; };
        camImg.src = "/camera-snapshot?t=" + Date.now();
      }

      document.addEventListener("click", (e) => {
        if (bypass) return;
        const btn = e.target.closest("#postSliceActions button");
        if (!btn) return;
        const txt = (btn.textContent || "").toLowerCase();
        if (!txt.includes("drukuj") && !btn.id.toLowerCase().includes("print")) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        pendingBtn = btn;
        backdrop.classList.add("open");
        loadSnapshot();
      }, true);

      refreshBtn.addEventListener("click", loadSnapshot);
      cancelBtn.addEventListener("click", () => { backdrop.classList.remove("open"); pendingBtn = null; });
      backdrop.addEventListener("click", (e) => { if (e.target === backdrop) { backdrop.classList.remove("open"); pendingBtn = null; } });
      confirmBtn.addEventListener("click", () => {
        backdrop.classList.remove("open");
        if (!pendingBtn) return;
        const target = pendingBtn;
        pendingBtn = null;
        bypass = true;
        target.click();
        bypass = false;
      });
    })();
