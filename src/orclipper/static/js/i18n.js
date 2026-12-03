(() => {
      document.querySelectorAll("a").forEach((a) => {
        const txt = (a.textContent || "").toLowerCase();
        const href = (a.getAttribute("href") || "").trim();
        if (!window.HAS_FLUIDD_LINK && (txt.includes("fluidd") || (href === "" && txt.includes("printer")))) {
          a.style.display = "none";
        }
        if (!window.HAS_SPOOLMAN_LINK && txt.includes("spoolman")) {
          a.style.display = "none";
        }
      });
      if (!window.HAS_SPOOLMAN) {
        document.querySelectorAll("label").forEach((lbl) => {
          if ((lbl.textContent || "").includes("Slot / MMU (Spoolman)")) {
            lbl.style.display = "none";
            if (lbl.nextElementSibling) lbl.nextElementSibling.style.display = "none";
          }
        });
        const slotEl = document.getElementById("slotSelect") || document.getElementById("slots");
        if (slotEl) slotEl.style.display = "none";
      }
    })();
  
    let supportedLangs = [];
    let currentDict = {};

    function detectLang() {
      const saved = localStorage.getItem('orclipper_lang');
      if (saved && supportedLangs.includes(saved)) return saved;
      const langs = navigator.languages?.length ? navigator.languages : [navigator.language || 'en'];
      for (const l of langs) {
        const code = l.toLowerCase().slice(0, 2);
        if (supportedLangs.includes(code)) return code;
      }
      return supportedLangs.includes('en') ? 'en' : (supportedLangs[0] || 'en');
    }

    function t(key, vars) {
      let val = currentDict[key] ?? key;
      if (vars) for (const [k, v] of Object.entries(vars)) val = val.replaceAll('{' + k + '}', String(v));
      return val;
    }
    window.t = t;

    async function setLang(lang) {
      if (!supportedLangs.includes(lang)) {
        lang = supportedLangs.includes('en') ? 'en' : supportedLangs[0];
      }
      if (!lang) return;
      const res = await fetch(`/locales/${lang}.json`);
      if (!res.ok) return;
      currentDict = await res.json();
      localStorage.setItem('orclipper_lang', lang);
      document.documentElement.lang = lang;
      document.querySelectorAll('[data-i18n]').forEach(el => {
        el.textContent = t(el.dataset.i18n);
      });
      document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        el.placeholder = t(el.dataset.i18nPlaceholder);
      });
      document.querySelectorAll('[data-i18n-title]').forEach(el => {
        el.title = t(el.dataset.i18nTitle);
      });
      document.dispatchEvent(new CustomEvent('orclipper:i18n-changed'));
      const ovEl = document.getElementById('overhangHint'); if (ovEl && ovEl.dataset.area) ovEl.textContent = t('overhang_hint', { area: ovEl.dataset.area });
      const sw = document.getElementById('langSwitch');
      if (sw) sw.value = lang;
    }

    async function initI18n() {
      const res = await fetch('/locales');
      if (!res.ok) return;
      supportedLangs = await res.json();
      const sw = document.getElementById('langSwitch');
      const FLAGS = { pl: '🇵🇱', en: '🇬🇧', de: '🇩🇪', fr: '🇫🇷', es: '🇪🇸', cs: '🇨🇿', uk: '🇺🇦', it: '🇮🇹', nl: '🇳🇱', pt: '🇵🇹' };
      if (sw) {
        sw.innerHTML = '';
        for (const code of supportedLangs) {
          const opt = document.createElement('option');
          opt.value = code;
          opt.textContent = `${FLAGS[code] || '🌐'} ${code.toUpperCase()}`;
          sw.appendChild(opt);
        }
        sw.onchange = () => setLang(sw.value);
      }
      await setLang(detectLang());
    }

    initI18n();
