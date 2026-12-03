import * as THREE from 'three';
    import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
    import { STLLoader } from 'three/addons/loaders/STLLoader.js';
    import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js';
    import { GCodeLoader } from 'three/addons/loaders/GCodeLoader.js';

    const slotSelect = document.getElementById('slotSelect');
    const slotColor = document.getElementById('slotColor');
    const filamentSelect = document.getElementById('filamentSelect');
    const processSelect = document.getElementById('processSelect');
    const savedProcess = localStorage.getItem('orca_process');
    if (savedProcess && [...processSelect.options].some(o => o.value === savedProcess)) {
      processSelect.value = savedProcess;
    }
    processSelect.addEventListener('change', () => {
      localStorage.setItem('orca_process', processSelect.value);
    });
    const fileInput = document.getElementById('fileInput');
    const scadCode = document.getElementById('scadCode');
    const scadName = document.getElementById('scadName');
    const previewScadBtn = document.getElementById('previewScadBtn');
    const tabFileBtn = document.getElementById('tabFileBtn');
    const tabScadBtn = document.getElementById('tabScadBtn');
    const paneFile = document.getElementById('paneFile');
    const paneScad = document.getElementById('paneScad');
    let activeTab = 'file';

    function setTab(mode) {
      activeTab = mode;
      const isFile = mode === 'file';
      tabFileBtn.classList.toggle('active', isFile);
      tabScadBtn.classList.toggle('active', !isFile);
      paneFile.classList.toggle('active', isFile);
      paneScad.classList.toggle('active', !isFile);
      fileInput.required = isFile;
      scadCode.required = !isFile;
      scadName.required = !isFile;
    }
    tabFileBtn.addEventListener('click', () => setTab('file'));
    tabScadBtn.addEventListener('click', () => setTab('scad'));
    setTab('file');
    const sliceForm = document.getElementById('sliceForm');
    const sliceBtn = document.getElementById('sliceBtn');
    const statusBox = document.getElementById('statusBox');
    const postSliceActions = document.getElementById('postSliceActions');
    const sendBtn = document.getElementById('sendBtn');
    const sendPrintBtn = document.getElementById('sendPrintBtn');
    const confirmModal = document.getElementById('confirmModal');
    const modalSummary = document.getElementById('modalSummary');
    const cancelPrintBtn = document.getElementById('cancelPrintBtn');
    const confirmPrintBtn = document.getElementById('confirmPrintBtn');

    const uniformScale = document.getElementById('uniformScale');
    const scalePct = document.getElementById('scalePct');
    const dimX = document.getElementById('dimX');
    const dimY = document.getElementById('dimY');
    const dimZ = document.getElementById('dimZ');
    let origDims = null;
    let scaleFactors = { x: 1, y: 1, z: 1 };

    function applyPreviewScale() {
      const v = activeTab === 'scad' ? scadViewer : modelViewer;
      if (v) v.setScale(scaleFactors.x, scaleFactors.y, scaleFactors.z);
    }

    function initDims(dims) {
      origDims = dims;
      scaleFactors = { x: 1, y: 1, z: 1 };
      scalePct.value = '100';
      if (dims) {
        dimX.value = dims.x.toFixed(1);
        dimY.value = dims.y.toFixed(1);
        dimZ.value = dims.z.toFixed(1);
      } else {
        dimX.value = dimY.value = dimZ.value = '';
      }
    }

    scalePct.addEventListener('input', () => {
      const pct = parseFloat(scalePct.value);
      if (!pct || pct <= 0) return;
      const f = pct / 100;
      scaleFactors = { x: f, y: f, z: f };
      if (origDims) {
        dimX.value = (origDims.x * f).toFixed(1);
        dimY.value = (origDims.y * f).toFixed(1);
        dimZ.value = (origDims.z * f).toFixed(1);
      }
      applyPreviewScale();
    });

    function onDimChange(axis, inputEl) {
      if (!origDims || !origDims[axis]) return;
      const val = parseFloat(inputEl.value);
      if (!val || val <= 0) return;
      const f = val / origDims[axis];
      if (uniformScale.checked) {
        scaleFactors = { x: f, y: f, z: f };
        scalePct.value = (f * 100).toFixed(1).replace(/\.0$/, '');
        if (axis !== 'x') dimX.value = (origDims.x * f).toFixed(1);
        if (axis !== 'y') dimY.value = (origDims.y * f).toFixed(1);
        if (axis !== 'z') dimZ.value = (origDims.z * f).toFixed(1);
      } else {
        scaleFactors[axis] = f;
        scalePct.value = '';
      }
      applyPreviewScale();
    }
    dimX.addEventListener('input', () => onDimChange('x', dimX));
    dimY.addEventListener('input', () => onDimChange('y', dimY));
    dimZ.addEventListener('input', () => onDimChange('z', dimZ));

    let currentJob = null;

    function setStatus(type, msg, vars) {
      statusBox.className = 'status ' + type;
      statusBox.textContent = window.t ? window.t(msg, vars) : msg;
    }
    window.setStatus = setStatus;
    statusBox.addEventListener('click', () => { statusBox.className = 'status'; });

    function syncFilamentToSlot() {
      const opt = slotSelect.options[slotSelect.selectedIndex];
      const color = opt?.dataset?.color || '';
      slotColor.style.backgroundColor = color || '#2a2a2e';
      slotColor.title = color ? (window.t ? window.t('slot_color_title', { color }) : `Kolor: ${color}`) : (window.t ? window.t('slot_no_color') : 'Brak koloru w Spoolmanie');
      const mat = (opt?.dataset?.material || '').toUpperCase().trim();
      if (!mat) return;
      const candidates = [mat];
      for (const base of ['PETG', 'PLA', 'ABS', 'ASA', 'TPU', 'PA', 'PC']) {
        if (mat.includes(base) && !candidates.includes(base)) candidates.push(base);
      }
      for (const needle of candidates) {
        for (const fOpt of filamentSelect.options) {
          const txt = (fOpt.textContent + ' ' + fOpt.value).toUpperCase();
          if (txt.includes(needle)) {
            filamentSelect.value = fOpt.value;
            return;
          }
        }
      }
    }
    slotSelect.addEventListener('change', syncFilamentToSlot);
    syncFilamentToSlot();

    function createViewer(container) {
      container.innerHTML = '';
      const scene = new THREE.Scene();
      scene.background = new THREE.Color(0x18181b);

      const camera = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 2000);
      camera.position.set(160, 140, 160);

      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(window.devicePixelRatio);
      renderer.setSize(container.clientWidth, container.clientHeight);
      container.appendChild(renderer.domElement);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;

      scene.add(new THREE.AmbientLight(0xffffff, 0.7));
      const dir = new THREE.DirectionalLight(0xffffff, 0.9);
      dir.position.set(100, 200, 150);
      scene.add(dir);

      const grid = new THREE.GridHelper(window.BED_MAX, Math.round(window.BED_MAX / 10), 0x444444, 0x2a2a2e);
      grid.scale.set(window.BED_X / window.BED_MAX, 1, window.BED_Y / window.BED_MAX);
      scene.add(grid);

      function makeRuler(lengthMm, axisLabel, flipDir) {
        const pxPerMm = 4;
        const hMm = 14;
        const wPx = Math.max(64, Math.round(lengthMm * pxPerMm));
        const hPx = Math.round(hMm * pxPerMm);
        const cv = document.createElement('canvas');
        cv.width = wPx;
        cv.height = hPx;
        const ctx = cv.getContext('2d');
        ctx.clearRect(0, 0, wPx, hPx);

        ctx.strokeStyle = '#636366';
        ctx.fillStyle = '#aeaeb2';
        ctx.font = 'bold 20px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';

        ctx.beginPath();
        ctx.moveTo(0, 2);
        ctx.lineTo(wPx, 2);
        ctx.stroke();

        for (let mm = 0; mm <= lengthMm; mm += 10) {
          const x = flipDir ? (lengthMm - mm) * pxPerMm : mm * pxPerMm;
          const isMajor = (mm % 50 === 0);
          const tickH = isMajor ? 16 : 9;
          ctx.beginPath();
          ctx.moveTo(x, 2);
          ctx.lineTo(x, 2 + tickH);
          ctx.stroke();
          if (isMajor && mm > 0 && mm < lengthMm) {
            ctx.fillText(String(mm), x, 22);
          }
        }
        ctx.fillStyle = '#0a84ff';
        ctx.textAlign = flipDir ? 'right' : 'left';
        ctx.fillText(axisLabel + ' (mm)', flipDir ? wPx - 6 : 6, 22);

        const tex = new THREE.CanvasTexture(cv);
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
        const mat = new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(lengthMm, hMm), mat);
        mesh.rotation.x = -Math.PI / 2;
        return { mesh, hMm };
      }

      const bedX = Number(window.BED_X || 270);
      const bedY = Number(window.BED_Y || 270);
      const rX = makeRuler(bedX, 'X', false);
      rX.mesh.position.set(0, 0.08, bedY / 2 + rX.hMm / 2);
      scene.add(rX.mesh);

      const rY = makeRuler(bedY, 'Y', true);
      rY.mesh.rotation.z = -Math.PI / 2;
      rY.mesh.position.set(-bedX / 2 - rY.hMm / 2, 0.08, 0);
      scene.add(rY.mesh);

      function makeVerticalRuler(heightMm) {
        const pxPerMm = 4;
        const wMm = 18;
        const wPx = Math.round(wMm * pxPerMm);
        const hPx = Math.max(64, Math.round(heightMm * pxPerMm));
        const cv = document.createElement('canvas');
        cv.width = wPx;
        cv.height = hPx;
        const ctx = cv.getContext('2d');
        ctx.clearRect(0, 0, wPx, hPx);

        ctx.strokeStyle = '#636366';
        ctx.fillStyle = '#aeaeb2';
        ctx.font = 'bold 20px -apple-system, BlinkMacSystemFont, sans-serif';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';

        ctx.beginPath();
        ctx.moveTo(wPx - 2, 0);
        ctx.lineTo(wPx - 2, hPx);
        ctx.stroke();

        for (let mm = 0; mm <= heightMm; mm += 10) {
          const y = hPx - mm * pxPerMm;
          const isMajor = (mm % 50 === 0);
          const tickW = isMajor ? 16 : 9;
          ctx.beginPath();
          ctx.moveTo(wPx - 2, y);
          ctx.lineTo(wPx - 2 - tickW, y);
          ctx.stroke();
          if (isMajor && mm > 0 && mm < heightMm) {
            ctx.fillText(String(mm), wPx - 22, y);
          }
        }
        ctx.fillStyle = '#0a84ff';
        ctx.textBaseline = 'top';
        ctx.fillText('Z (mm)', wPx - 6, 4);

        const tex = new THREE.CanvasTexture(cv);
        tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
        const mat = new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(wMm, heightMm), mat);
        return { mesh, wMm };
      }

      const bedZ = Number(window.BED_Z || 260);
      const rZ = makeVerticalRuler(bedZ);
      rZ.mesh.position.set(-bedX / 2 - rZ.wMm / 2, bedZ / 2, -bedY / 2);
      scene.add(rZ.mesh);

      let objGroup = new THREE.Group();
      scene.add(objGroup);

      function fitObject(obj) {
        objGroup.scale.set(1, 1, 1);
        objGroup.clear();
        objGroup.add(obj);
        const box = new THREE.Box3().setFromObject(obj);
        if (box.isEmpty()) return null;
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        obj.position.x -= center.x;
        obj.position.z -= center.z;
        obj.position.y -= box.min.y;

        const maxDim = Math.max(size.x, size.y, size.z, 20);
        const dist = maxDim * 1.8;
        camera.position.set(dist, dist * 0.85, dist);
        controls.target.set(0, size.y / 2, 0);
        controls.update();
        return { x: size.x, y: size.z, z: size.y };
      }

      const ro = new ResizeObserver(() => {
        if (!container.clientWidth || !container.clientHeight) return;
        camera.aspect = container.clientWidth / container.clientHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(container.clientWidth, container.clientHeight);
      });
      ro.observe(container);

      function animate() {
        requestAnimationFrame(animate);
        controls.update();
        renderer.render(scene, camera);
      }
      animate();

      return { fitObject, clear: () => { objGroup.scale.set(1, 1, 1); objGroup.clear(); }, setScale: (sx, sy, sz) => objGroup.scale.set(sx, sz, sy) };
    }

    let modelViewer = null;
    let scadViewer = null;
    const overhangHint = document.getElementById('overhangHint');
    if (overhangHint && overhangHint.parentElement) overhangHint.parentElement.insertAdjacentElement('afterend', overhangHint);
    function checkOverhangs(geom) {
      if (!overhangHint || !geom || !geom.attributes || !geom.attributes.position) return;
      const pos = geom.attributes.position;
      const idx = geom.index;
      let minZ = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const z = pos.getZ(i);
        if (z < minZ) minZ = z;
      }
      const triCount = idx ? idx.count / 3 : pos.count / 3;
      let overhangArea = 0;
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        const ax = pos.getX(i0), ay = pos.getY(i0), az = pos.getZ(i0);
        const bx = pos.getX(i1), by = pos.getY(i1), bz = pos.getZ(i1);
        const cx = pos.getX(i2), cy = pos.getY(i2), cz = pos.getZ(i2);
        const midZ = (az + bz + cz) / 3;
        if (midZ <= minZ + 0.6) continue;
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        const nx = uy * vz - uz * vy;
        const ny = uz * vx - ux * vz;
        const nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz);
        if (len === 0) continue;
        if (nz / len < -0.76) overhangArea += 0.5 * len;
      }
      if (overhangArea >= 25) {
        overhangHint.dataset.area = String(Math.round(overhangArea));
        overhangHint.textContent = window.t ? window.t('overhang_hint', { area: Math.round(overhangArea) }) : `⚠ Wykryto duże nawisy (~${Math.round(overhangArea)} mm²) — rozważ włączenie podpór (Tree).`;
        overhangHint.style.display = 'block';
      } else {
        overhangHint.style.display = 'none';
      }
    }
    let gcodeViewer = null;
    const plateTabs = document.getElementById('plateTabs');
    let activePlateIndex = 1;
    let sentPlates = new Set();
    let plateCache = new Map();
    let platePromises = new Map();

    function renderPlateTabs() {
      const plates = (currentJob && currentJob.plates) || [];
      if (plates.length <= 1) {
        plateTabs.style.display = 'none';
      if (overhangHint) { overhangHint.style.display = 'none'; delete overhangHint.dataset.area; }
        plateTabs.innerHTML = '';
        return;
      }
      plateTabs.style.display = 'flex';
      plateTabs.innerHTML = '';
      for (const pl of plates) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'plate-tab' + (pl.index === activePlateIndex ? ' active' : '') + (sentPlates.has(pl.index) ? ' sent' : '');
        const meta = [pl.est_time, pl.est_weight].filter(Boolean).join(' · ');
        btn.textContent = `Stół ${pl.index}` + (meta ? ` (${meta})` : '') + (sentPlates.has(pl.index) ? ' ✓' : '');
        btn.addEventListener('click', () => loadPlate(pl.index));
        plateTabs.appendChild(btn);
      }
    }

    const largeGcodeBar = document.getElementById('largeGcodeBar');
    async function loadPlate(plateIdx, forcePreview = false) {
      if (!currentJob || !currentJob.plates) return;
      const pl = currentJob.plates.find(x => x.index === plateIdx) || currentJob.plates[0];
      activePlateIndex = pl.index;
      currentJob.file = pl.file;
      currentJob.est_time = pl.est_time;
      currentJob.est_weight = pl.est_weight;
      const sp = [];
      if (pl.est_time) sp.push('Czas: ' + pl.est_time);
      if (pl.est_weight) sp.push('Waga: ' + pl.est_weight);
      document.getElementById('gcodeStats').textContent = sp.join(' | ');
      renderPlateTabs();
      const meta = [pl.est_time, pl.est_weight].filter(Boolean).join(' · ');
      const prefix = currentJob.plates.length > 1 ? t('status_plate_prefix', { index: pl.index, total: currentJob.plates.length }) : '';
      if (plateCache.has(pl.index)) {
        largeGcodeBar.style.display = 'none';
        const cachedObj = plateCache.get(pl.index);
        gcodeViewer.clear();
        gcodeViewer.fitObject(cachedObj);
        setupLayerSlider(cachedObj);
        renderPlateTabs();
        setStatus('ok', 'status_plate_loaded', { prefix, file: pl.file, meta: meta ? ` (${meta})` : '' });
        return;
      }
      const sizeMb = Number(pl.size_mb || 0);
      const inFlight = platePromises.has(pl.index);
      if (!inFlight && !forcePreview && sizeMb > 30) {
        if (gcodeViewer) gcodeViewer.clear();
        layerBar.style.display = 'none';
        largeGcodeBar.style.display = 'flex';
        if (sizeMb > 200) {
          largeGcodeBar.innerHTML = `<span>${window.t ? window.t('gcode_too_large', { size: sizeMb }) : `Plik G-code ma ${sizeMb} MB (powyżej limitu podglądu 200 MB). Możesz go od razu wysłać na drukarkę.`}</span>`;
        } else {
          largeGcodeBar.innerHTML = `<span>${window.t ? window.t('gcode_large_prompt', { size: sizeMb }) : `Plik G-code jest duży (${sizeMb} MB). Wygenerować podgląd 3D?`}</span><button type="button" id="forcePreviewBtn" class="btn-secondary">${window.t ? window.t('btn_generate_preview') : 'Wygeneruj podgląd 3D'}</button>`;
          document.getElementById('forcePreviewBtn').addEventListener('click', () => loadPlate(pl.index, true));
        }
        setStatus('ok', 'status_plate_loaded', { prefix, file: pl.file, meta: meta ? ` (${meta})` : '' });
        return;
      }
      largeGcodeBar.style.display = 'none';
      if (gcodeViewer) gcodeViewer.clear();
      layerBar.style.display = 'none';
      setStatus('info', 'status_loading_gcode', { size: sizeMb || '?' });
      const jobRef = currentJob;
      let req = platePromises.get(pl.index);
      if (!req) {
        req = fetch(pl.gcode_url)
          .then(r => r.text())
          .then(gcodeText => {
            const gObj = new GCodeLoader().parse(gcodeText);
            gObj.rotation.x = -Math.PI / 2;
            if (currentJob === jobRef) plateCache.set(pl.index, gObj);
            return gObj;
          })
          .finally(() => {
            if (platePromises.get(pl.index) === req) platePromises.delete(pl.index);
          });
        platePromises.set(pl.index, req);
      }
      const gObj = await req;
      if (currentJob !== jobRef || activePlateIndex !== pl.index) return;
      gcodeViewer.clear();
      gcodeViewer.fitObject(gObj);
      setupLayerSlider(gObj);
      renderPlateTabs();
      setStatus('ok', 'status_plate_loaded', { prefix, file: pl.file, meta: meta ? ` (${meta})` : '' });
    }
    const layerBar = document.getElementById('layerBar');
    const layerSlider = document.getElementById('layerSlider');
    const layerLabel = document.getElementById('layerLabel');
    let gcodeLayers = [];

    function updateGcodeLayers(maxIdx) {
      for (let i = 0; i < gcodeLayers.length; i++) {
        const visible = i < maxIdx;
        for (const obj of gcodeLayers[i]) obj.visible = visible;
      }
      layerLabel.textContent = `${maxIdx} / ${gcodeLayers.length}`;
    }

    function setupLayerSlider(group) {
      const map = new Map();
      let fallback = 0;
      group.traverse((child) => {
        if (!child.isLine && !child.isLineSegments && !child.isMesh) return;
        const m = /^layer(\d+)$/i.exec(child.name || '');
        const key = m ? parseInt(m[1], 10) : fallback++;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(child);
      });
      gcodeLayers = [...map.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
      if (gcodeLayers.length > 1) {
        layerSlider.min = '1';
        layerSlider.max = String(gcodeLayers.length);
        layerSlider.value = String(gcodeLayers.length);
        layerBar.style.display = 'flex';
        updateGcodeLayers(gcodeLayers.length);
      } else {
        layerBar.style.display = 'none';
      plateTabs.style.display = 'none';
      }
    }

    layerSlider.addEventListener('input', () => {
      updateGcodeLayers(parseInt(layerSlider.value, 10));
    });
    let modalGcodeViewer = null;
    let modalGcodeLayers = [];
    let modalLoadToken = 0;
    const modalLayerBar = document.getElementById('fileDetailLayerBar');
    const modalLayerSlider = document.getElementById('fileDetailLayerSlider');
    const modalLayerLabel = document.getElementById('fileDetailLayerLabel');
    const modalLargeBar = document.getElementById('fileDetailLargeBar');
    const modal3dStatus = document.getElementById('fileDetail3dStatus');

    function updateModalGcodeLayers(maxIdx) {
      for (let i = 0; i < modalGcodeLayers.length; i++) {
        const visible = i < maxIdx;
        for (const obj of modalGcodeLayers[i]) obj.visible = visible;
      }
      if (modalLayerLabel) modalLayerLabel.textContent = `${maxIdx} / ${modalGcodeLayers.length}`;
    }

    function setupModalLayerSlider(group) {
      const map = new Map();
      let fallback = 0;
      group.traverse((child) => {
        if (!child.isLine && !child.isLineSegments && !child.isMesh) return;
        const m = /^layer(\d+)$/i.exec(child.name || '');
        const key = m ? parseInt(m[1], 10) : fallback++;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(child);
      });
      modalGcodeLayers = [...map.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
      if (modalGcodeLayers.length > 1 && modalLayerBar && modalLayerSlider) {
        modalLayerSlider.min = '1';
        modalLayerSlider.max = String(modalGcodeLayers.length);
        modalLayerSlider.value = String(modalGcodeLayers.length);
        modalLayerBar.style.display = 'flex';
        updateModalGcodeLayers(modalGcodeLayers.length);
      } else if (modalLayerBar) {
        modalLayerBar.style.display = 'none';
      }
    }

    modalLayerSlider?.addEventListener('input', () => {
      updateModalGcodeLayers(parseInt(modalLayerSlider.value, 10));
    });

    window.clearModalGcodePreview = () => {
      modalLoadToken++;
      if (modalGcodeViewer) modalGcodeViewer.clear();
      modalGcodeLayers = [];
      if (modalLayerBar) modalLayerBar.style.display = 'none';
      if (modalLargeBar) modalLargeBar.style.display = 'none';
      if (modal3dStatus) modal3dStatus.style.display = 'none';
    };

    window.loadModalGcodePreview = async (filename, sizeMb, forcePreview = false) => {
      const canvasEl = document.getElementById('fileDetail3dCanvas');
      if (!canvasEl) return;
      const token = ++modalLoadToken;
      if (!modalGcodeViewer) modalGcodeViewer = createViewer(canvasEl);

      const sz = Number(sizeMb || 0);
      if (!forcePreview && sz > 30) {
        modalGcodeViewer.clear();
        if (modalLayerBar) modalLayerBar.style.display = 'none';
        if (modal3dStatus) modal3dStatus.style.display = 'none';
        if (modalLargeBar) {
          modalLargeBar.style.display = 'flex';
          if (sz > 200) {
            modalLargeBar.innerHTML = `<span>${window.t ? window.t('gcode_too_large', { size: sz }) : `Plik G-code ma ${sz} MB (powyżej limitu podglądu 200 MB).`}</span>`;
          } else {
            modalLargeBar.innerHTML = `<span>${window.t ? window.t('gcode_large_prompt', { size: sz }) : `Plik G-code jest duży (${sz} MB). Wygenerować podgląd 3D?`}</span><button type="button" id="forceModalPreviewBtn" class="btn-secondary">${window.t ? window.t('btn_generate_preview') : 'Wygeneruj podgląd 3D'}</button>`;
            document.getElementById('forceModalPreviewBtn')?.addEventListener('click', () => window.loadModalGcodePreview(filename, sizeMb, true));
          }
        }
        return;
      }

      if (modalLargeBar) modalLargeBar.style.display = 'none';
      if (modalLayerBar) modalLayerBar.style.display = 'none';
      modalGcodeViewer.clear();
      if (modal3dStatus) {
        modal3dStatus.textContent = window.t ? window.t('status_loading_gcode', { size: sz || '?' }) : `Ładowanie G-code (${sz || '?'} MB)...`;
        modal3dStatus.style.display = 'block';
      }

      try {
        const res = await fetch(`/api/printer/gcodes/raw?filename=${encodeURIComponent(filename)}`);
        if (!res.ok) throw new Error(res.statusText);
        const gcodeText = await res.text();
        if (token !== modalLoadToken) return;
        const gObj = new GCodeLoader().parse(gcodeText);
        gObj.rotation.x = -Math.PI / 2;
        if (modal3dStatus) modal3dStatus.style.display = 'none';
        modalGcodeViewer.clear();
        modalGcodeViewer.fitObject(gObj);
        setupModalLayerSlider(gObj);
      } catch (err) {
        if (token !== modalLoadToken) return;
        if (modal3dStatus) {
          modal3dStatus.textContent = window.t ? window.t('status_connection_error', { error: err.message }) : `Błąd: ${err.message}`;
          modal3dStatus.style.display = 'block';
        }
      }
    };

    fileInput.addEventListener('change', async () => {
      initDims(null);
      if (modelViewer) modelViewer.clear();
      document.getElementById('modelViewerWrap').style.display = 'none';
      document.getElementById('modelName').textContent = '';
      currentJob = null;
      postSliceActions.style.display = 'none';
      if (gcodeViewer) gcodeViewer.clear();
      document.getElementById('gcodeViewerWrap').style.display = 'none';
      layerBar.style.display = 'none';
      const file = fileInput.files[0];
      if (!file) return;
      const ext = file.name.toLowerCase().split('.').pop();
      if (ext === 'scad') {
        setStatus('info', 'status_scad_selected');
        return;
      }
      setStatus('info', 'status_loading_preview', { name: file.name });
      await new Promise(r => setTimeout(r, 30));
      document.getElementById('modelName').textContent = file.name;
      const wrap = document.getElementById('modelViewerWrap');
      wrap.style.display = 'block';
      if (!modelViewer) modelViewer = createViewer(document.getElementById('modelCanvas'));

      const buf = await file.arrayBuffer();
      try {
        const defaultMat = new THREE.MeshStandardMaterial({ color: 0x0a84ff, roughness: 0.45, metalness: 0.1 });
        if (ext === 'stl') {
          const geom = new STLLoader().parse(buf);
          geom.computeVertexNormals();
              checkOverhangs(geom);
          const mesh = new THREE.Mesh(geom, defaultMat);
          mesh.rotation.x = -Math.PI / 2;
          initDims(modelViewer.fitObject(mesh));
          setStatus('ok', 'status_preview_loaded', { name: file.name });
        } else if (ext === '3mf') {
          let rendered = false;
          try {
            const group = new ThreeMFLoader().parse(buf);
            group.traverse((child) => {
              if (child.isMesh) {
                if (child.geometry) child.geometry.computeVertexNormals();
                if (!child.material) child.material = defaultMat;
              }
            });
            group.rotation.x = -Math.PI / 2;
            if (!new THREE.Box3().setFromObject(group).isEmpty()) {
              initDims(modelViewer.fitObject(group));
              setStatus('ok', 'status_preview_loaded', { name: file.name });
              rendered = true;
            }
          } catch (_) {}
          if (!rendered) {
            setStatus('info', 'status_converting_3mf', { name: file.name });
            const fd = new FormData();
            fd.append('file', file);
            const res = await fetch('/3mf-preview', { method: 'POST', body: fd });
            if (!res.ok) {
              wrap.style.display = 'none';
              setStatus('info', 'status_3mf_preview_failed');
            } else {
              const stlBuf = await res.arrayBuffer();
              const geom = new STLLoader().parse(stlBuf);
              geom.computeVertexNormals();
              checkOverhangs(geom);
              const mesh = new THREE.Mesh(geom, defaultMat);
              mesh.rotation.x = -Math.PI / 2;
              initDims(modelViewer.fitObject(mesh));
              setStatus('ok', 'status_3mf_preview_loaded', { name: file.name });
            }
          }
        }
      } catch (err) {
        setStatus('err', 'status_preview_error', { error: err.message });
      }
    });

    previewScadBtn.addEventListener('click', async () => {
      const code = scadCode.value.trim();
      if (!code) { setStatus('err', 'status_paste_scad'); return; }
      previewScadBtn.disabled = true;
      setStatus('info', 'status_compiling_scad');
      try {
        const fd = new FormData();
        fd.append('scad_code', code);
        const res = await fetch('/scad-preview', { method: 'POST', body: fd });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          setStatus('err', 'status_scad_error', { error: data.stderr || res.statusText });
          return;
        }
        const buf = await res.arrayBuffer();
        document.getElementById('scadModelName').textContent = (scadName.value.trim() || 'openscad_model') + '.stl';
        document.getElementById('scadViewerWrap').style.display = 'block';
        if (!scadViewer) scadViewer = createViewer(document.getElementById('scadCanvas'));
        const geom = new STLLoader().parse(buf);
        geom.computeVertexNormals();
              checkOverhangs(geom);
        const mesh = new THREE.Mesh(geom, new THREE.MeshStandardMaterial({ color: 0x0a84ff, roughness: 0.45, metalness: 0.1 }));
        mesh.rotation.x = -Math.PI / 2;
        initDims(scadViewer.fitObject(mesh));
        setStatus('ok', 'status_scad_preview_rendered');
      } catch (err) {
        setStatus('err', 'status_scad_preview_error', { error: err.message });
      } finally {
        previewScadBtn.disabled = false;
      }
    });


    (function initHelpTips() {
      const tips = {
        process: 'Profil druku (wysokość warstwy i prędkość). Wyższa warstwa (np. 0.28 mm) drukuje szybciej i taniej, niższa (np. 0.12 mm) daje gładsze detale.',
        filament: 'Profil materiału (temperatury dyszy/stołu, chłodzenie, przepływ). Dopasowuje się automatycznie do wybranego slotu ze Spoolmana.',
        slot: 'Slot w Qidi Box (T0–T3) z przypisaną szpulą ze Spoolmana. Domyślnie wybierany jest najtańszy filament w przeliczeniu na gram.',
        copies: 'Liczba sztuk tego samego modelu. Jeśli kopie nie zmieszczą się na jednym stole, slicer automatycznie rozbije je na kolejne stoły.',
        auto_orient: 'Automatycznie obraca model tak, aby miał największą płaską podstawę i wymagał jak najmniej podpór.',
        auto_arrange: 'Automatycznie układa obiekty na stole z bezpiecznym odstępem (włącza się zawsze przy więcej niż 1 kopii).',
        enable_support: 'Podpory drzewiaste (Tree) — tymczasowe gałęzie podtrzymujące nawisy w powietrzu. Łatwe do oderwania po wydruku.',
        brim_mode: 'Rondo (Brim) — cienki kołnierz wokół pierwszej warstwy poprawiający przyczepność wąskich lub wysokich modeli. Tryb Auto dodaje go tylko tam, gdzie model jest niestabilny.'
      };
      for (const [name, text] of Object.entries(tips)) {
        const field = document.querySelector(`[name="${name}"]`);
        if (!field) continue;
        let host = field.closest('label')
          || (field.id && document.querySelector(`label[for="${field.id}"]`))
          || (field.previousElementSibling && field.previousElementSibling.tagName === 'LABEL' ? field.previousElementSibling : null)
          || (field.parentElement && field.parentElement.querySelector('label'));
        if (!host) continue;
        const tip = document.createElement('span');
        tip.className = 'help-tip';
        tip.textContent = '?';
        tip.setAttribute('role', 'button');
        tip.setAttribute('tabindex', '0');
        const pop = document.createElement('span');
        pop.className = 'help-pop';
        pop.dataset.i18n = 'tip_' + name;
        pop.textContent = window.t ? window.t('tip_' + name) : text;
        tip.appendChild(pop);
        tip.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const wasOpen = tip.classList.contains('open');
          document.querySelectorAll('.help-tip.open').forEach(el => el.classList.remove('open'));
          if (!wasOpen) tip.classList.add('open');
        });
        if (name === 'brim_mode') field.before(tip);
        else host.appendChild(tip);
      }
      document.addEventListener('click', () => {
        document.querySelectorAll('.help-tip.open').forEach(el => el.classList.remove('open'));
      });
    })();

    const brimEnableEl = document.getElementById('brimEnable');
    const brimModeEl = document.getElementById('brimMode');
    const brimModeOffEl = document.getElementById('brimModeOff');
    const brimWidthWrap = document.getElementById('brimWidthWrap');
    if (brimEnableEl && brimModeEl && brimModeOffEl && brimWidthWrap) {
      const syncBrim = () => {
        const on = brimEnableEl.checked;
        brimModeEl.style.display = on ? '' : 'none';
        brimModeEl.disabled = !on;
        brimModeOffEl.disabled = on;
        brimWidthWrap.style.display = (on && brimModeEl.value === 'on') ? 'inline-flex' : 'none';
      };
      brimEnableEl.addEventListener('change', syncBrim);
      brimModeEl.addEventListener('change', syncBrim);
      syncBrim();
    }

    const plateQueue = [];
    const addToPlateBtn = document.getElementById('addToPlateBtn');
    const plateQueueList = document.getElementById('plateQueueList');
    const queueCountEl = document.getElementById('queueCount');

    function renderPlateQueue() {
      if (!plateQueueList || !queueCountEl) return;
      queueCountEl.textContent = String(plateQueue.length);
      plateQueueList.innerHTML = '';
      plateQueue.forEach((item, idx) => {
        const row = document.createElement('div');
        row.className = 'queue-item';
        const sx = Math.round(item.scale_x * 100);
        const sy = Math.round(item.scale_y * 100);
        const sz = Math.round(item.scale_z * 100);
        const fallbackScale = (sx === 100 && sy === 100 && sz === 100) ? '' : (sx === sy && sy === sz ? ` · ${sx}%` : ` · ${sx}/${sy}/${sz}%`);
        const scaleTxt = item.dims ? ` · ${item.dims}` : fallbackScale;
        row.innerHTML =
          `<div class="queue-item-info"><strong>${item.name}</strong><span class="queue-item-meta">${item.type === 'scad' ? 'SCAD' : 'Plik'}${scaleTxt}</span></div>` +
          `<div class="queue-item-actions"><span style="font-size:12px;color:#aeaeb2;">×</span><input type="number" min="1" max="100" value="${item.copies}" data-qidx="${idx}"><button type="button" class="queue-del" data-qdel="${idx}" title="Usuń">✕</button></div>`;
        plateQueueList.appendChild(row);
      });
      plateQueueList.querySelectorAll('input[data-qidx]').forEach(inp => {
        inp.addEventListener('change', () => {
          const i = Number(inp.dataset.qidx);
          plateQueue[i].copies = Math.max(1, Math.min(100, parseInt(inp.value, 10) || 1));
          inp.value = String(plateQueue[i].copies);
        });
      });
      plateQueueList.querySelectorAll('button[data-qdel]').forEach(btn => {
        btn.addEventListener('click', () => {
          plateQueue.splice(Number(btn.dataset.qdel), 1);
          renderPlateQueue();
        });
      });
      sliceBtn.textContent = plateQueue.length > 0 ? (window.t ? window.t('btn_slice_plate', { n: plateQueue.length }) : `Potnij stół (${plateQueue.length} proj.)`) : (window.t ? window.t('btn_slice') : 'Potnij');
    }

    if (addToPlateBtn) {
      addToPlateBtn.addEventListener('click', () => {
        const copies = Math.max(1, Math.min(100, parseInt(document.getElementById('copiesInput').value, 10) || 1));
        const fmtDim = (id) => {
          const v = parseFloat(document.getElementById(id)?.value);
          return Number.isFinite(v) && v > 0 ? String(Math.round(v * 10) / 10) : null;
        };
        const dx = fmtDim('dimX'), dy = fmtDim('dimY'), dz = fmtDim('dimZ');
        const dims = (dx && dy && dz) ? `${dx}×${dy}×${dz} mm` : '';
        if (activeTab === 'file') {
          if (!fileInput.files.length) {
            setStatus('err', 'status_select_model');
            return;
          }
          const f = fileInput.files[0];
          plateQueue.push({ type: 'file', name: f.name, file: f, copies, dims, scale_x: scaleFactors.x, scale_y: scaleFactors.y, scale_z: scaleFactors.z });
        } else {
          if (!scadCode.value.trim() || !scadName.value.trim()) {
            setStatus('err', 'status_scad_name_required');
            return;
          }
          plateQueue.push({ type: 'scad', name: scadName.value.trim(), scad_code: scadCode.value, copies, dims, scale_x: scaleFactors.x, scale_y: scaleFactors.y, scale_z: scaleFactors.z });
        }
        renderPlateQueue();
        setStatus('info', 'status_added_to_plate', { count: plateQueue.length });
      });
    }

    sliceForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (plateQueue.length === 0) {
        if (activeTab === 'file' && !fileInput.files.length) {
          setStatus('err', 'status_select_model');
          return;
        }
        if (activeTab === 'scad' && (!scadCode.value.trim() || !scadName.value.trim())) {
          setStatus('err', 'status_scad_name_required');
          return;
        }
      }
      currentJob = null;
      postSliceActions.style.display = 'none';
      document.getElementById('gcodeViewerWrap').style.display = 'none';

      sliceBtn.disabled = true;
      setStatus('info', 'status_slicing');
      try {
        const fd = new FormData(sliceForm);
        if (plateQueue.length > 0) {
          fd.delete('file');
          fd.delete('scad_code');
          fd.delete('scad_name');
          const meta = [];
          let fileIdx = 0;
          for (const item of plateQueue) {
            if (item.type === 'file') {
              fd.append('files', item.file, item.file.name);
              meta.push({ type: 'file', name: item.name, file_index: fileIdx++, copies: item.copies, scale_x: item.scale_x, scale_y: item.scale_y, scale_z: item.scale_z });
            } else {
              meta.push({ type: 'scad', name: item.name, scad_code: item.scad_code, copies: item.copies, scale_x: item.scale_x, scale_y: item.scale_y, scale_z: item.scale_z });
            }
          }
          fd.append('items_meta', JSON.stringify(meta));
        } else {
          if (activeTab === 'scad') fd.delete('file');
          else { fd.delete('scad_code'); fd.delete('scad_name'); }
          fd.append('scale_x', String(scaleFactors.x));
          fd.append('scale_y', String(scaleFactors.y));
          fd.append('scale_z', String(scaleFactors.z));
        }
        const res = await fetch('/slice', { method: 'POST', body: fd });
        const data = await res.json();
        if (!res.ok) {
          setStatus('err', 'status_slice_error', { error: data.stderr || data.status || res.statusText });
          return;
        }
        currentJob = data;
        setStatus('ok', 'status_sliced', { file: data.file, slot: data.slot });

        const statsParts = [];
        if (data.est_time) statsParts.push('Czas: ' + data.est_time);
        if (data.est_weight) statsParts.push('Waga: ' + data.est_weight);
        document.getElementById('gcodeStats').textContent = statsParts.join(' | ');

        const gWrap = document.getElementById('gcodeViewerWrap');
        gWrap.style.display = 'block';
        if (!gcodeViewer) gcodeViewer = createViewer(document.getElementById('gcodeCanvas'));

        sentPlates = new Set();
        plateCache.clear();
        platePromises.clear();
        await loadPlate(1);

        postSliceActions.style.display = 'grid';
      } catch (err) {
        setStatus('err', 'status_connection_error', { error: err.message });
      } finally {
        sliceBtn.disabled = false;
      }
    });

    async function uploadJob(startPrint) {
      if (!currentJob) return;
      sendBtn.disabled = true;
      sendPrintBtn.disabled = true;
      setStatus('info', startPrint ? 'status_uploading_print' : 'status_uploading');
      try {
        const fd = new FormData();
        fd.append('job_id', currentJob.job_id);
        fd.append('start_print', startPrint ? 'true' : 'false');
        fd.append('plate', String(activePlateIndex));
        fd.append('filename', currentJob.file || '');
        const slotEl = document.getElementById('slotSelect');
        if (slotEl) {
          fd.append('slot', slotEl.value);
          const opt = slotEl.options[slotEl.selectedIndex];
          if (opt && opt.dataset.spoolId) {
            fd.append('spool_id', opt.dataset.spoolId);
          }
        }
        const res = await fetch('/upload', { method: 'POST', body: fd });
        const data = await res.json();
        if (res.ok) { sentPlates.add(activePlateIndex); renderPlateTabs(); }
        if (!res.ok) {
          setStatus('err', 'status_upload_error', { error: data.detail || data.status || res.statusText });
          return;
        }
        setStatus('ok', startPrint ? 'status_sent_print' : 'status_sent', { file: data.file });
      } catch (err) {
        setStatus('err', 'status_upload_error', { error: err.message });
      } finally {
        sendBtn.disabled = false;
        sendPrintBtn.disabled = false;
      }
    }

    sendBtn.addEventListener('click', () => uploadJob(false));

    sendPrintBtn.addEventListener('click', () => {
      if (!currentJob) return;
      const slotTxt = slotSelect.options[slotSelect.selectedIndex].textContent;
      const filTxt = filamentSelect.options[filamentSelect.selectedIndex].textContent;
      const procTxt = processSelect.options[processSelect.selectedIndex].textContent;
      modalSummary.innerHTML =
        `<b>${window.t ? window.t('summary_file') : 'Plik'}:</b> ${currentJob.file}<br>` +
        `<b>${window.t ? window.t('summary_slot') : 'Slot'}:</b> ${slotTxt}<br>` +
        `<b>${window.t ? window.t('summary_filament') : 'Filament'}:</b> ${filTxt}<br>` +
        `<b>${window.t ? window.t('summary_process') : 'Proces'}:</b> ${procTxt}` +
        (currentJob.est_time ? `<br><b>${window.t ? window.t('summary_time') : 'Czas'}:</b> ${currentJob.est_time}` : '');
      confirmModal.classList.add('open');
    });

    let pendingConfirmCb = null;
    window.openPrintConfirmModal = (summaryHtml, onConfirm) => {
      modalSummary.innerHTML = summaryHtml;
      pendingConfirmCb = onConfirm;
      confirmModal.classList.add('open');
    };
    cancelPrintBtn.addEventListener('click', () => {
      confirmModal.classList.remove('open');
      pendingConfirmCb = null;
    });
    confirmPrintBtn.addEventListener('click', () => {
      confirmModal.classList.remove('open');
      const cb = pendingConfirmCb;
      pendingConfirmCb = null;
      if (cb) cb();
      else uploadJob(true);
    });
