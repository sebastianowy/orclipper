async function _orclipperFetchSlice(url, opts) {
  const nextOpts = { ...(opts || {}) };
  if (nextOpts.body instanceof FormData) {
    nextOpts.body.set('async_mode', 'true');
  }
  const res = await fetch(url, nextOpts);
  if (!res.ok) return res;
  const data = await res.clone().json().catch(() => null);
  if (!data || data.status !== 'started' || !data.task_id) {
    return res;
  }

  const startedAt = Date.now();
  const fmtElapsed = (ms) => {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  };
  let lastStage = '';
  const progWrap = document.getElementById('sliceProgressWrap');
  const progText = document.getElementById('sliceProgressText');
  const progTime = document.getElementById('sliceProgressTime');
  const stBox = document.getElementById('statusBox');
  if (progWrap) {
    progWrap.style.display = 'block';
    if (stBox) stBox.style.display = 'none';
  }
  const STAGE_FALLBACK_EN = {
    slice_stage_orient: 'Auto-orienting model…',
    slice_stage_arrange: 'Arranging models on plate…',
    slice_stage_load: 'Loading geometry…',
    slice_stage_support: 'Generating supports…',
    slice_stage_infill: 'Generating infill…',
    slice_stage_layers: 'Slicing layers…',
    slice_stage_export: 'Exporting G-code…',
  };
  const translateStage = (rawStage) => {
    if (!rawStage) return '';
    if (rawStage.startsWith('slice_stage_')) {
      return (window.t ? window.t(rawStage) : '') || STAGE_FALLBACK_EN[rawStage] || rawStage;
    }
    return rawStage;
  };
  const updateTimer = () => {
    const elapsed = fmtElapsed(Date.now() - startedAt);
    const stageText = translateStage(lastStage);
    if (progWrap) {
      if (progTime) progTime.textContent = elapsed;
      if (progText) progText.textContent = stageText || (window.t ? window.t('status_slicing') : 'Slicing…');
      return;
    }
    const base = window.t ? window.t('status_slicing_elapsed', { elapsed }) : `Slicing… ${elapsed}`;
    const msg = stageText ? `${base} — ${stageText}` : base;
    if (typeof setStatus === 'function') {
      setStatus('info', msg);
    } else if (window.setStatus) {
      window.setStatus('info', msg);
    }
  };
  updateTimer();
  const timerId = setInterval(updateTimer, 1000);

  try {
    const deadline = Date.now() + 900000;
    let netFails = 0;
    let pollIdx = 0;
    while (Date.now() < deadline) {
      const waitMs = pollIdx === 0 ? 250 : (pollIdx < 3 ? 700 : 1800);
      pollIdx += 1;
      await new Promise((r) => setTimeout(r, waitMs));
      let stRes;
      try {
        stRes = await fetch(`/api/slice/status/${encodeURIComponent(data.task_id)}`);
        if (!stRes.ok) throw new Error(`HTTP ${stRes.status}`);
        netFails = 0;
      } catch (err) {
        netFails += 1;
        if (netFails >= 5) {
          return new Response(
            JSON.stringify({ status: 'slice_error', stderr: err.message || 'Błąd połączenia podczas sprawdzania statusu cięcia' }),
            { status: 502, statusText: 'Bad Gateway', headers: { 'Content-Type': 'application/json' } }
          );
        }
        continue;
      }
      const st = await stRes.json().catch(() => ({}));
      if (st.stage && st.stage !== lastStage) {
        lastStage = st.stage;
        updateTimer();
      }
      if (st.done || !st.running) {
        const sc = Number(st.status_code) || 200;
        const body = st.result || { status: 'slice_error', stderr: 'Empty slice result' };
        return new Response(
          JSON.stringify(body),
          { status: sc, statusText: sc === 200 ? 'OK' : 'Error', headers: { 'Content-Type': 'application/json' } }
        );
      }
    }
    return new Response(
      JSON.stringify({ status: 'slice_error', stderr: 'Przekroczono limit czasu cięcia (15 min).' }),
      { status: 504, statusText: 'Gateway Timeout', headers: { 'Content-Type': 'application/json' } }
    );
  } finally {
    clearInterval(timerId);
    if (progWrap) progWrap.style.display = 'none';
    if (stBox) stBox.style.display = '';
  }
}

// --- Polling zadań w tle dla startu druku (/upload i /api/printer/gcodes/print) ---
async function _orclipperFetchPrint(url, opts) {
  const res = await fetch(url, opts);
  if (!res.ok) return res;
  const data = await res.clone().json().catch(() => null);
  if (!data || data.status !== 'started' || !data.task_id) {
    return res;
  }

  const phaseKeys = {
    queued: 'status_print_queued',
    remapping: 'status_print_remapping',
    switching_filament: 'status_print_switching',
    uploading: 'status_print_uploading',
    starting: 'status_print_starting',
  };
  let lastPhase = 'queued';
  const startedAt = Date.now();
  const fmtElapsed = (ms) => {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return m > 0 ? `${m}m ${s}s` : `${s}s`;
  };
  const updatePrintTimer = () => {
    const key = phaseKeys[lastPhase] || phaseKeys.queued;
    const base = window.t ? window.t(key) : key;
    const elapsed = fmtElapsed(Date.now() - startedAt);
    const msg = `${base} (${elapsed})`;
    if (typeof setStatus === 'function') {
      setStatus('info', msg);
    } else if (window.setStatus) {
      window.setStatus('info', msg);
    }
  };
  updatePrintTimer();
  const timerId = setInterval(updatePrintTimer, 1000);

  try {
    const deadline = Date.now() + 420000;
    let netFails = 0;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      let stRes;
      try {
        stRes = await fetch(`/api/printer/print/status?task_id=${encodeURIComponent(data.task_id)}`);
        if (!stRes.ok) throw new Error(`HTTP ${stRes.status}`);
        netFails = 0;
      } catch (err) {
        netFails += 1;
        if (netFails >= 5) {
          return new Response(
            JSON.stringify({ status: 'error', detail: err.message || 'Connection lost while checking print status' }),
            { status: 502, statusText: 'Bad Gateway', headers: { 'Content-Type': 'application/json' } }
          );
        }
        continue;
      }
      const st = await stRes.json().catch(() => ({}));
      if (st.phase && st.phase !== lastPhase && phaseKeys[st.phase]) {
        lastPhase = st.phase;
        updatePrintTimer();
      }
      if (st.done || !st.running) {
        if (st.error) {
          return new Response(
            JSON.stringify({ status: 'error', detail: st.error }),
            { status: 502, statusText: 'Bad Gateway', headers: { 'Content-Type': 'application/json' } }
          );
        }
        const finalBody = st.result || { status: 'ok', file: data.file, filename: data.filename, printing: true };
        return new Response(
          JSON.stringify(finalBody),
          { status: 200, statusText: 'OK', headers: { 'Content-Type': 'application/json' } }
        );
      }
    }
    return new Response(
      JSON.stringify({ status: 'error', detail: 'Timed out waiting for print start' }),
      { status: 504, statusText: 'Gateway Timeout', headers: { 'Content-Type': 'application/json' } }
    );
  } finally {
    clearInterval(timerId);
  }
}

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
  if (typeof syncVarLayerVisibility === 'function') syncVarLayerVisibility();
}
tabFileBtn.addEventListener('click', () => setTab('file'));
tabScadBtn.addEventListener('click', () => setTab('scad'));

const varLayerLabel = document.getElementById('varLayerLabel');
const varLayerEnable = document.getElementById('varLayerEnable');
function syncVarLayerVisibility() {
  if (!varLayerLabel) return;
  const f = fileInput.files && fileInput.files[0];
  const is3mf = activeTab === 'file' && Boolean(f && f.name.toLowerCase().endsWith('.3mf'));
  varLayerLabel.style.display = is3mf ? '' : 'none';
  if (!is3mf && varLayerEnable) varLayerEnable.checked = false;
}
setTab('file');
syncVarLayerVisibility();

const sliceForm = document.getElementById('sliceForm');
const sliceBtn = document.getElementById('sliceBtn');
const statusBox = document.getElementById('statusBox');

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
  slotColor.title = color
    ? (window.t ? window.t('slot_color_title', { color }) : `Kolor: ${color}`)
    : (window.t ? window.t('slot_no_color') : 'Brak koloru w Spoolmanie');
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

// --- Skalowanie i wymiary ---
const uniformScale = document.getElementById('uniformScale');
const scalePct = document.getElementById('scalePct');
const dimX = document.getElementById('dimX');
const dimY = document.getElementById('dimY');
const dimZ = document.getElementById('dimZ');
let origDims = null;
let scaleFactors = { x: 1, y: 1, z: 1 };
let rotMat = [1, 0, 0, 0, 1, 0, 0, 0, 1];
let rotAngles = { x: 0, y: 0, z: 0 };
let autoDisabledOrient = false;

const _ROT_RX90 = [1, 0, 0, 0, 0, -1, 0, 1, 0];
const _ROT_RY90 = [0, 0, 1, 0, 1, 0, -1, 0, 0];
const _ROT_RZ90 = [0, -1, 0, 1, 0, 0, 0, 0, 1];
const _ROT_MUL3 = (a, b) => [
  a[0]*b[0] + a[1]*b[3] + a[2]*b[6], a[0]*b[1] + a[1]*b[4] + a[2]*b[7], a[0]*b[2] + a[1]*b[5] + a[2]*b[8],
  a[3]*b[0] + a[4]*b[3] + a[5]*b[6], a[3]*b[1] + a[4]*b[4] + a[5]*b[7], a[3]*b[2] + a[4]*b[5] + a[5]*b[8],
  a[6]*b[0] + a[7]*b[3] + a[8]*b[6], a[6]*b[1] + a[7]*b[4] + a[8]*b[7], a[6]*b[2] + a[7]*b[5] + a[8]*b[8],
];
const _ROT_POW3 = (base, n) => {
  let m = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let i = 0; i < (n % 4); i++) m = _ROT_MUL3(base, m);
  return m;
};
const _ROT_LOOKUP = new Map();
for (const rx of [0, 90, 180, 270]) {
  for (const ry of [0, 90, 180, 270]) {
    for (const rz of [0, 90, 180, 270]) {
      const m = _ROT_MUL3(_ROT_POW3(_ROT_RZ90, rz / 90), _ROT_MUL3(_ROT_POW3(_ROT_RY90, ry / 90), _ROT_POW3(_ROT_RX90, rx / 90)));
      const key = m.join(',');
      const score = ((rx ? 1 : 0) + (ry ? 1 : 0) + (rz ? 1 : 0)) * 1000 + rx + ry + rz;
      const prev = _ROT_LOOKUP.get(key);
      if (!prev || score < prev.score) _ROT_LOOKUP.set(key, { x: rx, y: ry, z: rz, score });
    }
  }
}

function updateScaleBadge() {
  const b = document.getElementById('scaleBadge');
  if (!b) return;
  const sx = Math.round((scaleFactors.x || 1) * 100);
  const sy = Math.round((scaleFactors.y || 1) * 100);
  const sz = Math.round((scaleFactors.z || 1) * 100);
  const scaleChanged = sx !== 100 || sy !== 100 || sz !== 100;
  const hasRot = Boolean(rotAngles.x || rotAngles.y || rotAngles.z);
  const parts = [];
  if (scaleChanged) {
    parts.push((sx === sy && sy === sz) ? `${sx}%` : `${sx}/${sy}/${sz}%`);
  }
  if (hasRot) {
    const r = [];
    if (rotAngles.x) r.push(`X ${rotAngles.x}°`);
    if (rotAngles.y) r.push(`Y ${rotAngles.y}°`);
    if (rotAngles.z) r.push(`Z ${rotAngles.z}°`);
    parts.push(r.join(' '));
  }
  if (parts.length) {
    b.textContent = parts.join(' · ');
    b.classList.add('active');
  } else if (origDims) {
    b.textContent = `${origDims.x.toFixed(0)}×${origDims.y.toFixed(0)}×${origDims.z.toFixed(0)} mm`;
    b.classList.remove('active');
  } else {
    b.textContent = '100%';
    b.classList.remove('active');
  }
}

function updateRotationUI() {
  const badge = document.getElementById('rotBadge');
  const resetBtn = document.getElementById('rotResetBtn');
  const hint = document.getElementById('rotHint');
  const hasRot = Boolean(rotAngles.x || rotAngles.y || rotAngles.z);
  const parts = [];
  if (rotAngles.x) parts.push(`X ${rotAngles.x}°`);
  if (rotAngles.y) parts.push(`Y ${rotAngles.y}°`);
  if (rotAngles.z) parts.push(`Z ${rotAngles.z}°`);
  if (badge) {
    badge.textContent = hasRot ? parts.join(' · ') : '0°';
    badge.classList.toggle('active', hasRot);
  }
  updateScaleBadge();
  if (resetBtn) resetBtn.disabled = !hasRot;
  if (hint) {
    const ao = document.querySelector('input[name="auto_orient"]');
    hint.style.display = (hasRot && ao && !ao.checked) ? 'block' : 'none';
  }
}

function resetRotationState(applyToViewer = false) {
  rotMat = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  rotAngles = { x: 0, y: 0, z: 0 };
  const ao = document.querySelector('input[name="auto_orient"]');
  if (autoDisabledOrient && ao) {
    ao.checked = true;
    autoDisabledOrient = false;
  }
  if (applyToViewer) {
    const v = activeTab === 'scad' ? scadViewer : modelViewer;
    const res = v?.applyCadRotation?.(rotMat);
    if (res) {
      origDims = res.dims;
      if (uniformScale.checked) {
        const f = scaleFactors.x || 1;
        dimX.value = (origDims.x * f).toFixed(1);
        dimY.value = (origDims.y * f).toFixed(1);
        dimZ.value = (origDims.z * f).toFixed(1);
      } else {
        scaleFactors = { x: 1, y: 1, z: 1 };
        scalePct.value = '100';
        dimX.value = origDims.x.toFixed(1);
        dimY.value = origDims.y.toFixed(1);
        dimZ.value = origDims.z.toFixed(1);
      }
      applyPreviewScale();
      if (res.geom) checkOverhangs(res.geom);
    }
  }
  updateRotationUI();
}

function rotateModelAxis(axis) {
  const step = axis === 'x' ? _ROT_RX90 : (axis === 'y' ? _ROT_RY90 : _ROT_RZ90);
  rotMat = _ROT_MUL3(step, rotMat);
  const entry = _ROT_LOOKUP.get(rotMat.join(','));
  rotAngles = entry ? { x: entry.x, y: entry.y, z: entry.z } : { x: 0, y: 0, z: 0 };
  const hasRot = Boolean(rotAngles.x || rotAngles.y || rotAngles.z);
  const ao = document.querySelector('input[name="auto_orient"]');
  if (hasRot && ao && ao.checked) {
    ao.checked = false;
    autoDisabledOrient = true;
  } else if (!hasRot && autoDisabledOrient && ao) {
    ao.checked = true;
    autoDisabledOrient = false;
  }
  const v = activeTab === 'scad' ? scadViewer : modelViewer;
  const res = v?.applyCadRotation?.(rotMat);
  if (res) {
    origDims = res.dims;
    if (uniformScale.checked) {
      const f = scaleFactors.x || 1;
      dimX.value = (origDims.x * f).toFixed(1);
      dimY.value = (origDims.y * f).toFixed(1);
      dimZ.value = (origDims.z * f).toFixed(1);
    } else {
      scaleFactors = { x: 1, y: 1, z: 1 };
      scalePct.value = '100';
      dimX.value = origDims.x.toFixed(1);
      dimY.value = origDims.y.toFixed(1);
      dimZ.value = origDims.z.toFixed(1);
    }
    applyPreviewScale();
    if (res.geom) checkOverhangs(res.geom);
  }
  updateRotationUI();
}

document.querySelectorAll('.rot-btn[data-rot-axis]').forEach((btn) => {
  btn.addEventListener('click', () => rotateModelAxis(btn.dataset.rotAxis));
});
document.getElementById('rotResetBtn')?.addEventListener('click', () => resetRotationState(true));
document.querySelector('input[name="auto_orient"]')?.addEventListener('change', () => {
  autoDisabledOrient = false;
  updateRotationUI();
});

function applyPreviewScale() {
  const v = activeTab === 'scad' ? scadViewer : modelViewer;
  if (v) v.setScale(scaleFactors.x, scaleFactors.y, scaleFactors.z);
  updateScaleBadge();
}

function initDims(dims) {
  origDims = dims;
  scaleFactors = { x: 1, y: 1, z: 1 };
  resetRotationState(false);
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

// --- Wspólny silnik Three.js ---
function createViewer(container) {
  container.innerHTML = '';
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x18181b);

  const w0 = container.clientWidth || 600;
  const h0 = container.clientHeight || 320;
  const camera = new THREE.PerspectiveCamera(45, w0 / h0, 0.1, 2000);
  camera.position.set(160, 140, 160);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(w0, h0);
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
      if (isMajor && mm > 0 && mm < lengthMm) ctx.fillText(String(mm), x, 22);
    }
    ctx.fillStyle = '#0a84ff';
    ctx.textAlign = flipDir ? 'right' : 'left';
    ctx.fillText(axisLabel + ' (mm)', flipDir ? wPx - 6 : 6, 22);
    const tex = new THREE.CanvasTexture(cv);
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false });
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
      if (isMajor && mm > 0 && mm < heightMm) ctx.fillText(String(mm), wPx - 22, y);
    }
    ctx.fillStyle = '#0a84ff';
    ctx.textBaseline = 'top';
    ctx.fillText('Z (mm)', wPx - 6, 4);
    const tex = new THREE.CanvasTexture(cv);
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(wMm, heightMm), mat);
    return { mesh, wMm };
  }

  const bedZ = Number(window.BED_Z || 260);
  const rZ = makeVerticalRuler(bedZ);
  rZ.mesh.position.set(-bedX / 2 - rZ.wMm / 2, bedZ / 2, -bedY / 2);
  scene.add(rZ.mesh);

  let objGroup = new THREE.Group();
  scene.add(objGroup);
  let currentObj = null;

  /* 3d_measure_tool */
  if (getComputedStyle(container).position === 'static') {
    container.style.position = 'relative';
  }
  const measureGroup = new THREE.Group();
  scene.add(measureGroup);
  const raycaster = new THREE.Raycaster();
  raycaster.params.Line.threshold = 1.5;

  let measureActive = false;
  let measurePts = [];
  let ptrDownPos = null;

  const measureBtn = document.createElement('button');
  measureBtn.type = 'button';
  measureBtn.className = 'viewer-measure-btn';
  measureBtn.textContent = '📏';
  measureBtn.title = window.t ? window.t('measure_toggle', 'Linijka 3D (pomiar)') : 'Linijka 3D (pomiar)';
  container.appendChild(measureBtn);

  const measureReadout = document.createElement('div');
  measureReadout.className = 'viewer-measure-readout';
  measureReadout.style.display = 'none';
  container.appendChild(measureReadout);

  function clearMeasure() {
    measurePts = [];
    while (measureGroup.children.length) {
      const ch = measureGroup.children.pop();
      if (ch.geometry) ch.geometry.dispose();
      if (ch.material) ch.material.dispose();
    }
    if (measureActive) {
      measureReadout.textContent = window.t ? window.t('measure_pick_a', 'Kliknij 1. punkt na modelu') : 'Kliknij 1. punkt na modelu';
      measureReadout.style.display = 'block';
    } else {
      measureReadout.style.display = 'none';
    }
  }

  function setMeasureActive(on) {
    measureActive = !!on;
    measureBtn.classList.toggle('active', measureActive);
    renderer.domElement.style.cursor = measureActive ? 'crosshair' : '';
    clearMeasure();
  }

  function addMeasureMarker(pt) {
    const camDist = camera.position.distanceTo(pt);
    const radius = Math.max(0.45, Math.min(2.2, camDist * 0.008));
    const mat = new THREE.MeshBasicMaterial({ color: 0x64d2ff, depthTest: false });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 12), mat);
    mesh.position.copy(pt);
    mesh.renderOrder = 999;
    measureGroup.add(mesh);
  }

  function addMeasureLine(p1, p2) {
    const geom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
    const mat = new THREE.LineBasicMaterial({ color: 0x64d2ff, depthTest: false });
    const line = new THREE.Line(geom, mat);
    line.renderOrder = 998;
    measureGroup.add(line);
  }

  function snapHitPoint(hit) {
    const pt = hit.point.clone();
    if (hit.object && hit.object.isMesh && hit.face && hit.object.geometry) {
      const pos = hit.object.geometry.attributes?.position;
      if (pos) {
        let best = null;
        let bestD = 1.2;
        const v = new THREE.Vector3();
        for (const idx of [hit.face.a, hit.face.b, hit.face.c]) {
          v.fromBufferAttribute(pos, idx).applyMatrix4(hit.object.matrixWorld);
          const d = v.distanceTo(pt);
          if (d < bestD) {
            bestD = d;
            best = v.clone();
          }
        }
        if (best) return best;
      }
    }
    return pt;
  }

  measureBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setMeasureActive(!measureActive);
  });

  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (!measureActive) return;
    ptrDownPos = { x: e.clientX, y: e.clientY };
  });

  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!measureActive || !ptrDownPos) return;
    const dxPx = e.clientX - ptrDownPos.x;
    const dyPx = e.clientY - ptrDownPos.y;
    ptrDownPos = null;
    if (Math.hypot(dxPx, dyPx) > 6) return;

    const rect = renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(objGroup.children, true);
    if (!hits.length) return;

    const pt = snapHitPoint(hits[0]);
    if (measurePts.length >= 2) {
      clearMeasure();
    }
    measurePts.push(pt);
    addMeasureMarker(pt);

    if (measurePts.length === 1) {
      measureReadout.textContent = window.t ? window.t('measure_pick_b', 'Kliknij 2. punkt') : 'Kliknij 2. punkt';
      measureReadout.style.display = 'block';
    } else if (measurePts.length === 2) {
      const [p1, p2] = measurePts;
      addMeasureLine(p1, p2);
      const dist = p1.distanceTo(p2);
      const dx = Math.abs(p2.x - p1.x);
      const dy = Math.abs(p2.z - p1.z);
      const dz = Math.abs(p2.y - p1.y);
      measureReadout.innerHTML =
        `<strong>${dist.toFixed(2)} mm</strong>` +
        ` <span>(ΔX ${dx.toFixed(1)} · ΔY ${dy.toFixed(1)} · ΔZ ${dz.toFixed(1)})</span>`;
      measureReadout.style.display = 'block';
    }
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && measureActive) {
      setMeasureActive(false);
    }
  });

  function fitObject(obj) {
    clearMeasure();
    objGroup.scale.set(1, 1, 1);
    objGroup.clear();
    currentObj = obj;
    obj.traverse((child) => {
      if (child.isMesh && child.geometry && !child.userData._baseGeom) {
        child.userData._baseGeom = child.geometry.clone();
      }
    });
    objGroup.add(obj);
    objGroup.updateMatrixWorld(true);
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

  function resize() {
    if (!container.clientWidth || !container.clientHeight) return;
    camera.aspect = container.clientWidth / container.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(container.clientWidth, container.clientHeight);
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);

  function animate() {
    requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  }
  animate();

  function applyCadRotation(m9) {
    if (!currentObj) return null;
    const prevScale = objGroup.scale.clone();
    objGroup.scale.set(1, 1, 1);
    currentObj.position.set(0, 0, 0);
    const mat4 = new THREE.Matrix4().set(
      m9[0], m9[1], m9[2], 0,
      m9[3], m9[4], m9[5], 0,
      m9[6], m9[7], m9[8], 0,
      0, 0, 0, 1
    );
    let firstGeom = null;
    currentObj.traverse((child) => {
      if (child.isMesh && child.userData._baseGeom) {
        const g = child.userData._baseGeom.clone();
        g.applyMatrix4(mat4);
        if (child.geometry && child.geometry !== child.userData._baseGeom) {
          child.geometry.dispose();
        }
        child.geometry = g;
        if (!firstGeom) firstGeom = g;
      }
    });
    objGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(currentObj);
    if (box.isEmpty()) {
      objGroup.scale.copy(prevScale);
      return null;
    }
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    currentObj.position.x -= center.x;
    currentObj.position.z -= center.z;
    currentObj.position.y -= box.min.y;
    controls.target.set(0, size.y / 2, 0);
    controls.update();
    objGroup.scale.copy(prevScale);
    return { dims: { x: size.x, y: size.z, z: size.y }, geom: firstGeom };
  }

  return { fitObject, resize, clear: () => { currentObj = null; objGroup.scale.set(1, 1, 1); objGroup.clear(); }, setScale: (sx, sy, sz) => objGroup.scale.set(sx, sz, sy), applyCadRotation };
}

let modelViewer = null;
let scadViewer = null;
let gcodeViewer = null;

// --- Detekcja nawisów ---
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
    delete overhangHint.dataset.area;
  }
}

// --- Kontroler 3 kroków i wspólnego artefaktu ---
let currentStep = 1;
let activeArtifact = null; // { source: 'sliced' | 'printer', ... }

const stepPills = [
  document.getElementById('stepPill1'),
  document.getElementById('stepPill2'),
  document.getElementById('stepPill3'),
];
const stepPanes = [
  document.getElementById('step1Pane'),
  document.getElementById('step2Pane'),
  document.getElementById('step3Pane'),
];

function updateStepperUI() {
  const hasArt = Boolean(activeArtifact);
  stepPills.forEach((pill, idx) => {
    const step = idx + 1;
    if (!pill) return;
    pill.disabled = step > 1 && !hasArt;
    pill.classList.toggle('active', step === currentStep);
    pill.classList.toggle('available', step !== currentStep && (step === 1 || hasArt));
  });
  stepPanes.forEach((pane, idx) => {
    if (pane) pane.classList.toggle('active', idx + 1 === currentStep);
  });
}

function goToStep(step) {
  if (step > 1 && !activeArtifact) return;
  currentStep = step;
  updateStepperUI();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (step !== 3 && typeof stopStep3Stream === 'function') stopStep3Stream();
  if (step === 2) {
    if (activeArtifact?.source === 'sliced' && !activeArtifact._plateLoaded) {
      loadSlicedPlate(activeArtifact.activePlateIndex || 1);
    } else if (gcodeViewer) {
      requestAnimationFrame(() => gcodeViewer.resize());
    }
  }
  if (step === 3) {
    renderStep3();
  }
}

stepPills[0]?.addEventListener('click', () => goToStep(1));
stepPills[1]?.addEventListener('click', () => goToStep(2));
stepPills[2]?.addEventListener('click', () => goToStep(3));

// --- Elementy Kroku 2 ---
// --- Kalkulacja kosztu wydruku (filament ze Spoolmana + prąd) ---
let pricingData = {
  currency: 'zł',
  electricity_price_kwh: 0,
  printer_avg_watts: 0,
  spool_cost_per_g: {},
};

async function loadPricing() {
  try {
    const r = await fetch('/api/pricing');
    if (!r.ok) return;
    const d = await r.json();
    pricingData = {
      currency: d.currency || 'zł',
      electricity_price_kwh: Number(d.electricity_price_kwh) || 0,
      printer_avg_watts: Number(d.printer_avg_watts) || 0,
      spool_cost_per_g: d.spool_cost_per_g || {},
    };
    updateStep2WeightWarn();
  if (activeArtifact?.baseMetaRows) renderMetaGrid(activeArtifact.baseMetaRows);
    if (currentStep === 3) renderStep3();
  } catch {}
}
window.loadPricing = loadPricing;
loadPricing();

function parseDurationSec(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val || '').trim();
  if (!s) return 0;
  if (/^\d+:\d{2}(:\d{2})?$/.test(s)) {
    const p = s.split(':').map(Number);
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  }
  let total = 0;
  const d = s.match(/(\d+(?:\.\d+)?)\s*d/i);
  const h = s.match(/(\d+(?:\.\d+)?)\s*h/i);
  const m = s.match(/(\d+(?:\.\d+)?)\s*m(?!s)/i);
  const sec = s.match(/(\d+(?:\.\d+)?)\s*s/i);
  if (d) total += parseFloat(d[1]) * 86400;
  if (h) total += parseFloat(h[1]) * 3600;
  if (m) total += parseFloat(m[1]) * 60;
  if (sec) total += parseFloat(sec[1]);
  return total;
}

function parseWeightGrams(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  const s = String(val || '').trim();
  if (!s) return 0;
  if (/\bm\b/i.test(s) && !/g/i.test(s)) return 0;
  const m = s.replace(',', '.').match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}

function fmtMoney(val, curr) {
  const lang = document.documentElement.lang || 'pl';
  const num = Number(val).toFixed(2);
  const formatted = lang.startsWith('pl') ? num.replace('.', ',') : num;
  if (curr === '$' || curr === '£') return `${curr}${formatted}`;
  return `${formatted} ${curr}`;
}

function calcPrintCost() {
  if (!activeArtifact) return null;
  const curr = pricingData.currency || 'zł';
  const weightG = Number(activeArtifact.est_weight_g) || parseWeightGrams(activeArtifact.est_weight);
  const timeSec = Number(activeArtifact.est_time_sec) || parseDurationSec(activeArtifact.est_time);

  const selOpt = (step2SlotSelect && step2SlotSelect.options.length)
    ? step2SlotSelect.options[step2SlotSelect.selectedIndex]
    : (slotSelect && slotSelect.options.length ? slotSelect.options[slotSelect.selectedIndex] : null);
  const spoolId = selOpt?.dataset?.spoolId || '';
  const rawDatasetPrice = Number(selOpt?.dataset?.unitPrice);
  const costPerG = (spoolId && typeof pricingData.spool_cost_per_g?.[String(spoolId)] === 'number')
    ? pricingData.spool_cost_per_g[String(spoolId)]
    : (Number.isFinite(rawDatasetPrice) && rawDatasetPrice > 0 ? rawDatasetPrice : null);

  const filamentCost = (weightG > 0 && typeof costPerG === 'number' && costPerG > 0)
    ? weightG * costPerG
    : null;
  const watts = pricingData.printer_avg_watts || 0;
  const kwhPrice = pricingData.electricity_price_kwh || 0;
  const powerEnabled = watts > 0 && kwhPrice > 0;
  const powerCost = (powerEnabled && timeSec > 0)
    ? (timeSec / 3600) * (watts / 1000) * kwhPrice
    : null;

  if (filamentCost === null && powerCost === null) return null;

  const tr = (k, fb, vars) => (window.t ? window.t(k, vars) : fb);
  const totalVal = (filamentCost || 0) + (powerCost || 0);
  const hasFullTotal = filamentCost !== null;
  const step2Label = hasFullTotal
    ? (powerCost !== null ? `~${fmtMoney(totalVal, curr)}` : fmtMoney(totalVal, curr))
    : `~${fmtMoney(totalVal, curr)} (${tr('cost_power_only', 'prąd')})`;

  return {
    currency: curr,
    watts,
    filamentCost,
    powerCost,
    totalVal,
    hasFullTotal,
    step2Label,
    filamentText: filamentCost !== null
      ? fmtMoney(filamentCost, curr)
      : tr('summary_cost_no_price', 'brak ceny w Spoolmanie'),
    powerText: powerCost !== null ? `~${fmtMoney(powerCost, curr)}` : null,
    totalText: hasFullTotal
      ? (powerCost !== null ? `~${fmtMoney(totalVal, curr)}` : fmtMoney(totalVal, curr))
      : `~${fmtMoney(totalVal, curr)} (+ ${tr('summary_filament_short', 'filament')})`,
  };
}

const step2SourceBadge = document.getElementById('step2SourceBadge');
const step2FileName = document.getElementById('step2FileName');
const step2ThumbWrap = document.getElementById('step2ThumbWrap');
const step2Thumb = document.getElementById('step2Thumb');
const step2MetaGrid = document.getElementById('step2MetaGrid');
const step2SlotBox = document.getElementById('step2SlotBox');
const step2SlotColor = document.getElementById('step2SlotColor');
const step2SlotSelect = document.getElementById('step2SlotSelect');
const step2SlotHint = document.getElementById('step2SlotHint');
const step2MatWarn = document.getElementById('step2MatWarn');
const step2WeightWarn = document.getElementById('step2WeightWarn');
const step2ReadonlyNote = document.getElementById('step2ReadonlyNote');
const plateTabs = document.getElementById('plateTabs');
const largeGcodeBar = document.getElementById('largeGcodeBar');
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
  }
}

layerSlider.addEventListener('input', () => {
  updateGcodeLayers(parseInt(layerSlider.value, 10));
});

function materialsCompatible(slotMat, targetMat) {
  const norm = (s) => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const a = norm(slotMat), b = norm(targetMat);
  if (!a || !b) return true;
  if (a === b) return true;
  for (const base of ['PLA', 'PETG', 'ABS', 'ASA', 'TPU', 'PA', 'PC']) {
    if (a.startsWith(base) && b.startsWith(base)) return true;
  }
  return false;
}

const SLOT_FALLBACK_COLORS = ['#30d158', '#0a84ff', '#ff9f0a', '#bf5af2'];

function _escHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function getSlotMeta(slotIdx) {
  const idx = Math.max(0, Math.min(3, Number(slotIdx) || 0));
  const opt = slotSelect ? Array.from(slotSelect.options).find((o) => Number(o.value) === idx) : null;
  const rawColor = (opt?.dataset?.color || '').trim();
  const color = rawColor
    ? (rawColor.startsWith('#') ? rawColor : `#${rawColor}`)
    : SLOT_FALLBACK_COLORS[idx % SLOT_FALLBACK_COLORS.length];
  const label = opt ? opt.textContent.trim() : `Slot ${idx + 1} (T${idx})`;
  const material = (opt?.dataset?.material || '').trim();
  return { idx, color, label, material };
}

function syncStep2MultiSlotUI(plateObj = null) {
  const msBox = document.getElementById('step2MultiSlotSummary');
  if (!step2SlotBox || !msBox) return;
  const isMulti = Boolean(plateObj ? plateObj.multi_slot : activeArtifact?.multi_slot);
  const usedSlots = (plateObj && Array.isArray(plateObj.used_slots))
    ? plateObj.used_slots
    : (Array.isArray(activeArtifact?.used_slots) ? activeArtifact.used_slots : []);
  const singleRow = step2SlotBox.querySelector('.slot-row');
  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);

  if (isMulti && usedSlots.length > 1) {
    step2SlotBox.style.display = 'block';
    if (singleRow) singleRow.style.display = 'none';
    if (step2SlotHint) step2SlotHint.style.display = 'none';
    if (step2MatWarn) step2MatWarn.style.display = 'none';
    if (step2WeightWarn) step2WeightWarn.style.display = 'none';

    const chips = usedSlots.map((s) => {
      const m = getSlotMeta(s);
      return `<span class="ms-slot-pill"><i class="ms-slot-dot" style="background:${_escHtml(m.color)};"></i><strong>T${m.idx}</strong><span>${_escHtml(m.label)}</span></span>`;
    }).join('');
    msBox.innerHTML =
      `<div class="ms-slot-pills">${chips}</div>` +
      `<div class="ms-slot-note">${_escHtml(tr('step2_multislot_note', 'Wydruk wieloslotowy — sloty przypisane per obiekt. Przy starcie Orclipper zsynchronizuje użyte sloty z Qidi Boxem i zachowa zmiany T0–T3 w G-code.'))}</div>`;
    msBox.style.display = 'block';
  } else {
    msBox.style.display = 'none';
    msBox.innerHTML = '';
    if (singleRow) singleRow.style.display = '';
    if (step2SlotHint) step2SlotHint.style.display = '';
  }
}

function renderStep2PlatePlan(plateObj) {
  const box = document.getElementById('step2PlatePlanBox');
  const svg = document.getElementById('step2PlanSvg');
  const listEl = document.getElementById('step2PlanList');
  const badgesEl = document.getElementById('step2PlanBadges');
  const warnEl = document.getElementById('step2PlanWarn');
  if (!box || !svg || !listEl || !badgesEl) return;

  const plan = plateObj && plateObj.plate_plan ? plateObj.plate_plan : null;
  const objs = plan && Array.isArray(plan.objects) ? plan.objects : [];
  const shouldShow = Boolean(
    plan && (objs.length > 1 || plan.multi_slot || plan.print_sequence === 'by_object')
  );
  if (!shouldShow) {
    box.style.display = 'none';
    return;
  }

  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);
  const isByObj = plan.print_sequence === 'by_object';
  const tc = Number(plan.tool_changes || 0);

  const badgeParts = [
    `<span class="plan-pill ${isByObj ? 'is-byobj' : ''}">${_escHtml(isByObj ? tr('seq_by_object', 'Obiekt po obiekcie') : tr('seq_by_layer', 'Warstwa po warstwie'))}</span>`,
  ];
  if (plan.multi_slot || tc > 0) {
    const tcTxt = tc === 1
      ? tr('plan_tool_change_1', '1 zmiana filamentu')
      : `${tc} ${tr('plan_tool_changes_n', 'zmian filamentu')}`;
    badgeParts.push(`<span class="plan-pill ${tc <= 3 ? 'is-ok' : 'is-warn'}">${_escHtml(tcTxt)}</span>`);
  }
  badgesEl.innerHTML = badgeParts.join('');

  const cWarns = Array.isArray(plan.clearance_warnings) ? plan.clearance_warnings : [];
  if (warnEl) {
    if (cWarns.length) {
      warnEl.textContent = `${tr('plan_clearance_warn', '⚠️ Uwaga — ryzyko kolizji karetki (> 47 mm przed wyższym obiektem)')}: ${cWarns.join(', ')}`;
      warnEl.style.display = 'block';
    } else if (!isByObj && tc >= 10) {
      warnEl.textContent = tr('plan_many_changes_warn', '⚠️ Wiele zmian filamentu w trybie Warstwa po warstwie — rozważ Obiekt po obiekcie, aby zredukować czas i odpady.');
      warnEl.style.display = 'block';
    } else {
      warnEl.style.display = 'none';
      warnEl.textContent = '';
    }
  }

  const w = Number(window.BED_X || 270);
  const h = Number(window.BED_Y || 270);
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

  const parts = [];
  parts.push('<defs><marker id="planArrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#ffd60a" opacity="0.85"/></marker></defs>');
  for (let gx = 30; gx < w; gx += 30) {
    parts.push(`<line x1="${gx}" y1="0" x2="${gx}" y2="${h}" stroke="#26262d" stroke-width="0.6" />`);
  }
  for (let gy = 30; gy < h; gy += 30) {
    parts.push(`<line x1="0" y1="${gy}" x2="${w}" y2="${gy}" stroke="#26262d" stroke-width="0.6" />`);
  }

  const centers = [];
  objs.forEach((o, i) => {
    const slotMeta = getSlotMeta(o.tool);
    const poly = Array.isArray(o.polygon) ? o.polygon : [];
    const ctr = Array.isArray(o.center) && o.center.length >= 2 ? o.center : null;
    let cx = w * 0.5, cy = h * 0.5, span = 18;

    if (poly.length >= 3) {
      let minPx = Infinity, maxPx = -Infinity, minPy = Infinity, maxPy = -Infinity;
      const pts = poly.map((pt) => {
        const sx = Number(pt[0]);
        const sy = h - Number(pt[1]);
        if (sx < minPx) minPx = sx;
        if (sx > maxPx) maxPx = sx;
        if (sy < minPy) minPy = sy;
        if (sy > maxPy) maxPy = sy;
        return `${sx.toFixed(1)},${sy.toFixed(1)}`;
      }).join(' ');
      cx = (minPx + maxPx) / 2;
      cy = (minPy + maxPy) / 2;
      span = Math.min(maxPx - minPx, maxPy - minPy);
      parts.push(`<polygon points="${pts}" fill="${_escHtml(slotMeta.color)}" fill-opacity="0.30" stroke="${_escHtml(slotMeta.color)}" stroke-width="1.6" stroke-linejoin="round" />`);
    } else if (ctr) {
      cx = Number(ctr[0]);
      cy = h - Number(ctr[1]);
      parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10" fill="${_escHtml(slotMeta.color)}" fill-opacity="0.30" stroke="${_escHtml(slotMeta.color)}" stroke-width="1.6" />`);
    }
    centers.push({ cx, cy, order: o.order || (i + 1), span });
  });

  if (isByObj && centers.length > 1) {
    for (let i = 0; i < centers.length - 1; i++) {
      const a = centers[i], b = centers[i + 1];
      const dx = b.cx - a.cx, dy = b.cy - a.cy;
      const dist = Math.hypot(dx, dy);
      if (dist > 14) {
        const pad = Math.min(10, dist * 0.22);
        const x1 = a.cx + (dx / dist) * pad;
        const y1 = a.cy + (dy / dist) * pad;
        const x2 = b.cx - (dx / dist) * pad;
        const y2 = b.cy - (dy / dist) * pad;
        parts.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#ffd60a" stroke-opacity="0.75" stroke-width="1.4" stroke-dasharray="4 3" marker-end="url(#planArrow)" />`);
      }
    }
  }

  centers.forEach((c) => {
    const fs = Math.max(5.5, Math.min(11, c.span * 0.52));
    parts.push(`<text x="${c.cx.toFixed(1)}" y="${(c.cy + fs * 0.35).toFixed(1)}" text-anchor="middle" font-size="${fs.toFixed(1)}" fill="#ffffff" stroke="#121215" stroke-width="${(fs * 0.28).toFixed(2)}" paint-order="stroke" font-weight="800">#${c.order}</text>`);
  });

  svg.innerHTML = parts.join('');

  listEl.innerHTML = objs.map((o, i) => {
    const sm = getSlotMeta(o.tool);
    return (
      `<div class="step2-plan-item">` +
        `<span class="step2-plan-ord">#${o.order || (i + 1)}</span>` +
        `<i class="ms-slot-dot" style="background:${_escHtml(sm.color)};"></i>` +
        `<div class="step2-plan-item-txt">` +
          `<div class="step2-plan-item-name">${_escHtml(o.label || o.name)}</div>` +
          `<div class="step2-plan-item-sub">T${sm.idx} · ${_escHtml(sm.label)}</div>` +
        `</div>` +
      `</div>`
    );
  }).join('');

  box.style.display = 'block';
}

function populateStep2Slots() {
  if (!step2SlotBox || !step2SlotSelect) return;
  if (!window.HAS_SPOOLMAN || !slotSelect || !slotSelect.options.length || !activeArtifact) {
    step2SlotBox.style.display = 'none';
    return;
  }
  step2SlotBox.style.display = 'block';
  step2SlotSelect.innerHTML = '';
  for (const opt of slotSelect.options) {
    const o = document.createElement('option');
    o.value = opt.value;
    o.textContent = opt.textContent;
    o.dataset.material = opt.dataset.material || '';
    o.dataset.color = opt.dataset.color || '';
    o.dataset.spoolId = opt.dataset.spoolId || '';
    o.dataset.unitPrice = opt.dataset.unitPrice || '';
    o.dataset.remaining = opt.dataset.remaining || '';
    step2SlotSelect.appendChild(o);
  }
  const desired = activeArtifact.slot;
  if (desired !== null && desired !== undefined && [...step2SlotSelect.options].some(o => o.value === String(desired))) {
    step2SlotSelect.value = String(desired);
  } else {
    step2SlotSelect.value = slotSelect.value;
    activeArtifact.slot = Number(step2SlotSelect.value);
  }
  updateStep2SlotUI();
  syncStep2MultiSlotUI();
  if (!activeArtifact?.plate_plan) renderStep2PlatePlan(null);
}

function updateStep2SlotUI() {
  if (!activeArtifact || !step2SlotSelect) return;
  const chosen = Number(step2SlotSelect.value);
  activeArtifact.slot = chosen;
  const chosenOpt = step2SlotSelect.options[step2SlotSelect.selectedIndex];
  const color = chosenOpt?.dataset?.color || '';
  if (step2SlotColor) step2SlotColor.style.backgroundColor = color || '#2a2a2e';

  const slotMat = chosenOpt?.dataset?.material || '';
  const targetMat = activeArtifact.materialType || '';

  if (activeArtifact.source === 'printer') {
    const det = activeArtifact.detectedSlot;
    const parts = [];
    if (det !== null && det !== undefined) {
      parts.push(window.t ? window.t('file_slot_detected', { slot: det + 1, idx: det }) : `Zapisany w G-code: Slot ${det + 1} (T${det}).`);
      if (chosen !== det) {
        parts.push(window.t ? window.t('file_slot_remap_note') : 'Wybrano inny slot niż w pliku — zostanie utworzona kopia z nowym slotem.');
      }
    } else {
      parts.push(window.t ? window.t('file_slot_unknown') : 'Nie wykryto slotu w G-code — użyje wybranego.');
    }
    if (step2SlotHint) step2SlotHint.textContent = parts.join(' ');
  } else {
    if (step2SlotHint) {
      step2SlotHint.textContent = window.t
        ? window.t('sliced_slot_hint', { slot: chosen + 1, idx: chosen })
        : `Wydruk zostanie wysłany dla Slot ${chosen + 1} (T${chosen}).`;
    }
  }

  if (step2MatWarn) {
    if (targetMat && slotMat && !materialsCompatible(slotMat, targetMat)) {
      step2MatWarn.textContent = window.t
        ? window.t('file_slot_mismatch', { slotMat, fileMat: targetMat })
        : `⚠ Materiał w wybranym slocie (${slotMat}) różni się od materiału profilu/pliku (${targetMat}).`;
      step2MatWarn.style.display = 'block';
    } else {
      step2MatWarn.style.display = 'none';
      step2MatWarn.textContent = '';
    }
  }
  if (activeArtifact?.baseMetaRows) renderMetaGrid(activeArtifact.baseMetaRows);
}
step2SlotSelect?.addEventListener('change', updateStep2SlotUI);

function updateStep2WeightWarn() {
  if (!step2WeightWarn) return;
  step2WeightWarn.classList.remove('warn-err');
  if (!activeArtifact) {
    step2WeightWarn.style.display = 'none';
    step2WeightWarn.textContent = '';
    return;
  }
  const selOpt = (step2SlotSelect && step2SlotSelect.options.length)
    ? step2SlotSelect.options[step2SlotSelect.selectedIndex]
    : (slotSelect && slotSelect.options.length ? slotSelect.options[slotSelect.selectedIndex] : null);
  const rawRem = selOpt?.dataset?.remaining;
  if (rawRem === undefined || rawRem === '') {
    step2WeightWarn.style.display = 'none';
    step2WeightWarn.textContent = '';
    return;
  }
  const remG = Number(rawRem);
  const weightG = Number(activeArtifact.est_weight_g) || parseWeightGrams(activeArtifact.est_weight);
  if (!Number.isFinite(remG) || !Number.isFinite(weightG) || weightG <= 0) {
    step2WeightWarn.style.display = 'none';
    step2WeightWarn.textContent = '';
    return;
  }

  const fmtG = (v) => (v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10));
  const tr = (k, fb, vars) => (window.t ? window.t(k, vars) : fb);

  if (remG < weightG) {
    const diff = weightG - remG;
    step2WeightWarn.classList.add('warn-err');
    step2WeightWarn.textContent = tr(
      'weight_warn_short',
      `⛔ Za mało filamentu w wybranym slocie: potrzeba ~${fmtG(weightG)} g, na szpuli zostało ${fmtG(remG)} g (brakuje ~${fmtG(diff)} g).`,
      { need: fmtG(weightG), rem: fmtG(remG), diff: fmtG(diff) }
    );
    step2WeightWarn.style.display = 'block';
    return;
  }

  const margin = remG - weightG;
  if (margin < 15) {
    step2WeightWarn.textContent = tr(
      'weight_warn_tight',
      `⚠ Filament na styk: potrzeba ~${fmtG(weightG)} g, na szpuli zostało ${fmtG(remG)} g (zostanie tylko ~${fmtG(margin)} g zapasu).`,
      { need: fmtG(weightG), rem: fmtG(remG), margin: fmtG(margin) }
    );
    step2WeightWarn.style.display = 'block';
    return;
  }

  const plates = Array.isArray(activeArtifact.plates) ? activeArtifact.plates : [];
  if (plates.length > 1) {
    const totalPlatesG = plates.reduce((acc, pl) => {
      const pw = Number(pl.est_weight_g) || parseWeightGrams(pl.est_weight) || 0;
      return acc + pw;
    }, 0);
    if (totalPlatesG > remG) {
      step2WeightWarn.textContent = tr(
        'weight_warn_multiplate',
        `⚠ Bieżący stół się zmieści (~${fmtG(weightG)} g z ${fmtG(remG)} g), ale na wszystkie stoły projektu (~${fmtG(totalPlatesG)} g) zabraknie filamentu na tej szpuli.`,
        { need: fmtG(weightG), rem: fmtG(remG), total: fmtG(totalPlatesG) }
      );
      step2WeightWarn.style.display = 'block';
      return;
    }
  }

  step2WeightWarn.style.display = 'none';
  step2WeightWarn.textContent = '';
}

function renderMetaGrid(rows) {
  if (!step2MetaGrid) return;
  if (activeArtifact) activeArtifact.baseMetaRows = rows;
  updateStep2WeightWarn();
  const allRows = [...rows];
  const cost = calcPrintCost();
  if (cost && cost.step2Label) {
    const tr = (k, fb) => (window.t ? window.t(k) : fb);
    const costParts = [`${tr('meta_cost_filament', 'Filament')}: ${cost.filamentText}`];
    if (cost.powerText) costParts.push(`${tr('meta_cost_power', 'Prąd')}: ${cost.powerText}`);
    allRows.push([tr('meta_cost', 'Szac. koszt'), cost.step2Label, costParts.join(' · ')]);
  }
  step2MetaGrid.innerHTML = '';
  for (const [k, v, sub] of allRows) {
    if (!v) continue;
    const cell = document.createElement('div');
    cell.className = 'meta-cell';
    cell.innerHTML = `<div class="meta-cell-k">${k}</div><div class="meta-cell-v" title="${String(v).replaceAll('"', '&quot;')}">${v}</div>`;
    if (sub) {
      cell.title = sub;
      const subEl = document.createElement('span');
      subEl.className = 'meta-sub';
      subEl.textContent = sub;
      cell.appendChild(subEl);
    }
    step2MetaGrid.appendChild(cell);
  }
}

function renderPlateTabs() {
  if (!activeArtifact || activeArtifact.source !== 'sliced') {
    plateTabs.style.display = 'none';
    plateTabs.innerHTML = '';
    return;
  }
  const plates = activeArtifact.plates || [];
  const qAllBtn = document.getElementById('step2QueueAllBtn');
  if (plates.length <= 1) {
    plateTabs.style.display = 'none';
    plateTabs.innerHTML = '';
    if (qAllBtn) qAllBtn.style.display = 'none';
    return;
  }
  if (qAllBtn) {
    const tr = (k, fb, vars) => (window.t ? window.t(k, vars) : fb);
    const queuedSet = activeArtifact.queuedPlates || new Set();
    const remaining = plates.filter((p) => !queuedSet.has(p.index)).length;
    qAllBtn.style.display = 'block';
    qAllBtn.disabled = remaining === 0;
    qAllBtn.textContent = remaining === 0
      ? tr('btn_queue_all_plates_done', '✓ Wszystkie stoły dodane do kolejki')
      : tr('btn_queue_all_plates_count', `Wyślij wszystkie stoły do kolejki (${remaining}/${plates.length})`, { count: remaining, total: plates.length });
  }
  plateTabs.style.display = 'flex';
  plateTabs.innerHTML = '';
  for (const pl of plates) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'plate-tab' + (pl.index === activeArtifact.activePlateIndex ? ' active' : '') + (activeArtifact.sentPlates.has(pl.index) ? ' sent' : '');
    const meta = [pl.est_time, pl.est_weight].filter(Boolean).join(' · ');
    btn.textContent = `Stół ${pl.index}` + (meta ? ` (${meta})` : '') + (activeArtifact.sentPlates.has(pl.index) ? ' ✓' : '');
    btn.addEventListener('click', () => loadSlicedPlate(pl.index));
    plateTabs.appendChild(btn);
  }
}

async function renderGcodeUrlIntoStep2(gcodeUrl, sizeMb, displayFile, statsText, forcePreview = false, cacheKey = null) {
  if (!gcodeViewer) gcodeViewer = createViewer(document.getElementById('gcodeCanvas'));
  document.getElementById('gcodeStats').textContent = statsText || '';
  const artRef = activeArtifact;

  if (cacheKey && artRef?.plateCache?.has(cacheKey)) {
    largeGcodeBar.style.display = 'none';
    const cachedObj = artRef.plateCache.get(cacheKey);
    gcodeViewer.clear();
    gcodeViewer.fitObject(cachedObj);
    setupLayerSlider(cachedObj);
    return;
  }

  const sz = Number(sizeMb || 0);
  if (!forcePreview && sz > 30) {
    gcodeViewer.clear();
    layerBar.style.display = 'none';
    largeGcodeBar.style.display = 'flex';
    if (sz > 200) {
      largeGcodeBar.innerHTML = `<span>${window.t ? window.t('gcode_too_large', { size: sz }) : `Plik G-code ma ${sz} MB (powyżej limitu podglądu 200 MB).`}</span>`;
    } else {
      largeGcodeBar.innerHTML = `<span>${window.t ? window.t('gcode_large_prompt', { size: sz }) : `Plik G-code jest duży (${sz} MB). Wygenerować podgląd 3D?`}</span><button type="button" id="forcePreviewBtn" class="btn-secondary">${window.t ? window.t('btn_generate_preview') : 'Wygeneruj podgląd 3D'}</button>`;
      document.getElementById('forcePreviewBtn')?.addEventListener('click', () => {
        renderGcodeUrlIntoStep2(gcodeUrl, sizeMb, displayFile, statsText, true, cacheKey);
      });
    }
    return;
  }

  largeGcodeBar.style.display = 'none';
  gcodeViewer.clear();
  layerBar.style.display = 'none';
  setStatus('info', 'status_loading_gcode', { size: sz || '?' });

  try {
    let req = cacheKey ? artRef?.platePromises?.get(cacheKey) : null;
    if (!req) {
      req = fetch(gcodeUrl)
        .then(r => {
          if (!r.ok) throw new Error(r.statusText);
          return r.text();
        })
        .then(gcodeText => {
          const gObj = new GCodeLoader().parse(gcodeText);
          gObj.rotation.x = -Math.PI / 2;
          if (cacheKey && activeArtifact === artRef) artRef.plateCache.set(cacheKey, gObj);
          return gObj;
        })
        .finally(() => {
          if (cacheKey) artRef?.platePromises?.delete(cacheKey);
        });
      if (cacheKey) artRef?.platePromises?.set(cacheKey, req);
    }
    const gObj = await req;
    if (activeArtifact !== artRef) return;
    gcodeViewer.clear();
    gcodeViewer.fitObject(gObj);
    setupLayerSlider(gObj);
    setStatus('ok', 'status_plate_loaded', { prefix: '', file: displayFile, meta: statsText ? ` (${statsText})` : '' });
  } catch (err) {
    if (activeArtifact === artRef) {
      setStatus('err', 'status_connection_error', { error: err.message });
    }
  }
}

function formatPlateTemps(t) {
  if (!t || typeof t !== 'object') return '';
  const tr = (k, fb) => (window.t ? window.t(k) : fb);
  const parts = [];
  if (t.nozzle || t.nozzle_first) {
    const nVal = (t.nozzle_first && t.nozzle && t.nozzle_first !== t.nozzle)
      ? `${t.nozzle_first}→${t.nozzle}°C`
      : `${t.nozzle || t.nozzle_first}°C`;
    parts.push(`${tr('temp_nozzle_short', 'Dysza')} ${nVal}`);
  }
  if (t.bed || t.bed_first) {
    const bVal = (t.bed_first && t.bed && t.bed_first !== t.bed)
      ? `${t.bed_first}→${t.bed}°C`
      : `${t.bed || t.bed_first}°C`;
    parts.push(`${tr('temp_bed_short', 'Stół')} ${bVal}`);
  }
  if (t.chamber && Number(t.chamber) > 0) {
    parts.push(`${tr('temp_chamber_short', 'Komora')} ${t.chamber}°C`);
  }
  return parts.join(' · ');
}

async function loadSlicedPlate(plateIdx, forcePreview = false) {
  if (!activeArtifact || activeArtifact.source !== 'sliced') return;
  activeArtifact._plateLoaded = true;
  const pl = activeArtifact.plates.find(x => x.index === plateIdx) || activeArtifact.plates[0];
  activeArtifact.activePlateIndex = pl.index;
  activeArtifact.file = pl.file;
  activeArtifact.est_time = pl.est_time;
  activeArtifact.est_weight = pl.est_weight;
  activeArtifact.est_time_sec = parseDurationSec(pl.est_time);
  activeArtifact.est_weight_g = parseWeightGrams(pl.est_weight);
  activeArtifact.plate_plan = pl.plate_plan || null;
  activeArtifact.multi_slot = Boolean(pl.multi_slot);
  activeArtifact.used_slots = Array.isArray(pl.used_slots) ? pl.used_slots : null;
  activeArtifact.tool_changes = Number(pl.tool_changes || 0);
  renderStep2PlatePlan(pl);
  syncStep2MultiSlotUI(pl);

  step2FileName.textContent = pl.file;
  const sp = [];
  if (pl.est_time) sp.push('Czas: ' + pl.est_time);
  if (pl.est_weight) sp.push('Waga: ' + pl.est_weight);
  const tr = (k, fb) => (window.t ? window.t(k) : fb);
  const tempsStr = formatPlateTemps(pl.temps);
  activeArtifact.tempsLabel = tempsStr;
  renderMetaGrid([
    [tr('meta_time', 'Czas'), pl.est_time],
    [tr('meta_weight', 'Waga'), pl.est_weight],
    [tr('meta_temps', 'Temperatury'), tempsStr],
    [tr('summary_filament', 'Filament'), activeArtifact.filamentLabel],
    [tr('summary_process', 'Proces'), activeArtifact.processLabel],
    ...(activeArtifact.printerModel ? [[tr('meta_printer', 'Drukarka'), activeArtifact.printerModel]] : []),
    [tr('meta_size', 'Rozmiar'), `${pl.size_mb} MB`],
  ]);
  renderPlateTabs();
  await renderGcodeUrlIntoStep2(pl.gcode_url, pl.size_mb, pl.file, sp.join(' | '), forcePreview, pl.index);
}

function fmtDur(sec) {
  const s = Math.round(Number(sec) || 0);
  if (s <= 0) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : (m > 0 ? `${m}m` : `${s}s`);
}

async function openUploadedGcodeInStep2(file) {
  const tr = (k, fb) => (window.t ? window.t(k) : fb);
  setStatus('info', 'status_gcode_loading');
  if (sliceBtn) sliceBtn.disabled = true;
  try {
    const fd = new FormData();
    fd.append('file', file, file.name);
    fd.append('slot', String(slotSelect?.value || 0));
    const res = await fetch('/upload-gcode', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) {
      setStatus('err', 'status_slice_error', { error: data.stderr || data.status || res.statusText });
      return;
    }

    const filLabel = data.filament_label || '';
    const procLabel = data.process_label || '';
    const matMatch = filLabel.match(/\b(PLA\+?|PETG|ABS|ASA|TPU|PA12?-CF|PA|PC)\b/i);
    let chosenSlot = Number(slotSelect?.value || 0);
    if (
      data.detected_slot !== null &&
      data.detected_slot !== undefined &&
      [...(step2SlotSelect?.options || [])].some((o) => o.value === String(data.detected_slot))
    ) {
      chosenSlot = Number(data.detected_slot);
    }

    activeArtifact = {
      source: 'sliced',
      uploadedGcode: true,
      job_id: data.job_id,
      project_id: null,
      file: data.file,
      plates: data.plates,
      activePlateIndex: 1,
      slot: chosenSlot,
      detectedSlot: data.detected_slot ?? null,
      filamentLabel: filLabel,
      processLabel: procLabel,
      printerModel: data.printer_model || '',
      materialType: matMatch ? matMatch[1].toUpperCase() : '',
      est_time: data.est_time || '',
      est_weight: data.est_weight || '',
      sentPlates: new Set(),
      plateCache: new Map(),
      platePromises: new Map(),
    };

    step2SourceBadge.textContent = tr('source_uploaded_gcode', 'Wgrany G-code');
    step2SourceBadge.className = 'source-pill printer';
    step2ThumbWrap.style.display = 'none';
    step2ReadonlyNote.style.display = 'block';
    populateStep2Slots();
    setStatus('ok', 'status_gcode_loaded', { name: data.file });
    goToStep(2);
    await loadSlicedPlate(1);
    if (data.printer_warning && window.uiAlert) {
      window.uiAlert(data.printer_warning, {
        title: tr('gcode_printer_warn_title', 'Uwaga — inny profil drukarki'),
      });
    }
  } catch (err) {
    console.error('[Orclipper]', err);
    setStatus('err', 'status_connection_error', { error: err.message });
  } finally {
    if (sliceBtn) sliceBtn.disabled = false;
  }
}

window.openPrinterGcodeInStep2 = async (path, sizeMb) => {
  const tr = (k, fb) => (window.t ? window.t(k) : fb);
  activeArtifact = {
    source: 'printer',
    file: path,
    sizeMb: sizeMb,
    slot: Number(slotSelect?.value || 0),
    detectedSlot: null,
    materialType: '',
    materialLabel: '',
    tempsLabel: '',
    est_time: '',
    est_weight: '',
  };

  step2SourceBadge.textContent = tr('source_printer', 'Plik z drukarki');
  step2SourceBadge.className = 'source-pill printer';
  step2FileName.textContent = path;
  step2ThumbWrap.style.display = 'none';
  step2Thumb.src = '';
  step2ReadonlyNote.style.display = 'block';
  plateTabs.style.display = 'none';
  const _qaHide = document.getElementById('step2QueueAllBtn');
  if (_qaHide) _qaHide.style.display = 'none';
  populateStep2Slots();
  renderMetaGrid([[tr('meta_size', 'Rozmiar'), `${sizeMb} MB`]]);
  goToStep(2);

  // Równolegle pobierz metadane + wyrenderuj 3D G-code
  const rawUrl = `/api/printer/gcodes/raw?filename=${encodeURIComponent(path)}`;
  renderGcodeUrlIntoStep2(rawUrl, sizeMb, path, `${sizeMb} MB`, false, null);

  try {
    const r = await fetch(`/api/printer/gcodes/metadata?filename=${encodeURIComponent(path)}`);
    const m = await r.json();
    if (!r.ok || !activeArtifact || activeArtifact.file !== path) return;

    if (m.thumbnail_url) {
      step2Thumb.onload = () => { step2ThumbWrap.style.display = 'block'; };
      step2Thumb.onerror = () => { step2ThumbWrap.style.display = 'none'; };
      step2Thumb.src = m.thumbnail_url;
    }

    const dur = fmtDur(m.estimated_time);
    const weightStr = m.filament_weight_total
      ? `${Number(m.filament_weight_total).toFixed(1)} g`
      : (m.filament_total ? `${(Number(m.filament_total) / 1000).toFixed(2)} m` : '');
    const mat = [m.filament_type, m.filament_name].filter(Boolean).join(' · ');
    let tempsStr = '';
    if (m.first_layer_extr_temp || m.first_layer_bed_temp) {
      const tParts = [];
      if (m.first_layer_extr_temp) tParts.push(`🔥 ${Math.round(m.first_layer_extr_temp)}°`);
      if (m.first_layer_bed_temp) tParts.push(`🛏 ${Math.round(m.first_layer_bed_temp)}°`);
      if (m.chamber_temp) tParts.push(`🌡 ${Math.round(m.chamber_temp)}°`);
      tempsStr = tParts.join(' / ');
    }

    activeArtifact.detectedSlot = m.detected_slot ?? null;
    activeArtifact.materialType = m.filament_type || '';
    activeArtifact.materialLabel = mat;
    activeArtifact.tempsLabel = tempsStr;
    activeArtifact.est_time = dur;
    activeArtifact.est_weight = weightStr;
    activeArtifact.est_time_sec = Number(m.estimated_time) || 0;
    activeArtifact.est_weight_g = Number(m.filament_weight_total) || 0;

    if (m.detected_slot !== null && m.detected_slot !== undefined && [...step2SlotSelect.options].some(o => o.value === String(m.detected_slot))) {
      activeArtifact.slot = Number(m.detected_slot);
    }
    populateStep2Slots();

    const statsParts = [dur, weightStr, m.filament_type].filter(Boolean);
    if (statsParts.length) document.getElementById('gcodeStats').textContent = statsParts.join(' · ');

    renderMetaGrid([
      [tr('meta_time', 'Czas'), dur],
      [tr('meta_weight', 'Waga'), weightStr],
      [tr('meta_material', 'Materiał'), mat],
      [tr('meta_layer', 'Warstwa'), m.layer_height ? `${m.layer_height} mm` : ''],
      [tr('meta_temps', 'Temperatury'), tempsStr],
      [tr('meta_height', 'Wysokość'), m.object_height ? `${Number(m.object_height).toFixed(1)} mm` : ''],
      [tr('meta_nozzle', 'Dysza'), m.nozzle_diameter ? `${m.nozzle_diameter} mm` : ''],
      [tr('meta_size', 'Rozmiar'), `${m.size_mb ?? sizeMb} MB`],
    ]);
  } catch {}
};

document.getElementById('step2BackBtn')?.addEventListener('click', () => {
  const wasPrinter = activeArtifact?.source === 'printer';
  goToStep(1);
  if (wasPrinter) {
    document.getElementById('pFilesBtn')?.click();
  }
});
document.getElementById('step2NextBtn')?.addEventListener('click', () => goToStep(3));

// --- Krok 3: Kamera ze stołu + podsumowanie + start druku ---
const step3CamImg = document.getElementById('step3CamImg');
const step3CamMsg = document.getElementById('step3CamMsg');
const step3CamRefreshBtn = document.getElementById('step3CamRefreshBtn');
const step3Summary = document.getElementById('step3Summary');
const step3WarnBox = document.getElementById('step3WarnBox');
const step3ActionsRow = document.getElementById('step3ActionsRow');
const step3SendOnlyBtn = document.getElementById('step3SendOnlyBtn');
const step3PrintBtn = document.getElementById('step3PrintBtn');

function stopStep3Stream() {
  if (!step3CamImg) return;
  step3CamImg.onload = null;
  step3CamImg.onerror = null;
  if (step3CamImg.getAttribute('src')) step3CamImg.src = '';
}

function loadStep3Snapshot() {
  if (!step3CamImg || !step3CamMsg) return;
  let tryingStream = true;
  step3CamImg.style.display = 'none';
  step3CamMsg.style.display = 'block';
  step3CamMsg.textContent = window.t ? window.t('cam_loading') : 'Loading camera preview…';
  step3CamImg.onload = () => {
    step3CamMsg.style.display = 'none';
    step3CamImg.style.display = 'block';
  };
  step3CamImg.onerror = () => {
    if (tryingStream) {
      tryingStream = false;
      step3CamImg.src = '/camera-snapshot?t=' + Date.now();
      return;
    }
    step3CamImg.style.display = 'none';
    step3CamMsg.style.display = 'block';
    step3CamMsg.textContent = window.t ? window.t('cam_no_image') : 'Camera preview unavailable (you can still start the print).';
  };
  step3CamImg.src = '/camera-stream?t=' + Date.now();
}
step3CamRefreshBtn?.addEventListener('click', loadStep3Snapshot);

function isSlotOptionLoaded(opt) {
  const check = (el) => {
    const v = String(el?.dataset?.loaded || '').trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'yes';
  };
  if (check(opt)) return true;
  if (opt && slotSelect && slotSelect.options.length) {
    const mainOpt = [...slotSelect.options].find((o) => String(o.value) === String(opt.value));
    if (check(mainOpt)) return true;
  }
  return false;
}

function renderStep3() {
  if (!activeArtifact) return;
  loadStep3Snapshot();

  const tr = (k, fb) => (window.t ? window.t(k) : fb);
  const isSliced = activeArtifact.source === 'sliced';
  const rows = [];

  const fileDisplay = (isSliced && (activeArtifact.plates?.length || 0) > 1)
    ? `${activeArtifact.file} (${tr('plate_label', 'Stół')} ${activeArtifact.activePlateIndex}/${activeArtifact.plates.length})`
    : activeArtifact.file;
  rows.push([tr('summary_file', 'Plik'), fileDisplay]);
  rows.push([tr('summary_source', 'Źródło'), isSliced ? tr('source_sliced', 'Nowe cięcie') : tr('source_printer', 'Plik z drukarki')]);

  if (window.HAS_SPOOLMAN && step2SlotSelect && step2SlotSelect.options.length) {
    const opt = step2SlotSelect.options[step2SlotSelect.selectedIndex];
    const color = opt?.dataset?.color || '';
    const dot = color ? `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${color};border:1px solid #666;margin-right:6px;vertical-align:middle;"></span>` : '';
    let slotValHtml = `${dot}${opt?.textContent || ''}`;
    if (!isSliced && activeArtifact.detectedSlot !== null && activeArtifact.detectedSlot !== undefined && Number(opt.value) !== activeArtifact.detectedSlot) {
      slotValHtml += `<div style="font-size:11px;color:#9cd0ff;font-weight:400;">(${tr('summary_remapped_from', 'podmiana z')} T${activeArtifact.detectedSlot})</div>`;
    }
    rows.push([tr('summary_slot', 'Slot'), slotValHtml]);
  }

  if (isSliced) {
    if (activeArtifact.filamentLabel) rows.push([tr('summary_filament', 'Filament'), activeArtifact.filamentLabel]);
    if (activeArtifact.processLabel) rows.push([tr('summary_process', 'Proces'), activeArtifact.processLabel]);
  } else {
    if (activeArtifact.materialLabel) rows.push([tr('meta_material', 'Materiał'), activeArtifact.materialLabel]);
  }
  if (activeArtifact.tempsLabel) rows.push([tr('meta_temps', 'Temperatury'), activeArtifact.tempsLabel]);
  const _slotSel = (step2SlotSelect && step2SlotSelect.options.length) ? step2SlotSelect : slotSelect;
  const _selOpt = _slotSel?.options?.[_slotSel.selectedIndex] || null;
  if (_selOpt && _selOpt.dataset.spoolId) {
    if (isSlotOptionLoaded(_selOpt)) {
      const _okTxt = tr('summary_switch_already_loaded', 'Już załadowany (bez wymiany)');
      rows.push([
        tr('summary_filament_switch', 'Wymiana filamentu'),
        `<span style="color:#7ef2a6;">✓ ${_okTxt}</span>`,
      ]);
    } else {
      const _loadedOpt = [..._slotSel.options].find((o) => isSlotOptionLoaded(o));
      const _toSlot = Number(_selOpt.value) + 1;
      let _swTxt = '';
      if (_loadedOpt && _loadedOpt.value !== _selOpt.value) {
        const _fromSlot = Number(_loadedOpt.value) + 1;
        _swTxt = window.t
          ? window.t('summary_switch_from_to', { from: _fromSlot, to: _toSlot })
          : `Automatyczna przed startem: Slot ${_fromSlot} → Slot ${_toSlot}`;
      } else if (!_loadedOpt) {
        _swTxt = window.t
          ? window.t('summary_switch_load', { to: _toSlot })
          : `Automatyczne załadowanie przed startem: Slot ${_toSlot}`;
      }
      if (_swTxt) {
        rows.push([
          tr('summary_filament_switch', 'Wymiana filamentu'),
          `<span style="color:#ffd60a;">⇄ ${_swTxt}</span>`,
        ]);
      }
    }
  }
  if (activeArtifact.est_time) rows.push([tr('summary_time', 'Czas'), activeArtifact.est_time]);
  if (activeArtifact.est_weight) rows.push([tr('meta_weight', 'Waga'), activeArtifact.est_weight]);

  const cost = calcPrintCost();
  if (cost) {
    const filHtml = cost.filamentCost !== null
      ? cost.filamentText
      : `<span style="color:#8e8e93;font-weight:400;">${cost.filamentText}</span>`;
    rows.push([tr('summary_cost_filament', 'Koszt filamentu'), filHtml]);
    if (cost.powerText) {
      const pLabel = window.t
        ? window.t('summary_cost_power', { watts: Math.round(cost.watts) })
        : `Koszt prądu (~${Math.round(cost.watts)} W)`;
      rows.push([pLabel, cost.powerText]);
    }
    rows.push([
      tr('summary_cost_total', 'Koszt całkowity'),
      `<span style="color:#7ef2a6;font-size:15px;">${cost.totalText}</span>`,
    ]);
  }

  if (step3Summary) {
    step3Summary.innerHTML = rows.map(([k, v]) =>
      `<div class="summary-row"><span class="summary-k">${k}</span><span class="summary-v">${v}</span></div>`
    ).join('');
  }

  if (step3WarnBox) {
    const s3Warns = [];
    if (step2MatWarn && step2MatWarn.style.display !== 'none' && step2MatWarn.textContent) {
      s3Warns.push(step2MatWarn.textContent);
    }
    if (step2WeightWarn && step2WeightWarn.style.display !== 'none' && step2WeightWarn.textContent) {
      s3Warns.push(step2WeightWarn.textContent);
    }
    step3WarnBox.classList.toggle('warn-err', Boolean(step2WeightWarn?.classList.contains('warn-err')));
    if (s3Warns.length) {
      step3WarnBox.style.whiteSpace = 'pre-line';
      step3WarnBox.textContent = s3Warns.join('\n');
      step3WarnBox.style.display = 'block';
    } else {
      step3WarnBox.style.display = 'none';
    }
  }

  const _qBtn3 = document.getElementById('step3QueueBtn');
  if (_qBtn3) {
    _qBtn3.style.display = isSliced ? 'inline-flex' : 'none';
    _qBtn3.textContent = window._editingQueueItemId
      ? tr('btn_update_queue', '✓ Zaktualizuj w kolejce')
      : tr('btn_add_queue', '+ Do kolejki');
  }
  if (step3SendOnlyBtn && step3ActionsRow) {
    step3SendOnlyBtn.style.display = isSliced ? 'inline-flex' : 'none';
    step3ActionsRow.style.gridTemplateColumns = isSliced ? '1fr 1fr 1fr' : '1fr';
  }
  syncStep3PrintBtnState();
}

let step3ActionRunning = false;
function syncStep3PrintBtnState() {
  if (!step3PrintBtn) return;
  const busy = Boolean(window.orclipperPrinterBusy);
  step3PrintBtn.disabled = step3ActionRunning || busy;
  step3PrintBtn.title = busy
    ? (window.orclipperPrinterBusyReason || (window.t ? window.t('printer_busy_disabled') : 'Niedostępne podczas aktywnego wydruku / rozgrzewania'))
    : '';
}
document.addEventListener('orclipper:printer-busy-changed', syncStep3PrintBtnState);

document.getElementById('step3BackBtn')?.addEventListener('click', () => goToStep(2));

function resetWorkflowAfterStep3() {
  if (typeof setEditPlateMode === 'function' && editingPlateIdx !== null) {
    setEditPlateMode(null);
  }
  if (fileInput) {
    fileInput.value = '';
    fileInput.dispatchEvent(new Event('change'));
  }
  if (window.orclipperScadEditor && typeof window.orclipperScadEditor.setValue === 'function') {
    window.orclipperScadEditor.setValue('');
  } else if (scadCode) {
    scadCode.value = '';
    scadCode.dispatchEvent(new Event('input', { bubbles: true }));
  }
  if (scadName) scadName.value = '';
  const scadHistSel = document.querySelector('#scadToolbar select');
  if (scadHistSel) scadHistSel.value = '';
  if (scadViewer) scadViewer.clear();
  const scadWrap = document.getElementById('scadViewerWrap');
  if (scadWrap) scadWrap.style.display = 'none';
  const scadModelNameEl = document.getElementById('scadModelName');
  if (scadModelNameEl) scadModelNameEl.textContent = '';

  const ovHint = document.getElementById('overhangHint');
  if (ovHint) {
    ovHint.style.display = 'none';
    ovHint.textContent = '';
  }
  const scaleDet = document.getElementById('scaleDetails');
  if (scaleDet) scaleDet.open = false;
  const paramsDet = document.getElementById('scadParamsDetails');
  if (paramsDet) paramsDet.open = false;

  plateQueue.length = 0;
  renderPlateQueue();
  window._editingQueueItemId = null;

  if (gcodeViewer && typeof gcodeViewer.clear === 'function') {
    gcodeViewer.clear();
  }
  activeArtifact = null;
  goToStep(1);
}

async function executeStep3(startPrint) {
  if (!activeArtifact) return;
  if (startPrint && window.orclipperPrinterBusy) return;
  step3ActionRunning = true;
  if (step3SendOnlyBtn) step3SendOnlyBtn.disabled = true;
  syncStep3PrintBtnState();

  try {
    if (activeArtifact.source === 'sliced') {
      setStatus('info', startPrint ? 'status_uploading_print' : 'status_uploading');
      const fd = new FormData();
      fd.append('job_id', activeArtifact.job_id);
      fd.append('start_print', startPrint ? 'true' : 'false');
      fd.append('plate', String(activeArtifact.activePlateIndex));
      fd.append('filename', activeArtifact.file || '');
      if (activeArtifact.project_id) fd.append('project_id', activeArtifact.project_id);
      if (window.HAS_SPOOLMAN && step2SlotSelect && step2SlotSelect.options.length) {
        const opt = step2SlotSelect.options[step2SlotSelect.selectedIndex];
        fd.append('slot', opt.value);
        if (opt.dataset.spoolId) fd.append('spool_id', opt.dataset.spoolId);
      }
      const res = await _orclipperFetchPrint('/upload', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || data.status || res.statusText);
      activeArtifact.sentPlates.add(activeArtifact.activePlateIndex);
      renderPlateTabs();
      setStatus('ok', startPrint ? 'status_sent_print' : 'status_sent', { file: data.file });
      if (activeArtifact.sentPlates.size >= (activeArtifact.plates?.length || 1)) {
        resetWorkflowAfterStep3();
      }
    } else {
      setStatus('info', 'status_action_running');
      const fd = new FormData();
      fd.append('filename', activeArtifact.file);
      if (window.HAS_SPOOLMAN && step2SlotSelect && step2SlotSelect.options.length) {
        fd.append('slot', step2SlotSelect.value);
      }
      const res = await _orclipperFetchPrint('/api/printer/gcodes/print', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.detail || res.statusText);
      setStatus('ok', 'status_sent_print', { file: data.filename || activeArtifact.file });
      resetWorkflowAfterStep3();
    }
  } catch (err) {
    setStatus('err', 'status_upload_error', { error: err.message });
  } finally {
    step3ActionRunning = false;
    if (step3SendOnlyBtn) step3SendOnlyBtn.disabled = false;
    syncStep3PrintBtnState();
  }
}

step3SendOnlyBtn?.addEventListener('click', () => executeStep3(false));
step3PrintBtn?.addEventListener('click', () => executeStep3(true));

// --- Podgląd modelu 3D w Kroku 1 ---
fileInput.addEventListener('change', async () => {
  syncVarLayerVisibility();
  initDims(null);
  if (modelViewer) modelViewer.clear();
  document.getElementById('modelViewerWrap').style.display = 'none';
  document.getElementById('modelName').textContent = '';
  const file = fileInput.files[0];
  if (!file) return;
  const ext = file.name.toLowerCase().split('.').pop();
  if (ext === 'gcode') {
    if (plateQueue.length === 0) {
      await openUploadedGcodeInStep2(file);
    } else {
      setStatus('err', 'status_gcode_no_plate');
    }
    return;
  }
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

// --- Podpowiedzi (?) i Brim ---
(function initHelpTips() {
  const tips = {
    process: 'Profil druku (wysokość warstwy i prędkość). Wyższa warstwa (np. 0.28 mm) drukuje szybciej i taniej, niższa (np. 0.12 mm) daje gładsze detale.',
    filament: 'Profil materiału (temperatury dyszy/stołu, chłodzenie, przepływ). Dopasowuje się automatycznie do wybranego slotu ze Spoolmana.',
    slot: 'Slot w Qidi Box (T0–T3) z przypisaną szpulą ze Spoolmana. Domyślnie wybierany jest najtańszy filament w przeliczeniu na gram.',
    copies: 'Liczba sztuk tego samego modelu. Jeśli kopie nie zmieszczą się na jednym stole, slicer automatycznie rozbije je na kolejne stoły.',
    auto_orient: 'Automatycznie obraca model tak, aby miał największą płaską podstawę i wymagał jak najmniej podpór.',
    auto_arrange: 'Automatycznie układa obiekty na stole z bezpiecznym odstępem (włącza się zawsze przy więcej niż 1 kopii).',
    enable_support: 'Podpory drzewiaste (Tree) — tymczasowe gałęzie podtrzymujące nawisy w powietrzu. Łatwe do oderwania po wydruku.',
    variable_layer_height: 'Zmienna wysokość warstwy — zachowuje krzywą zmiennej grubości warstw zapisaną w pliku .3mf lub profilu (CLI OrcaSlicera nie generuje jej automatycznie z samego STL).',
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
    if (name === 'brim_mode') { const bl = document.querySelector('label[for="brimEnable"]'); if (bl) bl.appendChild(tip); else field.before(tip); }
    else host.appendChild(tip);
  }
  document.addEventListener('click', () => {
    document.querySelectorAll('.help-tip.open').forEach(el => el.classList.remove('open'));
  });
})();

const brimEnableEl = document.getElementById('brimEnable');
const brimSubWrap = document.getElementById('brimSubWrap');
const brimModeEl = document.getElementById('brimMode');
const brimModeOffEl = document.getElementById('brimModeOff');
const brimWidthWrap = document.getElementById('brimWidthWrap');
if (brimEnableEl && brimModeEl && brimModeOffEl && brimWidthWrap) {
  const syncBrim = () => {
    const on = brimEnableEl.checked;
    if (brimSubWrap) brimSubWrap.style.display = on ? 'flex' : 'none';
    brimModeEl.disabled = !on;
    brimModeOffEl.disabled = on;
    brimWidthWrap.style.display = (on && brimModeEl.value === 'on') ? 'inline-flex' : 'none';
  };
  window._syncBrimSubOpt = syncBrim;
  brimEnableEl.addEventListener('change', syncBrim);
  brimModeEl.addEventListener('change', syncBrim);
  syncBrim();
}

// --- Kolejka stołu roboczego (multi-slot, nadpisania per obiekt, By object) ---
const plateQueue = [];
const addToPlateBtn = document.getElementById('addToPlateBtn');
const plateQueueList = document.getElementById('plateQueueList');
const queueCountEl = document.getElementById('queueCount');
const printSequenceInput = document.getElementById('printSequenceInput');
const queueSeqBar = document.getElementById('queueSeqBar');
const queueSeqBanner = document.getElementById('queueSeqBanner');
const Q2_CLEARANCE_HEIGHT_MM = 47;

function getPrintSequence() {
  return (printSequenceInput?.value || 'by_layer') === 'by_object' ? 'by_object' : 'by_layer';
}

function setPrintSequence(mode) {
  const norm = mode === 'by_object' ? 'by_object' : 'by_layer';
  if (printSequenceInput) printSequenceInput.value = norm;
  queueSeqBar?.querySelectorAll('.seq-seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.seq === norm);
  });
  renderPlateQueue();
}

queueSeqBar?.querySelectorAll('.seq-seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => setPrintSequence(btn.dataset.seq));
});

function _getEffectiveItemSlot(item) {
  if (item && item.slot !== null && item.slot !== undefined && String(item.slot) !== '') {
    return Math.max(0, Math.min(3, Number(item.slot) || 0));
  }
  return Math.max(0, Math.min(3, Number(slotSelect?.value || 0) || 0));
}

function _sameNumStr(a, b) {
  const sa = String(a ?? '').trim().replace(',', '.');
  const sb = String(b ?? '').trim().replace(',', '.');
  if (!sa && !sb) return true;
  if (!sa || !sb) return false;
  if (sa === sb) return true;
  const na = Number(sa), nb = Number(sb);
  return Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) < 1e-6;
}

function _getGlobalBaseline() {
  const gSlot = Math.max(0, Math.min(3, Number(slotSelect?.value || 0) || 0));
  const gFil = (document.getElementById('filamentSelect')?.value || '').trim();
  const gInfillDens = (document.getElementById('infillDensityInput')?.value || '').trim();
  const gInfillPat = (document.getElementById('infillPatternSelect')?.value || '').trim().toLowerCase();
  const gWalls = (document.getElementById('wallLoopsInput')?.value || '').trim();
  const gSeam = (document.getElementById('seamPositionSelect')?.value || '').trim().toLowerCase();

  const supOn = Boolean(document.querySelector('input[name="enable_support"]')?.checked);
  let gSup = 'off';
  if (supOn) {
    const st = (document.getElementById('supportType')?.value || 'tree').trim().toLowerCase();
    const bp = Boolean(document.getElementById('supportBuildPlateOnly')?.checked);
    gSup = (st === 'normal_snug') ? (bp ? 'normal_snug_plate' : 'normal_snug') : (bp ? 'build_plate' : 'auto');
  }

  const brimOn = Boolean(document.getElementById('brimEnable')?.checked);
  const gBrim = brimOn ? (document.getElementById('brimMode')?.value || 'auto').trim().toLowerCase() : 'off';
  const gBrimW = (document.getElementById('brimWidth')?.value || '5').trim();
  const gBrimGap = (document.getElementById('brimGap')?.value || '').trim();

  return {
    slot: gSlot,
    filament: gFil,
    infill_density: gInfillDens,
    infill_pattern: gInfillPat,
    wall_loops: gWalls,
    seam_position: gSeam,
    support: gSup,
    brim: gBrim,
    brim_width: gBrimW,
    brim_object_gap: gBrimGap,
  };
}

function _isItemScaled(item) {
  const sx = Number(item?.scale_x) || 1;
  const sy = Number(item?.scale_y) || 1;
  const sz = Number(item?.scale_z) || 1;
  return Math.abs(sx - 1) > 0.001 || Math.abs(sy - 1) > 0.001 || Math.abs(sz - 1) > 0.001;
}

function _isItemUniformScale(item) {
  if (typeof item?._uniform_scale === 'boolean') return item._uniform_scale;
  const sx = Number(item?.scale_x) || 1;
  const sy = Number(item?.scale_y) || 1;
  const sz = Number(item?.scale_z) || 1;
  return Math.abs(sx - sy) < 0.001 && Math.abs(sy - sz) < 0.001;
}

function _fmtScalePct(factor) {
  const pct = Math.round((Number(factor) || 1) * 1000) / 10;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
}

function _syncItemDimsFromOrig(item) {
  if (!item) return;
  const od = item.orig_dims;
  if (od && Number(od.x) > 0 && Number(od.y) > 0 && Number(od.z) > 0) {
    const sx = Number(item.scale_x) || 1;
    const sy = Number(item.scale_y) || 1;
    const sz = Number(item.scale_z) || 1;
    const dx = Math.round(Number(od.x) * sx * 10) / 10;
    const dy = Math.round(Number(od.y) * sy * 10) / 10;
    const dz = Math.round(Number(od.z) * sz * 10) / 10;
    item.dims = `${dx}×${dy}×${dz} mm`;
    item.dims_z = dz;
  }
}

function _formatQueueItemMeta(item) {
  const sx = Math.round((Number(item.scale_x) || 1) * 100);
  const sy = Math.round((Number(item.scale_y) || 1) * 100);
  const sz = Math.round((Number(item.scale_z) || 1) * 100);
  const fallbackScale = (sx === 100 && sy === 100 && sz === 100)
    ? ''
    : (sx === sy && sy === sz ? ` · ${sx}%` : ` · ${sx}/${sy}/${sz}%`);
  const scaleTxt = item.dims ? ` · ${item.dims}` : fallbackScale;
  const rotParts = [];
  const rx = ((Number(item.rot_x) || 0) % 360 + 360) % 360;
  const ry = ((Number(item.rot_y) || 0) % 360 + 360) % 360;
  const rz = ((Number(item.rot_z) || 0) % 360 + 360) % 360;
  if (rx) rotParts.push(`X:${rx}°`);
  if (ry) rotParts.push(`Y:${ry}°`);
  if (rz) rotParts.push(`Z:${rz}°`);
  const rotTxt = rotParts.length ? ` · ↻ ${rotParts.join(' ')}` : '';
  return `${item.type === 'scad' ? 'SCAD' : 'Plik'}${scaleTxt}${rotTxt}`;
}

function _syncQueueOrderLive() {
  const orderInfo = _computeByObjectOrder();
  updateQueueSeqBanner(orderInfo);
  if (!plateQueueList) return;
  const cards = plateQueueList.querySelectorAll('.queue-item-card');
  cards.forEach((c, idx) => {
    const b = c.querySelector('.q-ord-badge');
    if (b) b.textContent = `#${orderInfo.orderMap.get(idx) || (idx + 1)}`;
  });
}

function _getItemDiffFlags(item) {
  const g = _getGlobalBaseline();
  const o = (item && item.overrides) || {};
  const rawSlot = item?.slot;
  const hasSlot = rawSlot !== null && rawSlot !== undefined && String(rawSlot) !== '';
  const fil = (item?.filament || '').trim();
  const idens = (o.infill_density || '').trim();
  const ipat = (o.infill_pattern || '').trim().toLowerCase();
  const wl = (o.wall_loops || '').trim();
  const sup = (o.support || '').trim().toLowerCase();
  const seam = (o.seam_position || '').trim().toLowerCase();
  const brim = (o.brim || '').trim().toLowerCase();
  const bw = (o.brim_width || '').trim();
  const bg = (o.brim_object_gap || '').trim();

  const diff = {
    slot: hasSlot && Number(rawSlot) !== g.slot,
    filament: Boolean(fil) && fil !== g.filament,
    infill_density: Boolean(idens) && !_sameNumStr(idens, g.infill_density),
    infill_pattern: Boolean(ipat) && ipat !== g.infill_pattern,
    wall_loops: Boolean(wl) && !_sameNumStr(wl, g.wall_loops),
    support: Boolean(sup) && sup !== g.support,
    seam_position: Boolean(seam) && seam !== g.seam_position,
    brim: Boolean(brim) && brim !== g.brim,
    brim_width: brim === 'on' && Boolean(bw) && (g.brim !== 'on' || !_sameNumStr(bw, g.brim_width)),
    brim_object_gap: brim === 'on' && Boolean(bg) && (g.brim !== 'on' || !_sameNumStr(bg, g.brim_object_gap)),
  };
  diff.scale = _isItemScaled(item);
  diff.ovrDiffCount = [
    diff.filament,
    diff.infill_density,
    diff.infill_pattern,
    diff.wall_loops,
    diff.support,
    diff.seam_position,
    diff.brim || diff.brim_width || diff.brim_object_gap,
  ].filter(Boolean).length;
  diff.any = diff.slot || diff.ovrDiffCount > 0;
  return diff;
}

function _summarizeItemOverrides(item) {
  const pills = [];
  const o = item.overrides || {};
  const diff = _getItemDiffFlags(item);
  if (diff.scale) {
    const sx = _fmtScalePct(item.scale_x);
    const sy = _fmtScalePct(item.scale_y);
    const sz = _fmtScalePct(item.scale_z);
    const lbl = (sx === sy && sy === sz) ? `${sx}%` : `${sx}/${sy}/${sz}%`;
    pills.push({ text: lbl, isDiff: true });
  }
  if (item.filament) {
    const shortFil = String(item.filament).replace(/\.json$/i, '').slice(0, 22);
    pills.push({ text: shortFil, isDiff: diff.filament });
  }
  if (o.infill_density || o.infill_pattern) {
    const p = [];
    if (o.infill_density) p.push(`${o.infill_density}%`);
    if (o.infill_pattern) p.push(o.infill_pattern);
    pills.push({ text: p.join(' '), isDiff: diff.infill_density || diff.infill_pattern });
  }
  if (o.wall_loops) pills.push({ text: `${o.wall_loops} obr.`, isDiff: diff.wall_loops });
  if (o.support === 'off') pills.push({ text: 'Bez podpór', isDiff: diff.support });
  else if (o.support === 'build_plate') pills.push({ text: 'Podpory: stół', isDiff: diff.support });
  else if (o.support === 'auto') pills.push({ text: 'Podpory: auto', isDiff: diff.support });
  else if (o.support === 'normal_snug_plate') pills.push({ text: 'Snug: stół', isDiff: diff.support });
  else if (o.support === 'normal_snug') pills.push({ text: 'Snug: wszędzie', isDiff: diff.support });
  if (o.seam_position) {
    const smMap = { aligned: 'Aligned', back: 'Back', nearest: 'Nearest', random: 'Random' };
    pills.push({ text: `Szew: ${smMap[o.seam_position] || o.seam_position}`, isDiff: diff.seam_position });
  }
  if (o.brim === 'off') pills.push({ text: 'Bez brimu', isDiff: diff.brim });
  else if (o.brim === 'auto') pills.push({ text: 'Brim: auto', isDiff: diff.brim });
  else if (o.brim === 'on') {
    const bw = o.brim_width ? `${o.brim_width}mm` : '';
    const bg = o.brim_object_gap ? `/${o.brim_object_gap}` : '';
    pills.push({ text: `Brim ${bw}${bg}`.trim(), isDiff: diff.brim || diff.brim_width || diff.brim_object_gap });
  }
  return pills;
}

function _syncCardDiffHighlights(card, item) {
  if (!card || !item) return;
  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);
  const sameLbl = tr('queue_same_as_global', 'jak globalne');
  const diff = _getItemDiffFlags(item);
  const o = item.overrides || {};

  card.classList.toggle('has-any-diff', diff.any);

  const slotSel = card.querySelector('.q-slot-sel');
  if (slotSel) {
    slotSel.classList.toggle('is-diff', diff.slot);
  }

  const filSel = card.querySelector('select[data-qfil]');
  if (filSel) {
    const fField = filSel.closest('.q-ovr-field');
    const hasFil = Boolean((item.filament || '').trim());
    fField?.classList.toggle('is-diff', diff.filament);
    fField?.classList.toggle('is-same-global', hasFil && !diff.filament);
    const lbl = fField?.querySelector(':scope > span');
    if (lbl) lbl.dataset.sameLbl = sameLbl;
  }

  card.querySelectorAll('[data-qovr]').forEach((el) => {
    const key = el.dataset.qovr;
    const val = (o[key] || '').trim();
    const isDiff = Boolean(diff[key]);
    const isSame = Boolean(val) && !isDiff;
    const field = el.closest('.q-ovr-field');
    field?.classList.toggle('is-diff', isDiff);
    field?.classList.toggle('is-same-global', isSame);
    const lbl = field?.querySelector(':scope > span');
    if (lbl) lbl.dataset.sameLbl = sameLbl;
  });

  card.querySelectorAll('.q-ovr-group').forEach((grp) => {
    grp.classList.toggle('has-diff', Boolean(grp.querySelector('.q-ovr-field.is-diff')));
  });

  const tbtn = card.querySelector('.q-ovr-toggle');
  if (tbtn) {
    const cnt = diff.ovrDiffCount;
    tbtn.classList.toggle('has-ovr', cnt > 0);
    tbtn.textContent = `⚙ ${cnt > 0 ? `${tr('queue_ovr_btn', 'Ustawienia')} (${cnt})` : tr('queue_ovr_btn', 'Ustawienia')}`;
  }

  const pillsWrap = card.querySelector('.q-override-pills');
  if (pillsWrap) {
    const pills = _summarizeItemOverrides(item);
    pillsWrap.innerHTML = pills
      .map((p) => `<span class="q-ovr-pill ${p.isDiff ? 'is-diff' : 'is-same'}">${_escHtml(p.text)}</span>`)
      .join('');
  }
}

window._syncQueueDiffHighlights = function() {
  if (!plateQueueList) return;
  const cards = plateQueueList.querySelectorAll('.queue-item-card');
  cards.forEach((card, idx) => {
    if (plateQueue[idx]) _syncCardDiffHighlights(card, plateQueue[idx]);
  });
};

function _buildSlotOptionsHtml(selectedSlot) {
  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);
  const gSlot = Math.max(0, Math.min(3, Number(slotSelect?.value || 0) || 0));
  const opts = [`<option value=""${selectedSlot === null || selectedSlot === undefined || selectedSlot === '' ? ' selected' : ''}>${_escHtml(tr('queue_slot_global', 'Globalny'))} (T${gSlot})</option>`];
  const srcOpts = slotSelect && slotSelect.options.length
    ? Array.from(slotSelect.options).map((o) => ({ val: Number(o.value), txt: o.textContent.trim() }))
    : [0, 1, 2, 3].map((i) => ({ val: i, txt: `Slot ${i + 1}` }));
  for (const so of srcOpts) {
    const sel = (selectedSlot !== null && selectedSlot !== undefined && selectedSlot !== '' && Number(selectedSlot) === so.val) ? ' selected' : '';
    opts.push(`<option value="${so.val}"${sel}>T${so.val} · ${_escHtml(so.txt)}</option>`);
  }
  return opts.join('');
}

function _buildFilamentOptionsHtml(selectedFil) {
  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);
  const opts = [`<option value=""${!selectedFil ? ' selected' : ''}>${_escHtml(tr('queue_fil_from_slot', 'Z slotu / globalny'))}</option>`];
  const filSel = document.getElementById('filamentSelect');
  if (filSel) {
    Array.from(filSel.options).forEach((o) => {
      if (!o.value) return;
      const sel = selectedFil === o.value ? ' selected' : '';
      opts.push(`<option value="${_escHtml(o.value)}"${sel}>${_escHtml(o.textContent.trim())}</option>`);
    });
  }
  return opts.join('');
}

function _computeByObjectOrder() {
  const indexed = plateQueue.map((it, idx) => ({
    idx,
    z: (typeof it.dims_z === 'number' && Number.isFinite(it.dims_z) && it.dims_z > 0) ? it.dims_z : null,
  }));
  indexed.sort((a, b) => {
    const za = a.z === null ? 9999 : a.z;
    const zb = b.z === null ? 9999 : b.z;
    if (za !== zb) return za - zb;
    return a.idx - b.idx;
  });
  const map = new Map();
  indexed.forEach((entry, pos) => map.set(entry.idx, pos + 1));
  return { orderMap: map, sorted: indexed };
}

function updateQueueSeqBanner(orderInfo) {
  if (!queueSeqBanner) return;
  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);
  const seq = getPrintSequence();

  if (plateQueue.length === 0) {
    if (seq === 'by_object') {
      queueSeqBanner.className = 'queue-seq-banner is-info';
      queueSeqBanner.textContent = tr('seq_hint_add_models', 'Dodaj 2 lub więcej modeli do Projektu roboczego (albo ustaw wiele kopii), aby drukować Obiekt po obiekcie.');
      queueSeqBanner.style.display = 'block';
    } else {
      queueSeqBanner.style.display = 'none';
    }
    return;
  }

  const effSlots = plateQueue.map((it) => _getEffectiveItemSlot(it));
  const uniqueSlots = [...new Set(effSlots)];

  if (seq === 'by_object') {
    const sortedItems = orderInfo.sorted.map((s) => ({ item: plateQueue[s.idx], z: s.z }));
    const tallWarn = [];
    for (let i = 0; i < sortedItems.length - 1; i++) {
      const si = sortedItems[i];
      if (si.z !== null && si.z > Q2_CLEARANCE_HEIGHT_MM) {
        tallWarn.push(`${si.item.name} (${si.z} mm)`);
      }
    }
    if (tallWarn.length) {
      queueSeqBanner.className = 'queue-seq-banner is-warn';
      queueSeqBanner.textContent = `⚠️ ${tr('seq_clearance_warn', 'Przekroczony prześwit karetki Q2 (47 mm) przed kolejnym obiektem')}: ${tallWarn.join(', ')}`;
      queueSeqBanner.style.display = 'block';
      return;
    }

    let slotSwitches = 0;
    for (let i = 1; i < sortedItems.length; i++) {
      if (_getEffectiveItemSlot(sortedItems[i].item) !== _getEffectiveItemSlot(sortedItems[i - 1].item)) {
        slotSwitches++;
      }
    }
    const flowTxt = sortedItems.map((si, pos) => {
      const sl = _getEffectiveItemSlot(si.item);
      const zTxt = si.z !== null ? ` ${si.z}mm` : '';
      return `#${pos + 1} ${si.item.name}${zTxt} (T${sl})`;
    }).join(' → ');
    const swTxt = uniqueSlots.length > 1
      ? ` · ${slotSwitches} ${slotSwitches === 1 ? tr('seq_switch_1', 'zmiana filamentu') : tr('seq_switch_n', 'zmian filamentu')}`
      : '';
    queueSeqBanner.className = 'queue-seq-banner is-ok';
    queueSeqBanner.textContent = `${tr('seq_order_prefix', 'Kolejność')}: ${flowTxt}${swTxt}`;
    queueSeqBanner.style.display = 'block';
  } else {
    if (uniqueSlots.length > 1) {
      queueSeqBanner.className = 'queue-seq-banner is-warn';
      queueSeqBanner.textContent = `⚠️ ${tr('seq_bylayer_multislot_warn', 'Różne sloty w trybie Warstwa po warstwie oznaczają bardzo dużo zmian filamentu. Przełącz na Obiekt po obiekcie, jeśli drukujesz osobne części.')}`;
      queueSeqBanner.style.display = 'block';
    } else {
      queueSeqBanner.style.display = 'none';
    }
  }
}

const QUEUE_INFILL_PATTERNS = [
  ['gyroid', 'Gyroid'],
  ['grid', 'Grid'],
  ['cubic', 'Cubic'],
  ['adaptivecubic', 'Adaptive Cubic'],
  ['crosshatch', 'Cross Hatch'],
  ['rectilinear', 'Rectilinear'],
  ['alignedrectilinear', 'Aligned Rectilinear'],
  ['triangles', 'Triangles'],
  ['3dhoneycomb', '3D Honeycomb'],
  ['lightning', 'Lightning'],
];

function _getQueueInfillPreviewData(pat) {
  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);
  const pv = window._orclipperInfillPreview || {};
  const svgs = pv.svgs || {};
  const descs = pv.descs || {};
  const globalPat = (document.getElementById('infillPatternSelect')?.value || '').trim();
  const effPat = pat || globalPat;
  const found = QUEUE_INFILL_PATTERNS.find(([v]) => v === effPat);
  const effLabel = found ? found[1] : '';
  const name = pat
    ? (effLabel || pat)
    : (effLabel
        ? `${tr('queue_global_ph', 'Globalne')} (${effLabel})`
        : tr('infill_name_profile', 'Wzór z profilu'));
  const descKey = effPat ? `infill_desc_${effPat}` : 'infill_desc_default';
  const fallbackDesc = descs[effPat] || descs[''] || 'Używa wzoru zapisanego w wybranym profilu procesu.';
  const desc = tr(descKey, fallbackDesc);
  const svg = svgs[effPat] || svgs[''] || '';
  return { svg, name, desc };
}

function _applyQueueInfillPreviewEl(wrapEl, pat) {
  if (!wrapEl) return;
  const d = _getQueueInfillPreviewData(pat);
  const svgEl = wrapEl.querySelector('.q-infill-preview-svg');
  const nameEl = wrapEl.querySelector('.q-infill-preview-name');
  const descEl = wrapEl.querySelector('.q-infill-preview-desc');
  if (svgEl) svgEl.innerHTML = d.svg;
  if (nameEl) nameEl.textContent = d.name;
  if (descEl) descEl.textContent = d.desc;
}

window._syncOpenQueueInfillPreviews = function() {
  if (!plateQueueList) return;
  plateQueueList.querySelectorAll('.q-infill-preview[data-qprev]').forEach((wrap) => {
    const idx = Number(wrap.dataset.qprev);
    const it = plateQueue[idx];
    if (it) _applyQueueInfillPreviewEl(wrap, (it.overrides && it.overrides.infill_pattern) || '');
  });
};

function renderPlateQueue() {
  if (!plateQueueList || !queueCountEl) return;
  queueCountEl.textContent = String(plateQueue.length);
  plateQueueList.innerHTML = '';

  const seq = getPrintSequence();
  const orderInfo = _computeByObjectOrder();
  updateQueueSeqBanner(orderInfo);

  if (plateQueue.length === 0) {
    const hint = document.createElement('div');
    hint.className = 'queue-empty-hint';
    hint.setAttribute('data-i18n', 'project_queue_empty_hint');
    hint.textContent = window.t
      ? window.t('project_queue_empty_hint')
      : 'Brak dodatkowych modeli — pocięty zostanie domyślnie bieżący model powyżej (z aktualną skalą, obrotem i liczbą kopii).';
    plateQueueList.appendChild(hint);
    sliceBtn.textContent = window.t ? window.t('btn_slice') : 'Potnij';
    return;
  }

  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);

  plateQueue.forEach((item, idx) => {
    if (!item.overrides || typeof item.overrides !== 'object') item.overrides = {};
    const o = item.overrides;
    const effSlot = _getEffectiveItemSlot(item);
    const slotMeta = getSlotMeta(effSlot);
    const pills = _summarizeItemOverrides(item);
    const ordNum = orderInfo.orderMap.get(idx) || (idx + 1);

    const row = document.createElement('div');
    row.className = 'queue-item queue-item-card' + (item._open ? ' is-open' : '') + (editingPlateIdx === idx ? ' is-editing' : '');

    const itemMetaTxt = _formatQueueItemMeta(item);
    const isUniform = _isItemUniformScale(item);
    const isScaled = _isItemScaled(item);
    const od = item.orig_dims;
    const hasOrigDims = Boolean(od && Number(od.x) > 0 && Number(od.y) > 0 && Number(od.z) > 0);
    const hasPrintOvr = Boolean(item.filament || Object.values(o).some((v) => String(v || '').trim() !== ''));
    const ordBadge = seq === 'by_object' ? `<span class="q-ord-badge">#${ordNum}</span>` : '';
    const infillPv = _getQueueInfillPreviewData(o.infill_pattern || '');
    const pillsHtml = (!item._open && pills.length)
      ? `<div class="q-override-pills">${pills.map((p) => `<span class="q-ovr-pill ${p.isDiff ? 'is-diff' : 'is-same'}">${_escHtml(p.text)}</span>`).join('')}</div>`
      : '';

    row.innerHTML =
      `<div class="q-card-top">` +
        `<div class="queue-item-info">` +
          `<div class="q-title-row">${ordBadge}<i class="q-slot-dot" style="background:${_escHtml(slotMeta.color)};"></i><strong title="${_escHtml(item.name)}">${_escHtml(item.name)}</strong></div>` +
          `<span class="queue-item-meta">${_escHtml(itemMetaTxt)}</span>` +
        `</div>` +
        `<div class="queue-item-actions">` +
          `<span style="font-size:12px;color:#aeaeb2;">×</span>` +
          `<input type="number" min="1" max="100" value="${item.copies}" data-qidx="${idx}">` +
          `<button type="button" class="queue-del" data-qdel="${idx}" title="Usuń">✕</button>` +
        `</div>` +
      `</div>` +
      `<div class="q-card-bar">` +
        `<label class="q-slot-wrap">` +
          `<select class="q-slot-sel" data-qslot="${idx}">${_buildSlotOptionsHtml(item.slot)}</select>` +
        `</label>` +
        `<button type="button" class="q-edit-btn${editingPlateIdx === idx ? ' is-active' : ''}" data-qedit="${idx}" title="${_escHtml(tr('queue_edit_3d_title', 'Załaduj do podglądu 3D / edytora (obrót, wymiary, kod SCAD)'))}">✎ ${_escHtml(editingPlateIdx === idx ? tr('queue_editing_now', 'Edytowany') : tr('queue_edit_3d', 'Edytuj w 3D'))}</button>` +
        `<button type="button" class="q-ovr-toggle${pills.length ? ' has-ovr' : ''}" data-qtoggle="${idx}">⚙ ${pills.length ? `${tr('queue_ovr_btn', 'Ustawienia')} (${pills.length})` : tr('queue_ovr_btn', 'Ustawienia')}</button>` +
      `</div>` +
      pillsHtml +
      `<div class="q-ovr-drawer" style="display:${item._open ? 'block' : 'none'};">` +
        `<div class="q-ovr-grid">` +
          `<label class="q-ovr-field q-ovr-wide"><span>${_escHtml(tr('queue_ovr_filament', 'Profil filamentu'))}</span><select data-qfil="${idx}">${_buildFilamentOptionsHtml(item.filament || '')}</select></label>` +
          `<div class="q-ovr-group q-ovr-wide">` +
            `<div class="q-ovr-group-grid">` +
              `<label class="q-ovr-field"><span>${_escHtml(tr('strength_infill', 'Wypełnienie (%)'))}</span><input type="number" min="0" max="100" step="5" placeholder="${_escHtml(tr('queue_global_ph', 'Globalne'))}" value="${_escHtml(o.infill_density || '')}" data-qovr="infill_density" data-qi="${idx}"></label>` +
              `<label class="q-ovr-field"><span>${_escHtml(tr('strength_pattern', 'Wzór'))}</span><select data-qovr="infill_pattern" data-qi="${idx}">` +
                `<option value=""${!o.infill_pattern ? ' selected' : ''}>${_escHtml(tr('queue_global_ph', 'Globalne'))}</option>` +
                QUEUE_INFILL_PATTERNS.map(([pat, lbl]) => `<option value="${pat}"${o.infill_pattern === pat ? ' selected' : ''}>${_escHtml(lbl)}</option>`).join('') +
              `</select></label>` +
            `</div>` +
            `<div class="q-infill-preview" data-qprev="${idx}">` +
              `<div class="q-infill-preview-svg" aria-hidden="true">${infillPv.svg}</div>` +
              `<div class="q-infill-preview-meta">` +
                `<div class="preview-kicker">${_escHtml(tr('preview_kicker_infill', 'Podgląd · Wzór wypełnienia'))}</div>` +
                `<div class="q-infill-preview-name">${_escHtml(infillPv.name)}</div>` +
                `<div class="q-infill-preview-desc">${_escHtml(infillPv.desc)}</div>` +
              `</div>` +
            `</div>` +
          `</div>` +
          `<label class="q-ovr-field"><span>${_escHtml(tr('strength_walls', 'Obrysy'))}</span><input type="number" min="1" max="20" step="1" placeholder="${_escHtml(tr('queue_global_ph', 'Globalne'))}" value="${_escHtml(o.wall_loops || '')}" data-qovr="wall_loops" data-qi="${idx}"></label>` +
          `<label class="q-ovr-field"><span>${_escHtml(tr('queue_ovr_support', 'Podpory'))}</span><select data-qovr="support" data-qi="${idx}">` +
            `<option value=""${!o.support ? ' selected' : ''}>${_escHtml(tr('queue_global_ph', 'Globalne'))}</option>` +
            `<option value="off"${o.support === 'off' ? ' selected' : ''}>${_escHtml(tr('queue_sup_off', 'Wyłącz (brak)'))}</option>` +
            `<option value="build_plate"${o.support === 'build_plate' ? ' selected' : ''}>${_escHtml(tr('queue_sup_plate', 'Tree — tylko od stołu'))}</option>` +
            `<option value="auto"${o.support === 'auto' ? ' selected' : ''}>${_escHtml(tr('queue_sup_auto', 'Tree — wszędzie'))}</option>` +
            `<option value="normal_snug_plate"${o.support === 'normal_snug_plate' ? ' selected' : ''}>${_escHtml(tr('queue_sup_snug_plate', 'Normal (Snug) — tylko od stołu'))}</option>` +
            `<option value="normal_snug"${o.support === 'normal_snug' ? ' selected' : ''}>${_escHtml(tr('queue_sup_snug_auto', 'Normal (Snug) — wszędzie'))}</option>` +
          `</select></label>` +
          `<label class="q-ovr-field q-ovr-wide"><span>${_escHtml(tr('strength_seam_position', 'Pozycja szwu (Seam)'))}</span><select data-qovr="seam_position" data-qi="${idx}">` +
            `<option value=""${!o.seam_position ? ' selected' : ''}>${_escHtml(tr('queue_global_ph', 'Globalne'))}</option>` +
            `<option value="aligned"${o.seam_position === 'aligned' ? ' selected' : ''}>${_escHtml(tr('seam_aligned', 'Aligned (wyrównany)'))}</option>` +
            `<option value="back"${o.seam_position === 'back' ? ' selected' : ''}>${_escHtml(tr('seam_back', 'Back (z tyłu)'))}</option>` +
            `<option value="nearest"${o.seam_position === 'nearest' ? ' selected' : ''}>${_escHtml(tr('seam_nearest', 'Nearest (najbliższy)'))}</option>` +
            `<option value="random"${o.seam_position === 'random' ? ' selected' : ''}>${_escHtml(tr('seam_random', 'Random (losowy)'))}</option>` +
          `</select></label>` +
          `<div class="q-ovr-group q-ovr-wide">` +
            `<label class="q-ovr-field"><span>${_escHtml(tr('queue_ovr_brim', 'Rondo (Brim)'))}</span><select data-qovr="brim" data-qi="${idx}">` +
              `<option value=""${!o.brim ? ' selected' : ''}>${_escHtml(tr('queue_global_ph', 'Globalne'))}</option>` +
              `<option value="off"${o.brim === 'off' ? ' selected' : ''}>${_escHtml(tr('queue_brim_off', 'Brak'))}</option>` +
              `<option value="auto"${o.brim === 'auto' ? ' selected' : ''}>Auto</option>` +
              `<option value="on"${o.brim === 'on' ? ' selected' : ''}>${_escHtml(tr('queue_brim_manual', 'Ręczny (Outer)'))}</option>` +
            `</select></label>` +
            (o.brim === 'on'
              ? `<div class="q-ovr-group-grid q-ovr-sub-dims">` +
                  `<label class="q-ovr-field"><span>${_escHtml(tr('queue_brim_width_label', 'Szerokość brimu (mm)'))}</span><input type="number" min="1" max="30" step="0.5" placeholder="5" value="${_escHtml(o.brim_width || '')}" data-qovr="brim_width" data-qi="${idx}"></label>` +
                  `<label class="q-ovr-field"><span>${_escHtml(tr('queue_brim_gap_label', 'Odstęp brimu (mm)'))}</span><input type="number" min="0" max="2" step="0.05" placeholder="0.1" value="${_escHtml(o.brim_object_gap || '')}" data-qovr="brim_object_gap" data-qi="${idx}"></label>` +
                `</div>`
              : '') +
          `</div>` +
        `</div>` +
        (hasPrintOvr ? `<button type="button" class="q-ovr-clear" data-qclear="${idx}">${_escHtml(tr('queue_ovr_clear', 'Wyczyść nadpisania'))}</button>` : '') +
      `</div>`;

    plateQueueList.appendChild(row);
    _syncCardDiffHighlights(row, item);
  });

  plateQueueList.querySelectorAll('input[data-qidx]').forEach((inp) => {
    inp.addEventListener('change', () => {
      const i = Number(inp.dataset.qidx);
      plateQueue[i].copies = Math.max(1, Math.min(100, parseInt(inp.value, 10) || 1));
      inp.value = String(plateQueue[i].copies);
    });
  });
  plateQueueList.querySelectorAll('button[data-qdel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.qdel);
      plateQueue.splice(i, 1);
      if (editingPlateIdx === i) {
        setEditPlateMode(null);
      } else {
        if (typeof editingPlateIdx === 'number' && editingPlateIdx > i) editingPlateIdx -= 1;
        renderPlateQueue();
      }
    });
  });
  plateQueueList.querySelectorAll('button[data-qedit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.qedit);
      const item = plateQueue[i];
      if (!item) return;
      if (editingPlateIdx === i) {
        setEditPlateMode(null);
        setStatus('info', 'status_plate_edit_cancelled');
        return;
      }
      setEditPlateMode(i);
      loadPlateItemIntoEditor(item, { scroll: true, notify: true });
    });
  });
  plateQueueList.querySelectorAll('select[data-qslot]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const i = Number(sel.dataset.qslot);
      plateQueue[i].slot = sel.value === '' ? null : Number(sel.value);
      renderPlateQueue();
    });
  });
  plateQueueList.querySelectorAll('button[data-qtoggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.qtoggle);
      plateQueue[i]._open = !plateQueue[i]._open;
      renderPlateQueue();
    });
  });
  plateQueueList.querySelectorAll('select[data-qfil]').forEach((sel) => {
    sel.addEventListener('change', () => {
      const i = Number(sel.dataset.qfil);
      plateQueue[i].filament = sel.value;
      renderPlateQueue();
    });
  });
  plateQueueList.querySelectorAll('[data-qovr]').forEach((el) => {
    const syncOvr = () => {
      const i = Number(el.dataset.qi);
      const key = el.dataset.qovr;
      if (!plateQueue[i].overrides) plateQueue[i].overrides = {};
      plateQueue[i].overrides[key] = el.value.trim();
      if (key === 'brim') {
        renderPlateQueue();
      } else {
        const card = el.closest('.queue-item-card');
        if (key === 'infill_pattern') {
          _applyQueueInfillPreviewEl(card?.querySelector('.q-infill-preview'), el.value.trim());
        }
        _syncCardDiffHighlights(card, plateQueue[i]);
      }
    };
    el.addEventListener('change', syncOvr);
    if (el.tagName === 'INPUT') el.addEventListener('input', syncOvr);
  });
  plateQueueList.querySelectorAll('button[data-qclear]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number(btn.dataset.qclear);
      plateQueue[i].overrides = {};
      plateQueue[i].filament = '';
      renderPlateQueue();
    });
  });

  const _fmtModelCount = (cnt) => {
    const lang = (window.currentLang || document.documentElement.lang || 'pl').toLowerCase();
    if (lang.startsWith('en')) return `${cnt} ${cnt === 1 ? 'model' : 'models'}`;
    const m10 = cnt % 10, m100 = cnt % 100;
    const w = cnt === 1 ? 'model' : (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'modele' : 'modeli');
    return `${cnt} ${w}`;
  };
  sliceBtn.textContent = plateQueue.length > 0
    ? (window.t ? window.t('btn_slice_plate', { n: _fmtModelCount(plateQueue.length) }) : `Potnij projekt (${_fmtModelCount(plateQueue.length)})`)
    : (window.t ? window.t('btn_slice') : 'Potnij');
}

slotSelect?.addEventListener('change', () => {
  if (plateQueue.length > 0) renderPlateQueue();
});
['input', 'change'].forEach((evtName) => {
  sliceForm?.addEventListener(evtName, (e) => {
    if (e.target && e.target.closest && e.target.closest('#plateQueueList')) return;
    if (typeof window._syncQueueDiffHighlights === 'function') window._syncQueueDiffHighlights();
    const t = e.target;
    if (t && (t.id === 'supportTopZ' || t.id === 'supportInterfaceSpacing' || t.id === 'supportAngle' || t.id === 'brimGap')) {
      t.classList.toggle('is-sub-overridden', t.value.trim() !== '');
    } else if (t && t.id === 'supportType') {
      t.classList.toggle('is-sub-overridden', t.value !== 'tree');
    }
  });
});

addToPlateBtn?.addEventListener('click', () => {
  const copies = 1;
  const fmtDim = (id) => {
    const v = parseFloat(document.getElementById(id)?.value);
    return Number.isFinite(v) && v > 0 ? String(Math.round(v * 10) / 10) : null;
  };
  const dx = fmtDim('dimX'), dy = fmtDim('dimY'), dz = fmtDim('dimZ');
  const dims = (dx && dy && dz) ? `${dx}×${dy}×${dz} mm` : '';
  const dzVal = dz ? Number(dz) : null;
  const _curOrigDims = (origDims && origDims.x > 0 && origDims.y > 0 && origDims.z > 0)
    ? { x: Math.round(origDims.x * 100) / 100, y: Math.round(origDims.y * 100) / 100, z: Math.round(origDims.z * 100) / 100 }
    : ((dx && dy && dz)
        ? {
            x: Math.round((Number(dx) / (scaleFactors.x || 1)) * 100) / 100,
            y: Math.round((Number(dy) / (scaleFactors.y || 1)) * 100) / 100,
            z: Math.round((Number(dz) / (scaleFactors.z || 1)) * 100) / 100,
          }
        : null);
  const _curUniform = Math.abs(scaleFactors.x - scaleFactors.y) < 1e-4 && Math.abs(scaleFactors.y - scaleFactors.z) < 1e-4;
  if (activeTab === 'file') {
    if (!fileInput.files.length) {
      setStatus('err', 'status_select_model');
      return;
    }
    const f = fileInput.files[0];
    if (f.name.toLowerCase().endsWith('.gcode')) {
      setStatus('err', 'status_gcode_no_plate');
      return;
    }
    plateQueue.push({ type: 'file', name: f.name, file: f, copies, dims, dims_z: dzVal, orig_dims: _curOrigDims, _uniform_scale: _curUniform, scale_x: scaleFactors.x, scale_y: scaleFactors.y, scale_z: scaleFactors.z, rot_x: rotAngles.x, rot_y: rotAngles.y, rot_z: rotAngles.z, slot: null, filament: '', overrides: {} });
  } else {
    if (!scadCode.value.trim() || !scadName.value.trim()) {
      setStatus('err', 'status_scad_name_required');
      return;
    }
    plateQueue.push({ type: 'scad', name: scadName.value.trim(), scad_code: scadCode.value, copies, dims, dims_z: dzVal, orig_dims: _curOrigDims, _uniform_scale: _curUniform, scale_x: scaleFactors.x, scale_y: scaleFactors.y, scale_z: scaleFactors.z, rot_x: rotAngles.x, rot_y: rotAngles.y, rot_z: rotAngles.z, slot: null, filament: '', overrides: {} });
  }
  renderPlateQueue();
  setStatus('info', 'status_added_to_plate', { count: plateQueue.length });
});

// --- Submit formularza cięcia (Krok 1 -> Krok 2) ---
sliceForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (plateQueue.length === 0) {
    if (activeTab === 'file' && !fileInput.files.length) {
      setStatus('err', 'status_select_model');
      return;
    }
    if (activeTab === 'file' && fileInput.files[0]?.name.toLowerCase().endsWith('.gcode')) {
      await openUploadedGcodeInStep2(fileInput.files[0]);
      return;
    }
    if (activeTab === 'scad' && (!scadCode.value.trim() || !scadName.value.trim())) {
      setStatus('err', 'status_scad_name_required');
      return;
    }
  }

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
        const extraObj = {
          slot: (item.slot !== null && item.slot !== undefined && String(item.slot) !== '') ? Number(item.slot) : null,
          filament: item.filament || '',
          overrides: item.overrides || {},
          dims_z: item.dims_z ?? null,
          orig_dims: item.orig_dims || null,
        };
        if (item.type === 'file') {
          fd.append('files', item.file, item.file.name);
          meta.push({ type: 'file', name: item.name, file_index: fileIdx++, copies: item.copies, scale_x: item.scale_x, scale_y: item.scale_y, scale_z: item.scale_z, rot_x: item.rot_x || 0, rot_y: item.rot_y || 0, rot_z: item.rot_z || 0, ...extraObj });
        } else {
          meta.push({ type: 'scad', name: item.name, scad_code: item.scad_code, copies: item.copies, scale_x: item.scale_x, scale_y: item.scale_y, scale_z: item.scale_z, rot_x: item.rot_x || 0, rot_y: item.rot_y || 0, rot_z: item.rot_z || 0, ...extraObj });
        }
      }
      fd.append('items_meta', JSON.stringify(meta));
    } else {
      if (activeTab === 'scad') fd.delete('file');
      else { fd.delete('scad_code'); fd.delete('scad_name'); }
      fd.append('scale_x', String(scaleFactors.x));
      fd.append('scale_y', String(scaleFactors.y));
      fd.append('scale_z', String(scaleFactors.z));
      fd.set('copies', '1');
    }
    const _lh = document.getElementById('layerHeightInput')?.value?.trim() || '';
    const _wl = document.getElementById('wallLoopsInput')?.value?.trim() || '';
    const _tl = document.getElementById('topShellsInput')?.value?.trim() || '';
    const _bl = document.getElementById('bottomShellsInput')?.value?.trim() || '';
    const _id = document.getElementById('infillDensityInput')?.value?.trim() || '';
    const _ip = document.getElementById('infillPatternSelect')?.value?.trim() || '';
    if (_lh) fd.set('layer_height', _lh); else fd.delete('layer_height');
    if (_wl) fd.set('wall_loops', _wl); else fd.delete('wall_loops');
    const _wg = (document.getElementById('wallGeneratorSelect')?.value || '').trim();
    if (_wg) fd.set('wall_generator', _wg); else fd.delete('wall_generator');
    if (_tl) fd.set('top_shell_layers', _tl); else fd.delete('top_shell_layers');
    if (_bl) fd.set('bottom_shell_layers', _bl); else fd.delete('bottom_shell_layers');
    if (_id) fd.set('infill_density', _id); else fd.delete('infill_density');
    if (_ip) fd.set('infill_pattern', _ip); else fd.delete('infill_pattern');
    fd.set('rot_x', String(rotAngles.x || 0));
    fd.set('rot_y', String(rotAngles.y || 0));
    fd.set('rot_z', String(rotAngles.z || 0));
    const res = await _orclipperFetchSlice('/slice', { method: 'POST', body: fd });
    const data = await res.json();
    if (!res.ok) {
      setStatus('err', 'status_slice_error', { error: data.stderr || data.status || res.statusText });
      return;
    }

    const filLabel = filamentSelect.options[filamentSelect.selectedIndex]?.textContent || '';
    const procLabel = processSelect.options[processSelect.selectedIndex]?.textContent || '';
    const matMatch = filLabel.match(/\b(PLA\+?|PETG|ABS|ASA|TPU|PA12?-CF|PA|PC)\b/i);

    activeArtifact = {
      source: 'sliced',
      job_id: data.job_id,
      project_id: data.project_id || null,
      file: data.file,
      plates: data.plates,
      activePlateIndex: 1,
      slot: Number(slotSelect.value || 0),
      filamentLabel: filLabel,
      processLabel: procLabel,
      materialType: matMatch ? matMatch[1].toUpperCase() : '',
      est_time: data.est_time || '',
      est_weight: data.est_weight || '',
      sentPlates: new Set(),
      plateCache: new Map(),
      platePromises: new Map(),
    };

    const tr = (k, fb) => (window.t ? window.t(k) : fb);
    step2SourceBadge.textContent = tr('source_sliced', 'Nowe cięcie');
    step2SourceBadge.className = 'source-pill';
    step2ThumbWrap.style.display = 'none';
    step2ReadonlyNote.style.display = 'none';
    populateStep2Slots();
    setStatus('ok', data.cached ? 'status_sliced_cached' : 'status_sliced_ok');
    goToStep(2);
    await loadSlicedPlate(1);
  } catch (err) {
    console.error('[Orclipper]', err);
    setStatus('err', 'status_connection_error', { error: err.message });
  } finally {
    sliceBtn.disabled = false;
  }
});

// --- Nadpisanie obrysów i wypełnienia (Krok 1) ---
(function initStrengthOverrides() {
  const lhInp = document.getElementById('layerHeightInput');
  const wlInp = document.getElementById('wallLoopsInput');
  const tlInp = document.getElementById('topShellsInput');
  const blInp = document.getElementById('bottomShellsInput');
  const idInp = document.getElementById('infillDensityInput');
  const ipSel = document.getElementById('infillPatternSelect');
  const badge = document.getElementById('strengthBadge');
  const adhesionBadge = document.getElementById('adhesionBadge');
  const travelBadge = document.getElementById('travelBadge');
  const details = document.getElementById('strengthDetails');
  const prevSvg = document.getElementById('infillPreviewSvg');
  const prevName = document.getElementById('infillPreviewName');
  const prevDesc = document.getElementById('infillPreviewDesc');
  const wgSel = document.getElementById('wallGeneratorSelect');
  const wgPrevSvg = document.getElementById('wallGenPreviewSvg');
  const wgPrevName = document.getElementById('wallGenPreviewName');
  const wgPrevDesc = document.getElementById('wallGenPreviewDesc');
  const flsInp = document.getElementById('firstLayerSpeedInput');
  const btInp = document.getElementById('bedTempInput');
  const zhInp = document.getElementById('zHopInput');
  const zhtSel = document.getElementById('zHopTypeSelect');
  const ncInp = document.getElementById('noCoolingLayersInput');
  const tsInp = document.getElementById('travelSpeedInput');
  const taInp = document.getElementById('travelAccelInput');
  const frChk = document.getElementById('disableReduceInfillRetractInput');
  const lwInp = document.getElementById('lineWidthInput');
  const owsInp = document.getElementById('outerWallSpeedInput');
  const ntInp = document.getElementById('nozzleTempInput');
  const fsInp = document.getElementById('fanSpeedInput');
  const ofsInp = document.getElementById('overhangFanSpeedInput');
  const spSel = document.getElementById('seamPositionSelect');
  const efInp = document.getElementById('elephantFootInput');
  if (!lhInp || !wlInp || !tlInp || !blInp || !idInp || !ipSel || !badge || !details) return;

  const PATTERN_SVGS = {
    '': '<svg viewBox="0 0 64 64"><rect x="10" y="10" width="44" height="44" rx="6" fill="none" stroke="#52525b" stroke-dasharray="5 4" stroke-width="2"/><path d="M20 26 H44 M20 38 H36" fill="none" stroke="#8e8e93" stroke-width="2.4" stroke-linecap="round"/></svg>',
    gyroid: '<svg viewBox="0 0 64 64"><path d="M0 16 Q16 2 32 16 T64 16 M0 48 Q16 34 32 48 T64 48" fill="none" stroke="#7cc4ff" stroke-width="2.2"/><path d="M16 0 Q30 16 16 32 T16 64 M48 0 Q62 16 48 32 T48 64" fill="none" stroke="#38bdf8" stroke-opacity="0.7" stroke-width="2"/></svg>',
    grid: '<svg viewBox="0 0 64 64"><path d="M0 32 L32 0 M0 64 L64 0 M32 64 L64 32 M32 0 L64 32 M0 0 L64 64 M0 32 L32 64" fill="none" stroke="#7cc4ff" stroke-width="2"/></svg>',
    cubic: '<svg viewBox="0 0 64 64"><path d="M0 20 H64 M0 46 H64 M10 0 L42 64 M38 0 L64 52 M0 16 L24 64 M54 0 L22 64 M26 0 L0 52 M64 16 L40 64" fill="none" stroke="#7cc4ff" stroke-width="1.8"/></svg>',
    adaptivecubic: '<svg viewBox="0 0 64 64"><path d="M0 64 L64 0 M0 0 L64 64 M0 32 H64 M32 0 V64" fill="none" stroke="#7cc4ff" stroke-opacity="0.5" stroke-width="1.5"/><path d="M0 16 H64 M0 48 H64 M16 0 V64 M48 0 V64 M0 16 L16 0 M48 0 L64 16 M0 48 L16 64 M48 64 L64 48" fill="none" stroke="#7cc4ff" stroke-width="1.8"/></svg>',
    crosshatch: '<svg viewBox="0 0 64 64"><path d="M2 14 L14 26 L26 14 L38 26 L50 14 L62 26 M2 38 L14 50 L26 38 L38 50 L50 38 L62 50" fill="none" stroke="#7cc4ff" stroke-width="2"/><path d="M14 2 L26 14 L14 26 L26 38 L14 50 L26 62 M38 2 L50 14 L38 26 L50 38 L38 50 L50 62" fill="none" stroke="#38bdf8" stroke-opacity="0.65" stroke-width="1.8"/></svg>',
    rectilinear: '<svg viewBox="0 0 64 64"><path d="M0 12 H64 M0 28 H64 M0 44 H64 M0 58 H64" fill="none" stroke="#7cc4ff" stroke-width="2"/><path d="M12 0 V64 M28 0 V64 M44 0 V64 M58 0 V64" fill="none" stroke="#38bdf8" stroke-opacity="0.45" stroke-width="2"/></svg>',
    alignedrectilinear: '<svg viewBox="0 0 64 64"><path d="M0 10 H64 M0 21 H64 M0 32 H64 M0 43 H64 M0 54 H64" fill="none" stroke="#7cc4ff" stroke-width="2"/></svg>',
    triangles: '<svg viewBox="0 0 64 64"><path d="M0 18 H64 M0 46 H64 M0 46 L26 0 M16 64 L52 0 M44 64 L64 28 M18 0 L54 64 M0 16 L28 64 M46 0 L64 32" fill="none" stroke="#7cc4ff" stroke-width="1.8"/></svg>',
    '3dhoneycomb': '<svg viewBox="0 0 64 64"><path d="M10 4 L22 4 L28 15 L22 26 L10 26 L4 15 Z M38 4 L50 4 L56 15 L50 26 L38 26 L32 15 Z M24 26 L36 26 L42 37 L36 48 L24 48 L18 37 Z M10 48 L22 48 L28 59 M38 48 L50 48 L56 59 M28 15 H32 M4 15 H0 M56 15 H64 M18 37 H0 M42 37 H64" fill="none" stroke="#7cc4ff" stroke-width="1.9"/></svg>',
    lightning: '<svg viewBox="0 0 64 64"><path d="M6 6 L18 22 L12 34 M18 22 L32 16 L44 6 M32 16 L38 30 L56 22 M38 30 L32 46 L48 54 M32 46 L20 58" fill="none" stroke="#7cc4ff" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  const PATTERN_FALLBACK_DESC = {
    '': 'Używa wzoru zapisanego w wybranym profilu procesu.',
    gyroid: 'Równomierna wytrzymałość w 3 osiach, brak kolizji dyszy z liniami — najlepszy wybór uniwersalny.',
    grid: 'Szybki i sztywny, ale dysza przecina własne ścieżki na tej samej warstwie (może terkotać).',
    cubic: 'Mocny w 3 osiach z zamkniętymi komórkami — dobry dla części konstrukcyjnych.',
    adaptivecubic: 'Gęstszy przy ściankach i górze, rzadszy w środku — oszczędza czas i filament.',
    crosshatch: 'Szybki jak Grid, ale bez przecinania ścieżek — cichy i dobry do dużych brył.',
    rectilinear: 'Szybki, naprzemienny (bez kolizji dyszy); wymagany przy 100% wypełnienia.',
    alignedrectilinear: 'Równoległe linie w jednym kierunku — bardzo szybki, sztywny głównie w jednej osi.',
    triangles: 'Bardzo duża sztywność w płaszczyźnie XY, odporny na ściskanie boczne.',
    '3dhoneycomb': 'Wysoka wytrzymałość w 3D, ale wolniejszy druk i więcej drgań.',
    lightning: 'Minimalne zużycie filamentu — podpiera wyłącznie górne ścianki (figurki, dekoracje).',
  };

  const chips = details.querySelectorAll('.strength-chip');
  const WALL_GEN_SVGS = {
    '': '<svg viewBox="0 0 64 64"><rect x="10" y="10" width="44" height="44" rx="6" fill="none" stroke="#52525b" stroke-dasharray="5 4" stroke-width="2"/><path d="M20 26 H44 M20 38 H36" fill="none" stroke="#8e8e93" stroke-width="2.4" stroke-linecap="round"/></svg>',
    classic: '<svg viewBox="0 0 64 64"><path d="M8 54 L32 10 L56 54" fill="none" stroke="#7cc4ff" stroke-width="4" stroke-linejoin="round"/><path d="M18 54 L32 28 L46 54" fill="none" stroke="#38bdf8" stroke-width="4" stroke-linejoin="round"/><circle cx="32" cy="19" r="2.2" fill="#f87171"/></svg>',
    arachne: '<svg viewBox="0 0 64 64"><path d="M8 54 L32 10 L56 54" fill="none" stroke="#7cc4ff" stroke-width="4" stroke-linejoin="round"/><path d="M18 54 L32 26 L46 54" fill="none" stroke="#38bdf8" stroke-width="5.2" stroke-linejoin="round"/><path d="M27 54 L32 38 L37 54" fill="none" stroke="#7cc4ff" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  };

  const WALL_GEN_FALLBACK_DESC = {
    '': 'Używa generatora ścianek zapisanego w wybranym profilu procesu.',
    classic: 'Stała szerokość linii — przewidywalne wymiary, ale w cienkich miejscach i narożnikach może zostawiać mikroszczeliny.',
    arachne: 'Zmienna szerokość ścieżek — dokładnie wypełnia cienkie ścianki, zaokrąglenia i detale bez mikroszczelin.',
  };

  window._orclipperInfillPreview = { svgs: PATTERN_SVGS, descs: PATTERN_FALLBACK_DESC };
  const allInputs = [lhInp, wlInp, tlInp, blInp, idInp, ipSel, wgSel, lwInp, owsInp, spSel, ntInp, btInp, flsInp, ncInp, fsInp, ofsInp, efInp, zhInp, zhtSel, tsInp, taInp, frChk].filter(Boolean);

  function updateStrengthUI() {
    const tr = (k, fb, vars) => (window.t ? window.t(k, vars) : fb);
    const placeholderTxt = tr('strength_from_profile', 'Z profilu');
    [lhInp, wlInp, tlInp, blInp, idInp, lwInp, owsInp, ntInp, btInp, flsInp, ncInp, fsInp, ofsInp, efInp, zhInp, tsInp, taInp].forEach((el) => { if (el) el.placeholder = placeholderTxt; });

    const lh = lhInp.value.trim();
    const wl = wlInp.value.trim();
    const tl = tlInp.value.trim();
    const bl = blInp.value.trim();
    const id = idInp.value.trim();
    const ip = ipSel.value.trim();

    const parts = [];
    if (lh) parts.push(`${lh} mm`);
    if (wl) parts.push(tr('strength_walls_short', `${wl} obr.`, { n: wl }));
    if (tl || bl) {
      const tbShort = tr('strength_shells_short', `G${tl || '·'}/D${bl || '·'}`, { t: tl || '·', b: bl || '·' });
      parts.push(tbShort);
    }
    if (id) parts.push(`${id}%`);
    if (ip) {
      const optTxt = ipSel.options[ipSel.selectedIndex]?.textContent || ip;
      parts.push(optTxt);
    }
    const wg = (wgSel?.value || '').trim();
    if (wg) {
      const wgTxt = wgSel.options[wgSel.selectedIndex]?.textContent || wg;
      parts.push(wgTxt);
    }
    const lw = (lwInp?.value || '').trim();
    if (lw) parts.push(`W:${lw}`);
    const ows = (owsInp?.value || '').trim();
    if (ows) parts.push(`${ows} mm/s`);
    const sp = (spSel?.value || '').trim();
    if (sp) {
      const spMap = { aligned: 'Szew: Aligned', back: 'Szew: Back', nearest: 'Szew: Nearest', random: 'Szew: Random' };
      parts.push(spMap[sp] || sp);
    }

    const setBadge = (el, items) => {
      if (!el) return;
      if (items.length) {
        el.textContent = items.join(' · ');
        el.classList.add('active');
      } else {
        el.textContent = placeholderTxt;
        el.classList.remove('active');
      }
    };

    const adhesionParts = [];
    const nt = (ntInp?.value || '').trim();
    if (nt) adhesionParts.push(`D:${nt}°C`);
    const bt = (btInp?.value || '').trim();
    if (bt) adhesionParts.push(`S:${bt}°C`);
    const fls = (flsInp?.value || '').trim();
    if (fls) adhesionParts.push(`1w:${fls}`);
    const nc = (ncInp?.value || '').trim();
    if (nc) adhesionParts.push(`0%:${nc}w`);
    const fs = (fsInp?.value || '').trim();
    if (fs) adhesionParts.push(`Fan ${fs}%`);
    const ofs = (ofsInp?.value || '').trim();
    if (ofs) adhesionParts.push(`Naw.${ofs}%`);
    const ef = (efInp?.value || '').trim();
    if (ef) adhesionParts.push(`EF ${ef}`);

    const travelParts = [];
    const zh = (zhInp?.value || '').trim();
    if (zh) travelParts.push(`Z-hop ${zh} mm`);
    const zht = (zhtSel?.value || '').trim();
    if (zht) travelParts.push(zht.replace(' Lift', ''));
    const ts = (tsInp?.value || '').trim();
    if (ts) travelParts.push(`T:${ts}`);
    const ta = (taInp?.value || '').trim();
    if (ta) travelParts.push(`A:${ta}`);
    if (frChk?.checked) travelParts.push('Retr.');

    setBadge(badge, parts);
    setBadge(adhesionBadge, adhesionParts);
    setBadge(travelBadge, travelParts);
    allInputs.forEach((el) => {
      const fld = el.closest('.strength-field');
      if (!fld) return;
      const isActive = el.type === 'checkbox' ? Boolean(el.checked) : el.value.trim() !== '';
      fld.classList.toggle('is-overridden', isActive);
    });
    document.querySelectorAll('.strength-preview-group').forEach((grp) => {
      grp.classList.toggle('has-overridden', Boolean(grp.querySelector('.strength-field.is-overridden')));
    });
    if (typeof window._syncQueueDiffHighlights === 'function') window._syncQueueDiffHighlights();

    if (prevSvg) prevSvg.innerHTML = PATTERN_SVGS[ip] || PATTERN_SVGS[''];
    if (prevName) {
      prevName.textContent = ip
        ? (ipSel.options[ipSel.selectedIndex]?.textContent || ip)
        : tr('infill_name_profile', 'Wzór z profilu');
    }
    if (typeof window._syncOpenQueueInfillPreviews === 'function') window._syncOpenQueueInfillPreviews();
    if (prevDesc) {
      const descKey = ip ? `infill_desc_${ip}` : 'infill_desc_default';
      prevDesc.textContent = tr(descKey, PATTERN_FALLBACK_DESC[ip] || PATTERN_FALLBACK_DESC['']);
    }

    if (wgPrevSvg) wgPrevSvg.innerHTML = WALL_GEN_SVGS[wg] || WALL_GEN_SVGS[''];
    if (wgPrevName) {
      wgPrevName.textContent = wg
        ? (wgSel?.options[wgSel.selectedIndex]?.textContent || wg)
        : tr('wall_gen_name_profile', 'Generator z profilu');
    }
    if (wgPrevDesc) {
      const wgKey = wg ? `wall_gen_desc_${wg}` : 'wall_gen_desc_default';
      wgPrevDesc.textContent = tr(wgKey, WALL_GEN_FALLBACK_DESC[wg] || WALL_GEN_FALLBACK_DESC['']);
    }

    chips.forEach((ch) => {
      const match =
        (ch.dataset.lh || '') === lh &&
        (ch.dataset.wl || '') === wl &&
        (ch.dataset.tl || '') === tl &&
        (ch.dataset.bl || '') === bl &&
        (ch.dataset.id || '') === id &&
        (ch.dataset.ip || '') === ip;
      ch.classList.toggle('active', match);
    });
  }

  allInputs.forEach((el) => {
    el.addEventListener('input', updateStrengthUI);
    el.addEventListener('change', updateStrengthUI);
  });

  chips.forEach((ch) => {
    ch.addEventListener('click', () => {
      lhInp.value = ch.dataset.lh || '';
      wlInp.value = ch.dataset.wl || '';
      tlInp.value = ch.dataset.tl || '';
      blInp.value = ch.dataset.bl || '';
      idInp.value = ch.dataset.id || '';
      ipSel.value = ch.dataset.ip || '';
      updateStrengthUI();
    });
  });

  document.addEventListener('orclipper:i18n-changed', updateStrengthUI);
  updateStrengthUI();
})();

window._orclipperFetchPrint = _orclipperFetchPrint;


// --- Dodawanie do kolejki wydruków z Kroku 3 ---

document.getElementById('step2QueueAllBtn')?.addEventListener('click', async () => {
  if (!activeArtifact || activeArtifact.source !== 'sliced') return;
  const plates = Array.isArray(activeArtifact.plates) ? activeArtifact.plates : [];
  if (plates.length <= 1) return;
  if (!activeArtifact.queuedPlates) activeArtifact.queuedPlates = new Set();

  const btn = document.getElementById('step2QueueAllBtn');
  const nextBtn = document.getElementById('step2NextBtn');
  const backBtn = document.getElementById('step2BackBtn');
  if (btn) btn.disabled = true;
  if (nextBtn) nextBtn.disabled = true;
  if (backBtn) backBtn.disabled = true;

  const selOpt = (window.HAS_SPOOLMAN && step2SlotSelect && step2SlotSelect.options.length)
    ? step2SlotSelect.options[step2SlotSelect.selectedIndex]
    : null;
  const spoolId = selOpt?.dataset?.spoolId || '';
  const rawDatasetPrice = Number(selOpt?.dataset?.unitPrice);
  const costPerG = (spoolId && typeof pricingData.spool_cost_per_g?.[String(spoolId)] === 'number')
    ? pricingData.spool_cost_per_g[String(spoolId)]
    : (Number.isFinite(rawDatasetPrice) && rawDatasetPrice > 0 ? rawDatasetPrice : null);
  const curr = pricingData.currency || 'zł';
  const watts = pricingData.printer_avg_watts || 0;
  const kwhPrice = pricingData.electricity_price_kwh || 0;

  let added = 0;
  try {
    const todo = plates.filter((pl) => !activeArtifact.queuedPlates.has(pl.index));
    for (let i = 0; i < todo.length; i += 1) {
      const pl = todo[i];
      setStatus('info', 'status_queueing_plate_progress', { cur: i + 1, total: todo.length });
      let uploadedFile = pl.file || '';
      if (!activeArtifact.sentPlates.has(pl.index)) {
        const fd = new FormData();
        fd.append('job_id', activeArtifact.job_id);
        fd.append('start_print', 'false');
        fd.append('plate', String(pl.index));
        fd.append('filename', uploadedFile);
        if (activeArtifact.project_id) fd.append('project_id', activeArtifact.project_id);
        if (selOpt) {
          fd.append('slot', selOpt.value);
          if (selOpt.dataset.spoolId) fd.append('spool_id', selOpt.dataset.spoolId);
        }
        const res = await fetch('/upload', { method: 'POST', body: fd });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || data.status || res.statusText);
        uploadedFile = data.file || uploadedFile;
        activeArtifact.sentPlates.add(pl.index);
      }

      const qfd = new FormData();
      qfd.append('filename', uploadedFile);
      if (selOpt) qfd.append('slot', selOpt.value);
      if (pl.est_time) qfd.append('est_time', pl.est_time);
      if (pl.est_weight) qfd.append('est_weight', pl.est_weight);
      if (activeArtifact.project_id) qfd.append('project_id', activeArtifact.project_id);

      const wg = parseWeightGrams(pl.est_weight);
      const ts = parseDurationSec(pl.est_time);
      const fc = (wg > 0 && typeof costPerG === 'number' && costPerG > 0) ? wg * costPerG : null;
      const pc = (watts > 0 && kwhPrice > 0 && ts > 0) ? (ts / 3600) * (watts / 1000) * kwhPrice : null;
      if (fc !== null || pc !== null) {
        const tot = (fc || 0) + (pc || 0);
        const costTxt = fc !== null ? (pc !== null ? `~${fmtMoney(tot, curr)}` : fmtMoney(tot, curr)) : `~${fmtMoney(tot, curr)}`;
        qfd.append('cost_text', costTxt);
      }

      const qr = await fetch('/api/queue', { method: 'POST', body: qfd });
      const qd = await qr.json().catch(() => ({}));
      if (!qr.ok) throw new Error(qd.detail || qd.status || `HTTP ${qr.status}`);
      activeArtifact.queuedPlates.add(pl.index);
      added += 1;
      renderPlateTabs();
    }
    window.orclipperRefreshQueue?.(false);
    setStatus('ok', 'status_queued_all_plates', { count: added });
    resetWorkflowAfterStep3();
  } catch (e) {
    setStatus('err', e.message || 'Error');
  } finally {
    if (nextBtn) nextBtn.disabled = false;
    if (backBtn) backBtn.disabled = false;
    renderPlateTabs();
  }
});

document.getElementById('step3QueueBtn')?.addEventListener('click', async () => {
  if (!activeArtifact || activeArtifact.source !== 'sliced') return;
  const qBtn3 = document.getElementById('step3QueueBtn');
  step3ActionRunning = true;
  if (qBtn3) qBtn3.disabled = true;
  if (step3SendOnlyBtn) step3SendOnlyBtn.disabled = true;
  syncStep3PrintBtnState();
  try {
    let uploadedFile = activeArtifact.file || '';
    if (!activeArtifact.sentPlates.has(activeArtifact.activePlateIndex)) {
      setStatus('info', 'status_uploading');
      const fd = new FormData();
      fd.append('job_id', activeArtifact.job_id);
      fd.append('start_print', 'false');
      fd.append('plate', String(activeArtifact.activePlateIndex));
      fd.append('filename', uploadedFile);
      if (activeArtifact.project_id) fd.append('project_id', activeArtifact.project_id);
      if (window.HAS_SPOOLMAN && step2SlotSelect && step2SlotSelect.options.length) {
        const opt = step2SlotSelect.options[step2SlotSelect.selectedIndex];
        fd.append('slot', opt.value);
        if (opt.dataset.spoolId) fd.append('spool_id', opt.dataset.spoolId);
      }
      const res = await fetch('/upload', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || data.status || res.statusText);
      uploadedFile = data.file || uploadedFile;
      activeArtifact.sentPlates.add(activeArtifact.activePlateIndex);
      renderPlateTabs();
    }
    const qfd = new FormData();
    qfd.append('filename', uploadedFile);
    if (window.HAS_SPOOLMAN && step2SlotSelect && step2SlotSelect.options.length) {
      qfd.append('slot', step2SlotSelect.value);
    }
    if (activeArtifact.est_time) qfd.append('est_time', activeArtifact.est_time);
    if (activeArtifact.est_weight) qfd.append('est_weight', activeArtifact.est_weight);
    const cost = calcPrintCost();
    if (cost?.totalText) qfd.append('cost_text', cost.totalText);
    if (activeArtifact.project_id) qfd.append('project_id', activeArtifact.project_id);
    if (window._editingQueueItemId) qfd.append('replace_item_id', window._editingQueueItemId);

    const qr = await fetch('/api/queue', { method: 'POST', body: qfd });
    const qd = await qr.json().catch(() => ({}));
    if (!qr.ok) throw new Error(qd.detail || qd.status || `HTTP ${qr.status}`);
    window._editingQueueItemId = null;
    renderStep3();
    window.orclipperRefreshQueue?.(false);
    setStatus('ok', 'status_added_print_queue', { file: uploadedFile });
    if (!activeArtifact || activeArtifact.sentPlates.size >= (activeArtifact.plates?.length || 1)) {
      resetWorkflowAfterStep3();
    }
  } catch (e) {
    setStatus('err', e.message || 'Error');
  } finally {
    step3ActionRunning = false;
    if (qBtn3) qBtn3.disabled = false;
    if (step3SendOnlyBtn) step3SendOnlyBtn.disabled = false;
    syncStep3PrintBtnState();
  }
});

// --- Edycja pozycji dodanych na Stół roboczy + ładowanie zapisanej receptury projektu ---
var editingPlateIdx = null;

function _ensurePlateEditBanner() {
  let banner = document.getElementById('plateEditBanner');
  if (banner) return banner;
  banner = document.createElement('div');
  banner.id = 'plateEditBanner';
  banner.className = 'plate-edit-banner';
  banner.style.display = 'none';
  const anchor = document.getElementById('tabFileBtn')?.parentElement || sliceForm?.firstElementChild;
  if (anchor && anchor.parentElement) {
    anchor.parentElement.insertBefore(banner, anchor);
  }
  return banner;
}

function setEditPlateMode(idx) {
  editingPlateIdx = (idx !== null && idx !== undefined && plateQueue[idx]) ? idx : null;
  const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);
  if (addToPlateBtn) {
    addToPlateBtn.textContent = editingPlateIdx !== null
      ? tr('btn_save_plate_item', '✓ Zapisz zmiany')
      : tr('btn_add_to_plate', '+ Dodaj do projektu');
    addToPlateBtn.classList.toggle('is-edit-save', editingPlateIdx !== null);
  }
  const banner = _ensurePlateEditBanner();
  if (banner) {
    if (editingPlateIdx !== null && plateQueue[editingPlateIdx]) {
      const it = plateQueue[editingPlateIdx];
      const kind = it.type === 'scad' ? 'OpenSCAD' : tr('queue_kind_file', 'Plik 3D');
      banner.innerHTML =
        `<div class="plate-edit-banner-txt">` +
          `<span class="plate-edit-dot"></span>` +
          `<div class="plate-edit-banner-copy">` +
            `<div class="plate-edit-banner-head"><strong>${_escHtml(tr('plate_edit_banner_title', 'Edytujesz element projektu'))}:</strong> <span>${_escHtml(it.name)}</span> <em class="plate-edit-kind">(${_escHtml(kind)})</em></div>` +
            `<div class="plate-edit-sub">${_escHtml(tr('plate_edit_banner_hint', 'Zmień kod, wymiary, skalę lub obrót i kliknij „Zapisz zmiany”.'))}</div>` +
          `</div>` +
        `</div>` +
        `<div class="plate-edit-banner-actions">` +
          `<button type="button" class="plate-edit-save-btn">${_escHtml(tr('btn_save_plate_item', '✓ Zapisz zmiany'))}</button>` +
          `<button type="button" class="plate-edit-cancel-btn">${_escHtml(tr('plate_edit_cancel', 'Anuluj'))}</button>` +
        `</div>`;
      banner.querySelector('.plate-edit-save-btn')?.addEventListener('click', () => addToPlateBtn?.click());
      banner.querySelector('.plate-edit-cancel-btn')?.addEventListener('click', () => {
        setEditPlateMode(null);
        setStatus('info', 'status_plate_edit_cancelled');
      });
      banner.style.display = 'flex';
    } else {
      banner.style.display = 'none';
      banner.innerHTML = '';
    }
  }
  if (typeof renderPlateQueue === 'function') renderPlateQueue();
}

async function loadPlateItemIntoEditor(item, opts = {}) {
  if (!item) return;
  const shouldScroll = Boolean(opts.scroll);
  const shouldNotify = Boolean(opts.notify);
  const prevOrigDims = origDims;

  if (item.type === 'scad') {
    document.getElementById('tabScadBtn')?.click();
    if (scadName) scadName.value = item.name || '';
    if (window.orclipperScadEditor && typeof window.orclipperScadEditor.setValue === 'function') {
      window.orclipperScadEditor.setValue(item.scad_code || '');
    } else if (scadCode) {
      scadCode.value = item.scad_code || '';
      scadCode.dispatchEvent(new Event('input', { bubbles: true }));
    }
  } else if (item.type === 'file' && item.file) {
    document.getElementById('tabFileBtn')?.click();
    try {
      const dt = new DataTransfer();
      dt.items.add(item.file);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change'));
    } catch {}
  }

  if (shouldScroll) {
    const dimDetails = document.getElementById('dimX')?.closest('details');
    if (dimDetails) dimDetails.open = true;
    const targetEl = document.getElementById('plateEditBanner')
      || document.getElementById('tabFileBtn')?.parentElement
      || sliceForm;
    targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  if (shouldNotify) {
    setStatus('info', 'status_plate_item_editing', {
      name: item.name || '',
      kind: item.type === 'scad' ? 'OpenSCAD' : '3D',
    });
  }

  // Zastosuj skalę i obrót po załadowaniu geometrii (polling zamiast ślepego 150 ms)
  const applyGeom = () => {
    const sx = Number(item.scale_x) || 1;
    const sy = Number(item.scale_y) || 1;
    const sz = Number(item.scale_z) || 1;
    const isUni = Math.abs(sx - sy) < 1e-4 && Math.abs(sx - sz) < 1e-4;
    if (uniformScale) uniformScale.checked = isUni;
    scaleFactors = { x: sx, y: sy, z: sz };
    if (scalePct) {
      scalePct.value = isUni ? (sx * 100).toFixed(1).replace(/\.0$/, '') : '';
    }
    const rx = ((Number(item.rot_x) || 0) % 360 + 360) % 360;
    const ry = ((Number(item.rot_y) || 0) % 360 + 360) % 360;
    const rz = ((Number(item.rot_z) || 0) % 360 + 360) % 360;
    resetRotationState(false);
    for (let i = 0; i < Math.round(rx / 90); i++) rotateModelAxis('x');
    for (let i = 0; i < Math.round(ry / 90); i++) rotateModelAxis('y');
    for (let i = 0; i < Math.round(rz / 90); i++) rotateModelAxis('z');
    applyPreviewScale();
  };

  const started = Date.now();
  const waitAndApply = () => {
    const loadedNew = item.type === 'file' ? Boolean(origDims && origDims !== prevOrigDims) : true;
    if (loadedNew || Date.now() - started > 650) {
      setTimeout(applyGeom, item.type === 'file' ? 50 : 120);
      return;
    }
    setTimeout(waitAndApply, 50);
  };
  setTimeout(waitAndApply, 60);
}

// Przechwycenie kliknięcia addToPlateBtn w trybie edycji (capture=true)
addToPlateBtn?.addEventListener('click', (e) => {
  if (editingPlateIdx === null || !plateQueue[editingPlateIdx]) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  const prev = plateQueue[editingPlateIdx];
  const copies = Math.max(1, Math.min(100, Number(prev?.copies) || 1));
  const dzIn = parseFloat(document.getElementById('dimZ')?.value);
  const dims_z = Number.isFinite(dzIn) && dzIn > 0
    ? Math.round(dzIn * 10) / 10
    : (origDims ? Math.round(origDims.z * scaleFactors.z * 10) / 10 : (prev.dims_z ?? null));
  const dims = origDims
    ? `${(origDims.x * scaleFactors.x).toFixed(0)}×${(origDims.y * scaleFactors.y).toFixed(0)}×${(origDims.z * scaleFactors.z).toFixed(0)} mm`
    : (prev.dims || '');
  const nextOrigDims = (origDims && origDims.x > 0 && origDims.y > 0 && origDims.z > 0)
    ? { x: Math.round(origDims.x * 100) / 100, y: Math.round(origDims.y * 100) / 100, z: Math.round(origDims.z * 100) / 100 }
    : (prev.orig_dims || null);
  const keepMeta = {
    dims_z,
    orig_dims: nextOrigDims,
    _uniform_scale: Math.abs(scaleFactors.x - scaleFactors.y) < 1e-4 && Math.abs(scaleFactors.y - scaleFactors.z) < 1e-4,
    slot: prev.slot ?? null,
    filament: prev.filament || '',
    overrides: prev.overrides || {},
    _open: Boolean(prev._open),
  };
  if (activeTab === 'scad') {
    plateQueue[editingPlateIdx] = {
      type: 'scad',
      name: (scadName?.value || '').trim() || 'openscad_model',
      scad_code: scadCode?.value || '',
      copies,
      dims,
      scale_x: scaleFactors.x,
      scale_y: scaleFactors.y,
      scale_z: scaleFactors.z,
      rot_x: rotAngles.x,
      rot_y: rotAngles.y,
      rot_z: rotAngles.z,
      ...keepMeta,
    };
  } else {
    const f = fileInput?.files?.[0] || prev.file;
    if (f) {
      plateQueue[editingPlateIdx] = {
        type: 'file',
        name: f.name,
        file: f,
        copies,
        dims,
        scale_x: scaleFactors.x,
        scale_y: scaleFactors.y,
        scale_z: scaleFactors.z,
        rot_x: rotAngles.x,
        rot_y: rotAngles.y,
        rot_z: rotAngles.z,
        ...keepMeta,
      };
    }
  }
  const savedName = plateQueue[editingPlateIdx]?.name || '';
  setEditPlateMode(null);
  setStatus('ok', 'status_plate_item_saved', { name: savedName });
  document.querySelector('.queue-box')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}, true);

window.orclipperLoadProject = async function(projectId, replaceQueueItemId = null) {
  try {
    setStatus('info', 'status_loading_project');
    const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const proj = await r.json();
    const s = proj.settings || {};

    window._editingQueueItemId = replaceQueueItemId || null;
    goToStep(1);

    const setVal = (sel, val, allowEmpty = true) => {
      const el = document.querySelector(sel);
      if (!el) return;
      const strVal = (val === undefined || val === null) ? '' : String(val);
      if (!allowEmpty && strVal === '') return;
      if (el.tagName === 'SELECT' && strVal !== '' && !Array.from(el.options).some((o) => o.value === strVal)) {
        return;
      }
      el.value = strVal;
      el.dispatchEvent(new Event('change'));
    };
    const setChk = (sel, val) => {
      const el = document.querySelector(sel);
      if (el && val !== undefined) {
        el.checked = Boolean(val);
        el.dispatchEvent(new Event('change'));
      }
    };

    if (s.slot !== undefined && s.slot !== null) setVal('#slotSelect', s.slot, false);
    if (s.filament) setVal('#filamentSelect', s.filament, false);
    if (s.process) setVal('#processSelect', s.process, false);
    setChk('input[name="auto_orient"]', s.auto_orient);
    setChk('input[name="auto_arrange"]', s.auto_arrange);
    setChk('input[name="enable_support"]', s.enable_support);
    setChk('#supportBuildPlateOnly', s.support_on_build_plate_only !== undefined ? Boolean(s.support_on_build_plate_only) : true);
    setVal('#supportType', s.support_type || 'tree');
    setVal('#supportTopZ', s.support_top_z_distance ?? '');
    setVal('#supportInterfaceSpacing', s.support_interface_spacing ?? '');
    setVal('#supportAngle', s.support_threshold_angle ?? '');
    if (typeof window._syncSupportSubOpt === 'function') window._syncSupportSubOpt();
    setChk('#varLayerEnable', s.variable_layer_height);
    if (s.brim_mode === 'off') {
      setChk('#brimEnable', false);
    } else {
      setChk('#brimEnable', true);
      setVal('#brimMode', s.brim_mode || 'auto');
      if (s.brim_width) setVal('#brimWidth', s.brim_width);
      setVal('#brimGap', s.brim_object_gap ?? '');
    }
    if (typeof window._syncBrimSubOpt === 'function') window._syncBrimSubOpt();
    setVal('#layerHeightInput', s.layer_height ?? '');
    setVal('#wallLoopsInput', s.wall_loops ?? '');
    setVal('#wallGeneratorSelect', s.wall_generator ?? '');
    setVal('#topShellsInput', s.top_shell_layers ?? '');
    setVal('#bottomShellsInput', s.bottom_shell_layers ?? '');
    setVal('#infillDensityInput', s.infill_density ?? '');
    setVal('#infillPatternSelect', s.infill_pattern ?? '');
    setVal('#firstLayerSpeedInput', s.first_layer_speed ?? '');
    setVal('#bedTempInput', s.bed_temp ?? '');
    setVal('#zHopInput', s.z_hop ?? '');
    setVal('#zHopTypeSelect', s.z_hop_type ?? '');
    setVal('#noCoolingLayersInput', s.no_cooling_first_layers ?? '');
    setVal('#travelSpeedInput', s.travel_speed ?? '');
    setVal('#travelAccelInput', s.travel_acceleration ?? '');
    setChk('#disableReduceInfillRetractInput', Boolean(s.disable_reduce_infill_retraction));
    setVal('#lineWidthInput', s.line_width ?? '');
    setVal('#outerWallSpeedInput', s.outer_wall_speed ?? '');
    setVal('#nozzleTempInput', s.nozzle_temp ?? '');
    setVal('#fanSpeedInput', s.fan_speed ?? '');
    setVal('#overhangFanSpeedInput', s.overhang_fan_speed ?? '');
    setPrintSequence(s.print_sequence === 'by_object' ? 'by_object' : 'by_layer');
    setVal('#seamPositionSelect', s.seam_position ?? '');
    setVal('#elephantFootInput', s.elefant_foot_compensation ?? '');

    const rawItems = Array.isArray(proj.items) ? proj.items : [];
    const hydrated = [];
    for (const it of rawItems) {
      if (it.type === 'file' && it.blob_sha) {
        const br = await fetch(`/api/projects/blob/${encodeURIComponent(it.blob_sha)}`);
        if (!br.ok) continue;
        const blob = await br.blob();
        const fileObj = new File([blob], it.name || 'model.stl', { type: 'application/octet-stream' });
        hydrated.push({ ...it, file: fileObj, dims: '' });
      } else if (it.type === 'scad') {
        hydrated.push({ ...it, dims: '' });
      }
    }

    plateQueue.length = 0;
    setEditPlateMode(null);
    const hasSingleCustom = hydrated.length === 1 && (
      (hydrated[0].slot !== null && hydrated[0].slot !== undefined)
      || Boolean(hydrated[0].filament)
      || Object.values(hydrated[0].overrides || {}).some((v) => String(v || '').trim() !== '')
    );
    if (hydrated.length > 1 || hasSingleCustom) {
      hydrated.forEach((h, hIdx) => {
        const entry = {
          ...h,
          name: (h.name && String(h.name).trim()) ? String(h.name).trim() : (h.file?.name || `${proj.name || 'model'}_${hIdx + 1}`),
          slot: h.slot ?? null,
          filament: h.filament || '',
          overrides: h.overrides || {},
          dims_z: h.dims_z ?? null,
          orig_dims: h.orig_dims || null,
        };
        _syncItemDimsFromOrig(entry);
        plateQueue.push(entry);
      });
      renderPlateQueue();
      await loadPlateItemIntoEditor(hydrated[0]);
    } else if (hydrated.length === 1) {
      renderPlateQueue();
      await loadPlateItemIntoEditor(hydrated[0]);
    }

    const cs = proj.cached_slice;
    if (cs && Array.isArray(cs.plates) && cs.plates.length > 0 && cs.job_id) {
      const pl0 = cs.plates[0];
      const filLabel = filamentSelect?.options[filamentSelect.selectedIndex]?.textContent || '';
      const procLabel = processSelect?.options[processSelect.selectedIndex]?.textContent || '';
      const matMatch = filLabel.match(/\b(PLA\+?|PETG|ABS|ASA|TPU|PA12?-CF|PA|PC)\b/i);
      activeArtifact = {
        source: 'sliced',
        _plateLoaded: false,
        job_id: cs.job_id,
        project_id: proj.id || projectId,
        file: cs.file || pl0.file,
        plates: cs.plates,
        activePlateIndex: pl0.index || 1,
        slot: Number(slotSelect?.value || 0),
        filamentLabel: filLabel,
        processLabel: procLabel,
        materialType: matMatch ? matMatch[1].toUpperCase() : '',
        tempsLabel: formatPlateTemps(pl0.temps),
        est_time: cs.est_time || pl0.est_time || '',
        est_weight: cs.est_weight || pl0.est_weight || '',
        est_time_sec: parseDurationSec(cs.est_time || pl0.est_time || ''),
        est_weight_g: parseWeightGrams(cs.est_weight || pl0.est_weight || ''),
        plate_plan: pl0.plate_plan || null,
        multi_slot: Boolean(pl0.multi_slot),
        used_slots: Array.isArray(pl0.used_slots) ? pl0.used_slots : null,
        tool_changes: Number(pl0.tool_changes || 0),
        sentPlates: new Set(),
        plateCache: new Map(),
        platePromises: new Map(),
      };
      const tr = (k, fb) => (window.t && window.t(k) !== k ? window.t(k) : fb);
      if (step2SourceBadge) {
        step2SourceBadge.textContent = tr('source_cached_project', 'Zapisane cięcie');
        step2SourceBadge.className = 'source-pill';
      }
      if (step2ThumbWrap) step2ThumbWrap.style.display = 'none';
      if (step2ReadonlyNote) step2ReadonlyNote.style.display = 'none';
      populateStep2Slots();
      updateStepperUI();
      setStatus(
        'ok',
        `${tr('status_project_loaded_ready', 'Wczytano projekt')} „${proj.name || projectId}” — ${tr('status_project_step2_ready', 'gotowy G-code dostępny od razu w Kroku 2 (Podgląd i slot)')}.`
      );
    } else {
      activeArtifact = null;
      updateStepperUI();
      setStatus('ok', 'status_project_loaded', { name: proj.name || projectId });
    }
  } catch (e) {
    setStatus('err', `Błąd wczytywania projektu: ${e.message}`);
  }
};

/* init_empty_project_hint */
if (typeof renderPlateQueue === 'function') renderPlateQueue();

/* ui_dropzone_and_scad_editor */
(() => {
  // Custom file dropzone
  const dz = document.getElementById('fileDropzone');
  const fi = document.getElementById('fileInput');
  const dzTitle = document.getElementById('fileDropTitle');
  const dzMeta = document.getElementById('fileDropMeta');
  if (dz && fi && dzTitle && dzMeta) {
    const updateDropLabel = () => {
      const f = fi.files && fi.files[0];
      if (f) {
        dzTitle.textContent = f.name;
        const kb = f.size / 1024;
        dzMeta.textContent = kb >= 1024 ? `${(kb / 1024).toFixed(2)} MB` : `${Math.max(1, Math.round(kb))} KB`;
      } else {
        dzTitle.textContent = window.t ? window.t('file_drop_title') : 'Kliknij lub przeciągnij plik tutaj';
        dzMeta.textContent = window.t ? window.t('file_drop_hint') : 'Obsługiwane formaty: .stl, .3mf, .scad';
      }
    };
    fi.addEventListener('change', updateDropLabel);
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('dragover'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('dragover'); }));
    dz.addEventListener('drop', (e) => {
      const files = e.dataTransfer?.files;
      if (files && files.length) {
        fi.files = files;
        fi.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  }

  // OpenSCAD syntax highlighting, line numbers & fullscreen
  const ta = document.getElementById('scadCode');
  const hl = document.querySelector('#scadHighlight code');
  const hlPre = document.getElementById('scadHighlight');
  const gutter = document.getElementById('scadGutter');
  const wrap = document.getElementById('scadEditorWrap');
  const fsBtn = document.getElementById('scadFullscreenBtn');
  if (ta && hl && hlPre && gutter && wrap) {
    const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const highlightScad = (code) => {
      const tokRe = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|\b(?:module|function|if|else|for|let|each|intersection_for|include|use|true|false|undef)\b|\b(?:cube|sphere|cylinder|polyhedron|circle|square|polygon|text|linear_extrude|rotate_extrude|translate|rotate|scale|resize|mirror|multmatrix|color|offset|hull|minkowski|union|difference|intersection|render|projection|surface|import|echo|assert)\b|\b\d+(?:\.\d+)?\b)/g;
      let out = '';
      let last = 0;
      let m;
      while ((m = tokRe.exec(code)) !== null) {
        if (m.index > last) out += esc(code.slice(last, m.index));
        const tok = m[0];
        let cls = 'scad-tok-num';
        if (tok.startsWith('//') || tok.startsWith('/*')) cls = 'scad-tok-cmt';
        else if (tok.startsWith('"')) cls = 'scad-tok-str';
        else if (/^(module|function|if|else|for|let|each|intersection_for|include|use|true|false|undef)$/.test(tok)) cls = 'scad-tok-kw';
        else if (/^[a-zA-Z_]/.test(tok)) cls = 'scad-tok-fn';
        out += `<span class="${cls}">${esc(tok)}</span>`;
        last = tokRe.lastIndex;
      }
      if (last < code.length) out += esc(code.slice(last));
      return out + (code.endsWith('\n') ? ' ' : '');
    };
    const syncEditor = () => {
      const val = ta.value || '';
      hl.innerHTML = highlightScad(val);
      const linesCount = Math.max(1, val.split('\n').length);
      let nums = '';
      for (let i = 1; i <= linesCount; i += 1) nums += (i === linesCount ? `${i}` : `${i}\n`);
      gutter.textContent = nums;
    };
    const syncScroll = () => {
      hlPre.scrollTop = ta.scrollTop;
      hlPre.scrollLeft = ta.scrollLeft;
      gutter.scrollTop = ta.scrollTop;
    };
    ta.addEventListener('input', syncEditor);
    ta.addEventListener('scroll', syncScroll);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        const s = ta.selectionStart, end = ta.selectionEnd;
        ta.value = ta.value.slice(0, s) + '  ' + ta.value.slice(end);
        ta.selectionStart = ta.selectionEnd = s + 2;
        syncEditor();
      }
    });
    // Also refresh when value is set programmatically (e.g. loading a project)
    const origDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
    if (origDesc && origDesc.set) {
      Object.defineProperty(ta, 'value', {
        configurable: true,
        get() { return origDesc.get.call(this); },
        set(v) {
          origDesc.set.call(this, v);
          syncEditor();
          if (!ta._orclipperCmSync) {
            ta.dispatchEvent(new CustomEvent('orclipper:scad-external-set', { detail: { value: String(v ?? '') } }));
          }
        },
      });
    }
    syncEditor();

    const shell = document.getElementById('scadEditorShell') || wrap;
    const stage = wrap.querySelector('.scad-code-stage');
    if (stage) {
      const liftForeignChildren = () => {
        for (const ch of [...stage.children]) {
          if (ch.id !== 'scadHighlight' && ch.id !== 'scadCode') {
            wrap.parentNode?.insertBefore(ch, wrap);
          }
        }
      };
      liftForeignChildren();
      new MutationObserver(liftForeignChildren).observe(stage, { childList: true });
    }
    if (fsBtn) {
      const setFs = (on) => {
        shell.classList.toggle('fullscreen', on);
        fsBtn.textContent = on
          ? (window.t ? window.t('btn_exit_fullscreen') : '✕ Zamknij pełny ekran')
          : (window.t ? window.t('btn_fullscreen') : '⛶ Pełny ekran');
        if (on) ta.focus();
      };
      fsBtn.addEventListener('click', () => setFs(!shell.classList.contains('fullscreen')));
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && shell.classList.contains('fullscreen')) setFs(false);
      });
    }
  }
})();

/* 3d_print_progress_visualizer */
(() => {
  const modal = document.getElementById('printProgressModal');
  const fileEl = document.getElementById('progress3dFile');
  const badgeEl = document.getElementById('progress3dBadge');
  const canvasEl = document.getElementById('progress3dCanvas');
  const statusEl = document.getElementById('progress3dStatus');
  const animBtn = document.getElementById('progress3dAnimBtn');
  const scrubEl = document.getElementById('progress3dScrub');
  const animLbl = document.getElementById('progress3dAnimLabel');
  const closeBtn = document.getElementById('progress3dCloseBtn');
  if (!modal || !canvasEl) return;

  const VIEWER_IS_Z_UP = false;
  const gcodeCache = new Map();
  let viewer = null;
  let layerMeshes = [];
  let activeFile = '';
  let actualPct = 0;
  let animRunning = true;
  let animRaf = null;
  let animStartMs = 0;
  let manualPct = null;

  const matPrinted = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: false, opacity: 1.0 });
  const matHead = new THREE.LineBasicMaterial({ color: 0x7ef2a6, transparent: false, opacity: 1.0 });
  const matGhost = new THREE.LineBasicMaterial({ color: 0x8e8e93, transparent: true, opacity: 0.16, depthWrite: false });

  const tr = (k, fb) => (window.t ? window.t(k) : fb);

  function parseGcodeToLayers(text) {
    const len = text.length;
    const estLines = Math.max(1, Math.round(len / 30));
    const step = estLines > 400000 ? Math.ceil(estLines / 300000) : 1;
    const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
    const nonAsciiRe = /[^\x00-\x7f]/;

    let absXYZ = true;
    let absE = true;
    let x = 0, y = 0, z = 0, e = 0;
    let seenLayerMarker = false;
    let pendingBreak = false;
    let isByObject = false;
    const layers = [];
    let curLayer = null;

    let pos = 0;
    let byteOffset = 0;
    let lineIdx = 0;

    while (pos < len) {
      let nl = text.indexOf('\n', pos);
      const nextPos = nl === -1 ? len : nl + 1;
      const lineWithNl = text.slice(pos, nextPos);
      const lineByteStart = byteOffset;
      const lineByteLen = (encoder && nonAsciiRe.test(lineWithNl))
        ? encoder.encode(lineWithNl).length
        : (nextPos - pos);
      byteOffset += lineByteLen;
      pos = nextPos;
      lineIdx += 1;

      const raw = (nl === -1 ? lineWithNl : lineWithNl.slice(0, -1)).replace(/\r$/, '');
      if (!raw) continue;

      if (raw[0] === ';') {
        if (raw.startsWith(';LAYER_CHANGE') || raw.startsWith(';LAYER:')) {
          seenLayerMarker = true;
          pendingBreak = true;
        }
        continue;
      }

      const semi = raw.indexOf(';');
      const cmd = (semi >= 0 ? raw.slice(0, semi) : raw).trim();
      if (!cmd) continue;

      if (cmd.startsWith('G90')) { absXYZ = true; continue; }
      if (cmd.startsWith('G91')) { absXYZ = false; continue; }
      if (cmd.startsWith('M82')) { absE = true; continue; }
      if (cmd.startsWith('M83')) { absE = false; continue; }
      if (cmd.startsWith('G92')) {
        const me = /E([-+]?\d*\.?\d+)/i.exec(cmd);
        if (me) e = parseFloat(me[1]);
        continue;
      }
      if (!(cmd.startsWith('G0 ') || cmd.startsWith('G1 ') || cmd.startsWith('G0\t') || cmd.startsWith('G1\t'))) continue;

      let nx = x, ny = y, nz = z, ne = e;
      let hasMove = false;
      let hasE = false;
      const parts = cmd.split(/\s+/);
      for (let p = 1; p < parts.length; p += 1) {
        const tok = parts[p];
        const code = tok[0]?.toUpperCase();
        const val = parseFloat(tok.slice(1));
        if (!Number.isFinite(val)) continue;
        if (code === 'X') { nx = absXYZ ? val : x + val; hasMove = true; }
        else if (code === 'Y') { ny = absXYZ ? val : y + val; hasMove = true; }
        else if (code === 'Z') { nz = absXYZ ? val : z + val; hasMove = true; }
        else if (code === 'E') { ne = absE ? val : e + val; hasE = true; }
      }

      const extruding = hasE && (ne > e + 1e-6) && hasMove;
      if (extruding) {
        const zKey = Math.round(nz * 20) / 20;
        const zDropped = curLayer !== null && curLayer.z !== null && (zKey < curLayer.z - 0.15);
        const zChanged = curLayer !== null && curLayer.z !== null && (Math.abs(zKey - curLayer.z) > 0.05);
        if (zDropped) isByObject = true;

        const shouldStartNew =
          !curLayer ||
          (pendingBreak && curLayer.coords.length > 0) ||
          (zDropped && curLayer.coords.length > 0) ||
          (!seenLayerMarker && zChanged && curLayer.coords.length > 0);

        if (shouldStartNew) {
          curLayer = { z: zKey, maxZ: nz, coords: [], byteStart: lineByteStart, byteEnd: byteOffset };
          layers.push(curLayer);
          pendingBreak = false;
        } else {
          if (curLayer.z === null) curLayer.z = zKey;
          if (nz > curLayer.maxZ) curLayer.maxZ = nz;
          curLayer.byteEnd = byteOffset;
        }

        if (curLayer.coords.length === 0 || step === 1 || (lineIdx % step === 0)) {
          curLayer.coords.push(x, y, z, nx, ny, nz);
        }
      }
      x = nx; y = ny; z = nz; e = ne;
    }

    const group = new THREE.Group();
    const meshes = [];
    const layerZs = [];
    const layerBytes = [];
    for (const l of layers) {
      if (!l.coords || l.coords.length < 6) continue;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(l.coords, 3));
      const segs = new THREE.LineSegments(geom, matGhost);
      group.add(segs);
      meshes.push(segs);
      geom.computeBoundingBox?.();
      layerZs.push(geom.boundingBox ? geom.boundingBox.max.z : l.maxZ);
      layerBytes.push({ start: l.byteStart, end: l.byteEnd });
    }
    if (!VIEWER_IS_Z_UP) {
      group.rotation.x = -Math.PI / 2;
    }
    return { group, meshes, layerZs, layerBytes, totalBytes: byteOffset, isByObject };
  }

  let layerZs = [];
  let layerBytes = [];
  let totalGcodeBytes = 0;
  let isByObjectPrint = false;
  let actualMeta = null;

  function computeLiveLayerCount() {
    const total = layerMeshes.length;
    if (total <= 0) return 0;
    if (actualMeta) {
      if (typeof actualMeta.filePos === 'number' && actualMeta.filePos >= 0 && layerBytes.length === total && totalGcodeBytes > 0) {
        let pos = actualMeta.filePos;
        if (typeof actualMeta.fileSize === 'number' && actualMeta.fileSize > 0) {
          const ratio = totalGcodeBytes / actualMeta.fileSize;
          if (Math.abs(ratio - 1) > 0.005) pos = Math.round(pos * ratio);
        }
        if (pos < layerBytes[0].start) return 0;
        let lo = 0, hi = total - 1, ans = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (layerBytes[mid].start <= pos) {
            ans = mid + 1;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
        return ans;
      }
      if (!isByObjectPrint && typeof actualMeta.layer === 'number' && actualMeta.layer > 0) {
        if (typeof actualMeta.totalLayers === 'number' && actualMeta.totalLayers > 0) {
          return Math.min(total, Math.max(1, Math.round((actualMeta.layer / actualMeta.totalLayers) * total)));
        }
        return Math.min(total, actualMeta.layer);
      }
      if (!isByObjectPrint && typeof actualMeta.z === 'number' && actualMeta.z > 0 && layerZs.length === total) {
        const maxZ = layerZs[total - 1] || 0;
        // Ignoruj Z powyżej modelu (np. parkowanie głowicy / pauza / homing)
        if (maxZ > 0 && actualMeta.z <= maxZ + 2.0) {
          let cnt = 0;
          for (let i = 0; i < total; i += 1) {
            if (layerZs[i] <= actualMeta.z + 0.05) cnt = i + 1;
          }
          return cnt;
        }
      }
    }
    return Math.round((actualPct / 100) * total);
  }

  function computeLiveVisualPct() {
    const total = layerMeshes.length;
    if (total <= 0) return actualPct;
    return (computeLiveLayerCount() / total) * 100;
  }

  function applyVisualPct(pct) {
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const total = layerMeshes.length;
    if (total > 0) {
      const doneCount = Math.round((clamped / 100) * total);
      for (let i = 0; i < total; i += 1) {
        if (i < doneCount - 1) layerMeshes[i].material = matPrinted;
        else if (i === doneCount - 1 && doneCount > 0) layerMeshes[i].material = matHead;
        else layerMeshes[i].material = matGhost;
      }
    }
    if (scrubEl && document.activeElement !== scrubEl) scrubEl.value = String(clamped.toFixed(1));
    if (animLbl) animLbl.textContent = `${Math.round(clamped)}%`;
    if (badgeEl) {
      const curL = computeLiveLayerCount();
      const layerTxt = total > 0 ? ` · ${tr('progress3d_layer', 'Warstwa')} ${curL}/${total}` : '';
      badgeEl.textContent = `${Math.round(actualPct)}%${layerTxt}`;
    }
  }

  function updateAnimBtnText() {
    if (!animBtn) return;
    animBtn.textContent = animRunning
      ? tr('progress3d_anim_pause', '⏸ Pauza animacji')
      : tr('progress3d_anim_play', '▶ Animuj postęp');
  }

  function stopAnim() {
    if (animRaf) {
      cancelAnimationFrame(animRaf);
      animRaf = null;
    }
  }

  function tickAnim(ts) {
    if (!modal.classList.contains('open')) {
      stopAnim();
      return;
    }
    if (!animRunning) {
      applyVisualPct(manualPct !== null ? manualPct : computeLiveVisualPct());
      animRaf = null;
      return;
    }
    if (!animStartMs) animStartMs = ts;
    const target = Math.max(0.1, Math.min(100, computeLiveVisualPct()));
    const sweepMs = 3200;
    const holdMs = 1100;
    const cycle = (ts - animStartMs) % (sweepMs + holdMs);
    const pct = cycle <= sweepMs ? (cycle / sweepMs) * target : target;
    applyVisualPct(pct);
    animRaf = requestAnimationFrame(tickAnim);
  }

  function startAnim() {
    stopAnim();
    animStartMs = 0;
    if (animRunning && layerMeshes.length > 0) {
      animRaf = requestAnimationFrame(tickAnim);
    } else {
      applyVisualPct(manualPct !== null ? manualPct : computeLiveVisualPct());
    }
  }

  function closeModal() {
    stopAnim();
    modal.classList.remove('open');
  }

  animBtn?.addEventListener('click', () => {
    animRunning = !animRunning;
    if (animRunning) manualPct = null;
    updateAnimBtnText();
    startAnim();
  });

  scrubEl?.addEventListener('input', () => {
    animRunning = false;
    manualPct = parseFloat(scrubEl.value) || 0;
    updateAnimBtnText();
    stopAnim();
    applyVisualPct(manualPct);
  });

  closeBtn?.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('open')) closeModal();
  });

  window.orclipperUpdatePrintProgress3D = (pct, filename, meta = null) => {
    if (filename && activeFile && filename !== activeFile) return;
    actualPct = Math.max(0, Math.min(100, Number(pct) || 0));
    if (meta) actualMeta = meta;
    if (modal.classList.contains('open') && !animRunning && manualPct === null) {
      applyVisualPct(computeLiveVisualPct());
    }
  };

  window.orclipperOpenPrintProgress3D = async (filename, pct, meta = null) => {
    if (!filename) return;
    activeFile = filename;
    actualPct = Math.max(0, Math.min(100, Number(pct) || 0));
    actualMeta = meta || null;
    manualPct = null;
    animRunning = true;
    updateAnimBtnText();

    if (fileEl) fileEl.textContent = filename;
    if (badgeEl) badgeEl.textContent = `${Math.round(actualPct)}%`;
    if (statusEl) {
      statusEl.textContent = tr('progress3d_loading', 'Ładowanie G-code…');
      statusEl.style.display = 'flex';
    }
    modal.classList.add('open');

    if (!viewer) viewer = createViewer(canvasEl);
    requestAnimationFrame(() => viewer.resize());

    try {
      let parsed = gcodeCache.get(filename);
      if (!parsed) {
        const res = await fetch(`/api/printer/gcodes/raw?filename=${encodeURIComponent(filename)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const gcodeText = await res.text();
        parsed = parseGcodeToLayers(gcodeText);
        if (gcodeCache.size > 3) {
          const firstKey = gcodeCache.keys().next().value;
          gcodeCache.delete(firstKey);
        }
        gcodeCache.set(filename, parsed);
      }
      if (!modal.classList.contains('open') || activeFile !== filename) return;
      layerMeshes = parsed.meshes;
      layerZs = parsed.layerZs || [];
      layerBytes = parsed.layerBytes || [];
      totalGcodeBytes = parsed.totalBytes || 0;
      isByObjectPrint = Boolean(parsed.isByObject);
      viewer.clear();
      viewer.fitObject(parsed.group);
      if (statusEl) statusEl.style.display = 'none';
      applyVisualPct(computeLiveVisualPct());
      startAnim();
    } catch (err) {
      if (statusEl) {
        statusEl.textContent = tr('progress3d_no_gcode', 'Nie udało się wczytać G-code dla tego wydruku.');
        statusEl.style.display = 'flex';
      }
    }
  };
})();

/* mobile_responsive_readability */
(() => {
  const EXPANDABLE_SELECTOR = '#pJobName, .queue-item-info strong';
  let rafId = null;

  function classifyMetaTiles() {
    const grid = document.getElementById('step2MetaGrid');
    if (!grid) return;
    for (const cell of grid.querySelectorAll('.meta-cell')) {
      const hasSub = Boolean(cell.querySelector('.meta-sub'));
      const valEl = cell.querySelector('strong, .meta-v') || cell.children[1] || cell;
      const valTxt = (valEl?.textContent || '').trim();
      const shouldBeWide = hasSub || valTxt.length > 20 || valTxt.includes('·') || valTxt.includes('→');
      cell.classList.toggle('meta-wide', shouldBeWide);
    }
  }

  function classifySummaryRows() {
    const sum = document.getElementById('step3Summary');
    if (!sum) return;
    for (const row of sum.querySelectorAll('.summary-row')) {
      const valEl = row.querySelector('.summary-v');
      const valTxt = (valEl?.textContent || '').trim();
      row.classList.toggle('summary-stack', valTxt.length > 26);
    }
  }

  function syncTruncatedBadges() {
    for (const el of document.querySelectorAll(EXPANDABLE_SELECTOR)) {
      if (el.dataset.expandable !== '1') el.dataset.expandable = '1';
      if (el.classList.contains('is-expanded')) {
        el.dataset.truncated = '0';
        continue;
      }
      const isOverflowing =
        el.scrollWidth > el.clientWidth + 2 ||
        el.scrollHeight > el.clientHeight + 2;
      const nextVal = isOverflowing ? '1' : '0';
      if (el.dataset.truncated !== nextVal) {
        el.dataset.truncated = nextVal;
      }
    }
  }

  function runLayoutPass() {
    rafId = null;
    classifyMetaTiles();
    classifySummaryRows();
    syncTruncatedBadges();
  }

  function scheduleLayoutPass() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(runLayoutPass);
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest('button, input, select, textarea, a, label')) return;
    const target = e.target.closest('[data-expandable="1"]');
    if (!target) return;
    if (!target.classList.contains('is-expanded') && target.dataset.truncated !== '1') return;
    target.classList.toggle('is-expanded');
    scheduleLayoutPass();
  });

  window.addEventListener('resize', scheduleLayoutPass, { passive: true });
  document.addEventListener('orclipper:i18n-changed', scheduleLayoutPass);

  const observer = new MutationObserver(scheduleLayoutPass);
  observer.observe(document.body, { childList: true, subtree: true });
  scheduleLayoutPass();
})();


// --- Podpory: widoczność "Tylko od stołu" ---
(function initSupportSubOption() {
  const supChk = document.querySelector('input[name="enable_support"]');
  const wrap = document.getElementById('supportBuildPlateWrap');
  if (!supChk || !wrap) return;
  const sync = () => { wrap.style.display = supChk.checked ? 'flex' : 'none'; };
  window._syncSupportSubOpt = sync;
  supChk.addEventListener('change', sync);
  sync();
})();

// --- Zoom i przesuwanie podglądu z kamery (scroll, touchpad pinch, mobile pinch) ---
(function initCameraZoom() {
  document.querySelectorAll('.cam-frame').forEach((frame) => {
    const img = frame.querySelector('img');
    if (!img || frame.dataset.zoomBound) return;
    frame.dataset.zoomBound = '1';

    let scale = 1, tx = 0, ty = 0;
    let dragging = false, dragX = 0, dragY = 0;
    let pinchDist = 0, pinchMidX = 0, pinchMidY = 0;
    let lastTap = 0;

    const clamp = () => {
      const r = frame.getBoundingClientRect();
      if (scale <= 1.001) {
        scale = 1; tx = 0; ty = 0;
      } else {
        const minX = r.width * (1 - scale);
        const minY = r.height * (1 - scale);
        tx = Math.min(0, Math.max(minX, tx));
        ty = Math.min(0, Math.max(minY, ty));
      }
      img.style.transform = scale === 1 ? '' : `translate(${tx}px, ${ty}px) scale(${scale})`;
      frame.classList.toggle('is-zoomed', scale > 1);
    };

    const zoomAt = (factor, clientX, clientY) => {
      const r = frame.getBoundingClientRect();
      const cx = clientX - r.left;
      const cy = clientY - r.top;
      const ix = (cx - tx) / scale;
      const iy = (cy - ty) / scale;
      scale = Math.min(5, Math.max(1, scale * factor));
      tx = cx - ix * scale;
      ty = cy - iy * scale;
      clamp();
    };

    const reset = () => { scale = 1; tx = 0; ty = 0; clamp(); };

    frame.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.ctrlKey ? Math.exp(-e.deltaY * 0.012) : (e.deltaY < 0 ? 1.15 : 1 / 1.15);
      zoomAt(factor, e.clientX, e.clientY);
    }, { passive: false });

    frame.addEventListener('dblclick', reset);

    frame.addEventListener('mousedown', (e) => {
      if (scale <= 1) return;
      dragging = true; dragX = e.clientX; dragY = e.clientY;
      frame.classList.add('is-dragging');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      tx += e.clientX - dragX; ty += e.clientY - dragY;
      dragX = e.clientX; dragY = e.clientY;
      clamp();
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      frame.classList.remove('is-dragging');
    });

    const dist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    frame.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) {
        pinchDist = dist(e.touches[0], e.touches[1]);
        pinchMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        pinchMidY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      } else if (e.touches.length === 1) {
        const now = Date.now();
        if (now - lastTap < 300) { reset(); lastTap = 0; return; }
        lastTap = now;
        if (scale > 1) {
          dragging = true; dragX = e.touches[0].clientX; dragY = e.touches[0].clientY;
        }
      }
    }, { passive: true });

    frame.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && pinchDist > 0) {
        e.preventDefault();
        const d = dist(e.touches[0], e.touches[1]);
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
        tx += midX - pinchMidX; ty += midY - pinchMidY;
        zoomAt(d / pinchDist, midX, midY);
        pinchDist = d; pinchMidX = midX; pinchMidY = midY;
      } else if (e.touches.length === 1 && dragging && scale > 1) {
        e.preventDefault();
        tx += e.touches[0].clientX - dragX; ty += e.touches[0].clientY - dragY;
        dragX = e.touches[0].clientX; dragY = e.touches[0].clientY;
        clamp();
      }
    }, { passive: false });

    frame.addEventListener('touchend', (e) => {
      if (e.touches.length < 2) pinchDist = 0;
      if (e.touches.length === 0) dragging = false;
    });

    const modal = frame.closest('.modal-bg');
    if (modal) {
      new MutationObserver(() => {
        if (!modal.classList.contains('open')) reset();
      }).observe(modal, { attributes: true, attributeFilter: ['class'] });
    }
  });
})();

/* ios_bottom_sheet_swipe_dismiss */
(() => {
  const SHEET_CLOSE_MAP = {
    filesModal: 'filesCloseBtn',
    projectsModal: 'projectsCloseBtn',
    queueModal: 'queueCloseBtn',
    toolsModal: 'toolsCloseBtn',
    spoolModal: 'spoolCloseBtn',
    inventoryModal: 'invCloseBtn',
    excludeObjModal: 'eoCloseBtn',
  };
  const mqMobile = window.matchMedia('(max-width: 640px)');

  function dismissSheet(bgEl) {
    const closeId = SHEET_CLOSE_MAP[bgEl.id];
    const closeBtn = closeId ? document.getElementById(closeId) : null;
    if (closeBtn) {
      closeBtn.click();
    } else {
      bgEl.classList.remove('open');
    }
  }

  Object.keys(SHEET_CLOSE_MAP).forEach((modalId) => {
    const bgEl = document.getElementById(modalId);
    const sheetEl = bgEl?.querySelector('.modal');
    if (!bgEl || !sheetEl) return;

    let tracking = false;
    let dragging = false;
    let startY = 0;
    let startX = 0;
    let lastDy = 0;
    let startTime = 0;
    let inGrabZone = false;

    const resetVisual = (animate) => {
      if (animate) {
        sheetEl.style.transition = 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)';
        sheetEl.style.transform = 'translateY(0px)';
        setTimeout(() => {
          sheetEl.style.transition = '';
          sheetEl.style.transform = '';
        }, 230);
      } else {
        sheetEl.style.transition = '';
        sheetEl.style.transform = '';
      }
      bgEl.style.backgroundColor = '';
    };

    sheetEl.addEventListener('touchstart', (e) => {
      if (!mqMobile.matches || !bgEl.classList.contains('open')) return;
      if (e.touches.length !== 1) return;
      const t = e.touches[0];
      const rect = sheetEl.getBoundingClientRect();
      const relY = t.clientY - rect.top;
      inGrabZone = relY <= 48;
      if (!inGrabZone && e.target.closest('input, select, textarea, button, .eo-svg-viewport')) return;
      if (!inGrabZone && sheetEl.scrollTop > 2) return;

      tracking = true;
      dragging = false;
      startY = t.clientY;
      startX = t.clientX;
      lastDy = 0;
      startTime = Date.now();
    }, { passive: true });

    sheetEl.addEventListener('touchmove', (e) => {
      if (!tracking || e.touches.length !== 1) return;
      const t = e.touches[0];
      const dy = t.clientY - startY;
      const dx = t.clientX - startX;

      if (!dragging) {
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
          tracking = false;
          return;
        }
        if (dy < 6) {
          if (dy < -8 && !inGrabZone) tracking = false;
          return;
        }
        if (!inGrabZone && sheetEl.scrollTop > 2) {
          tracking = false;
          return;
        }
        dragging = true;
        sheetEl.style.transition = 'none';
      }

      if (e.cancelable) e.preventDefault();
      lastDy = Math.max(0, dy);
      sheetEl.style.transform = `translateY(${lastDy}px)`;
      const fade = Math.max(0.15, 0.72 * (1 - lastDy / Math.max(280, sheetEl.offsetHeight || 400)));
      bgEl.style.backgroundColor = `rgba(0, 0, 0, ${fade.toFixed(2)})`;
    }, { passive: false });

    const finishDrag = () => {
      if (!tracking) return;
      tracking = false;
      if (!dragging) return;
      dragging = false;

      const dt = Math.max(1, Date.now() - startTime);
      const velocity = lastDy / dt;
      const threshold = Math.min(110, (sheetEl.offsetHeight || 400) * 0.24);

      if (lastDy >= threshold || (velocity > 0.45 && lastDy > 28)) {
        sheetEl.style.transition = 'transform 0.18s ease-out';
        sheetEl.style.transform = `translateY(${Math.max(sheetEl.offsetHeight + 40, 420)}px)`;
        bgEl.style.backgroundColor = 'rgba(0, 0, 0, 0)';
        setTimeout(() => {
          dismissSheet(bgEl);
          resetVisual(false);
        }, 185);
      } else {
        resetVisual(true);
      }
    };

    sheetEl.addEventListener('touchend', finishDrag, { passive: true });
    sheetEl.addEventListener('touchcancel', () => {
      if (!tracking && !dragging) return;
      tracking = false;
      dragging = false;
      resetVisual(true);
    }, { passive: true });
  });
})();

/* ai_params_json_importer */
(() => {
  const detailsEl = document.getElementById('aiParamsDetails');
  const badgeEl = document.getElementById('aiParamsBadge');
  const inputEl = document.getElementById('aiParamsInput');
  const resetChk = document.getElementById('aiParamsResetOmitted');
  const copySchemaBtn = document.getElementById('aiParamsCopySchemaBtn');
  const exportBtn = document.getElementById('aiParamsExportBtn');
  const pasteBtn = document.getElementById('aiParamsPasteBtn');
  const clearBtn = document.getElementById('aiParamsClearBtn');
  const applyBtn = document.getElementById('aiParamsApplyBtn');
  const fbEl = document.getElementById('aiParamsFeedback');
  if (!detailsEl || !inputEl) return;

  function showFeedback(kind, text) {
    if (!fbEl) return;
    if (!text) {
      fbEl.style.display = 'none';
      fbEl.textContent = '';
      fbEl.className = 'ai-params-feedback';
      return;
    }
    fbEl.className = `ai-params-feedback is-${kind}`;
    fbEl.textContent = text;
    fbEl.style.display = 'block';
  }

  async function copyText(str) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(str);
        return true;
      } catch {}
    }
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }

  function normNum(val, min, max, decimals = 2) {
    if (val === null || val === undefined || val === '') return null;
    const s = String(val).replace(',', '.').replace(/[^0-9.+-]/g, '');
    if (!s) return null;
    const n = parseFloat(s);
    if (!Number.isFinite(n)) return null;
    const clamped = Math.max(min, Math.min(max, n));
    if (decimals === 0) return String(Math.round(clamped));
    return String(Number(clamped.toFixed(decimals)));
  }

  function normBool(val) {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0;
    const s = String(val ?? '').trim().toLowerCase();
    if (['true', '1', 'yes', 'tak', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'nie', 'off'].includes(s)) return false;
    return null;
  }

  function fireEvents(el) {
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setInputVal(sel, val) {
    const el = document.querySelector(sel);
    if (!el) return false;
    el.value = String(val ?? '');
    fireEvents(el);
    return true;
  }

  function setCheckVal(sel, val) {
    const el = document.querySelector(sel);
    if (!el) return false;
    el.checked = Boolean(val);
    fireEvents(el);
    return true;
  }

  function matchSelectOption(selEl, rawVal) {
    if (!selEl) return null;
    const q = String(rawVal || '').trim().toLowerCase();
    if (!q) return '';
    const opts = Array.from(selEl.options);
    const exact = opts.find((o) => o.value.toLowerCase() === q || o.textContent.trim().toLowerCase() === q);
    if (exact) return exact.value;
    const partial = opts.find((o) => o.value.toLowerCase().includes(q) || o.textContent.trim().toLowerCase().includes(q));
    return partial ? partial.value : null;
  }

  function buildSchemaForAI() {
    const slotOpts = Array.from(document.querySelectorAll('#slotSelect option'))
      .map((o) => `  - ${o.value}: ${o.textContent.trim()}`)
      .join('\n');
    const procOpts = Array.from(document.querySelectorAll('#processSelect option'))
      .map((o) => o.value)
      .filter(Boolean)
      .slice(0, 12)
      .join(', ');
    const filOpts = Array.from(document.querySelectorAll('#filamentSelect option'))
      .map((o) => o.value)
      .filter(Boolean)
      .slice(0, 15)
      .join(', ');

    return [
      'Podaj parametry druku dla Orclippera jako czysty blok JSON (bez komentarzy w JSON).',
      'Uwzględnij TYLKO klucze, które chcesz ustawić lub zmienić względem domyślnego profilu.',
      '',
      'Dostępne klucze i dozwolone wartości:',
      '```json',
      JSON.stringify({
        name: 'nazwa_modelu_opcjonalnie',
        material: 'PLA | PETG | ASA | ABS | TPU | PA',
        slot: '0..3 (opcjonalnie zamiast material)',
        filament: 'nazwa profilu filamentu lub fragment (opcjonalnie)',
        process: 'nazwa profilu procesu lub fragment (opcjonalnie)',
        print_sequence: 'by_layer | by_object',
        auto_orient: true,
        auto_arrange: true,
        rot_x: '0 | 90 | 180 | 270',
        rot_y: '0 | 90 | 180 | 270',
        rot_z: '0 | 90 | 180 | 270',
        layer_height: '0.04..0.60 (mm)',
        variable_layer_height: false,
        wall_loops: '1..20',
        wall_generator: 'classic | arachne',
        top_shell_layers: '0..50',
        bottom_shell_layers: '0..50',
        infill_density: '0..100 (%)',
        infill_pattern: 'gyroid | grid | cubic | adaptivecubic | crosshatch | rectilinear | alignedrectilinear | triangles | 3dhoneycomb | lightning',
        line_width: '0.20..1.20 (mm)',
        outer_wall_speed: '10..500 (mm/s)',
        seam_position: 'aligned | back | nearest | random',
        enable_support: false,
        support_type: 'tree | normal_snug',
        support_on_build_plate_only: true,
        support_top_z_distance: '0..1 (mm)',
        support_interface_spacing: '0..2 (mm)',
        support_threshold_angle: '1..89 (deg)',
        brim_mode: 'off | auto | on',
        brim_width: '1..30 (mm, gdy brim_mode=on)',
        brim_object_gap: '0..2 (mm, gdy brim_mode=on)',
        nozzle_temp: '150..350 (°C)',
        bed_temp: '0..120 (°C)',
        first_layer_speed: '5..150 (mm/s)',
        no_cooling_first_layers: '0..10',
        fan_speed: '0..100 (%)',
        overhang_fan_speed: '0..100 (%)',
        elefant_foot_compensation: '0..1 (mm)',
        z_hop: '0..5 (mm)',
        z_hop_type: 'Spiral Lift | Slope Lift | Normal Lift | Auto Lift',
        travel_speed: '20..1000 (mm/s)',
        travel_acceleration: '100..50000 (mm/s2)',
        disable_reduce_infill_retraction: false,
      }, null, 2),
      '```',
      '',
      slotOpts ? `Załadowane sloty:\n${slotOpts}` : '',
      procOpts ? `Profile procesu: ${procOpts}` : '',
      filOpts ? `Profile filamentu: ${filOpts}` : '',
    ].filter((ln, idx, arr) => !(ln === '' && arr[idx - 1] === '')).join('\n');
  }

  function exportCurrentFormToJson() {
    const out = {};
    const valOf = (sel) => document.querySelector(sel)?.value?.trim() || '';
    const chkOf = (sel) => Boolean(document.querySelector(sel)?.checked);

    const scadN = valOf('#scadName');
    if (scadN) out.name = scadN;
    const slotEl = document.querySelector('#slotSelect');
    if (slotEl && slotEl.value !== '') out.slot = Number(slotEl.value);
    const filV = valOf('#filamentSelect');
    if (filV) out.filament = filV;
    const procV = valOf('#processSelect');
    if (procV) out.process = procV;
    const seqV = valOf('#printSequenceInput');
    if (seqV && seqV !== 'by_layer') out.print_sequence = seqV;

    out.auto_orient = chkOf('input[name="auto_orient"]');
    out.auto_arrange = chkOf('input[name="auto_arrange"]');

    if (typeof rotAngles === 'object' && rotAngles) {
      if (rotAngles.x) out.rot_x = rotAngles.x;
      if (rotAngles.y) out.rot_y = rotAngles.y;
      if (rotAngles.z) out.rot_z = rotAngles.z;
    }

    const brimOn = chkOf('#brimEnable');
    out.brim_mode = brimOn ? (valOf('#brimMode') || 'auto') : 'off';
    if (out.brim_mode === 'on') {
      const bw = valOf('#brimWidth');
      if (bw) out.brim_width = Number(bw);
      const bg = valOf('#brimGap');
      if (bg) out.brim_object_gap = Number(bg);
    }

    const supOn = chkOf('input[name="enable_support"]');
    out.enable_support = supOn;
    if (supOn) {
      out.support_type = valOf('#supportType') || 'tree';
      out.support_on_build_plate_only = chkOf('#supportBuildPlateOnly');
      const stz = valOf('#supportTopZ');
      if (stz) out.support_top_z_distance = Number(stz);
      const sis = valOf('#supportInterfaceSpacing');
      if (sis) out.support_interface_spacing = Number(sis);
      const sta = valOf('#supportAngle');
      if (sta) out.support_threshold_angle = Number(sta);
    }

    if (chkOf('#varLayerEnable')) out.variable_layer_height = true;

    const numFields = [
      ['layer_height', '#layerHeightInput'],
      ['wall_loops', '#wallLoopsInput'],
      ['top_shell_layers', '#topShellsInput'],
      ['bottom_shell_layers', '#bottomShellsInput'],
      ['infill_density', '#infillDensityInput'],
      ['line_width', '#lineWidthInput'],
      ['outer_wall_speed', '#outerWallSpeedInput'],
      ['nozzle_temp', '#nozzleTempInput'],
      ['bed_temp', '#bedTempInput'],
      ['first_layer_speed', '#firstLayerSpeedInput'],
      ['no_cooling_first_layers', '#noCoolingLayersInput'],
      ['fan_speed', '#fanSpeedInput'],
      ['overhang_fan_speed', '#overhangFanSpeedInput'],
      ['elefant_foot_compensation', '#elephantFootInput'],
      ['z_hop', '#zHopInput'],
      ['travel_speed', '#travelSpeedInput'],
      ['travel_acceleration', '#travelAccelInput'],
    ];
    for (const [k, sel] of numFields) {
      const v = valOf(sel);
      if (v !== '') out[k] = Number(v);
    }

    const strFields = [
      ['infill_pattern', '#infillPatternSelect'],
      ['wall_generator', '#wallGeneratorSelect'],
      ['seam_position', '#seamPositionSelect'],
      ['z_hop_type', '#zHopTypeSelect'],
    ];
    for (const [k, sel] of strFields) {
      const v = valOf(sel);
      if (v !== '') out[k] = v;
    }

    if (chkOf('#disableReduceInfillRetractInput')) out.disable_reduce_infill_retraction = true;
    return JSON.stringify(out, null, 2);
  }

  function extractJsonObject(rawText) {
    let s = String(rawText || '').trim();
    if (!s) throw new Error('Wklej najpierw JSON z parametrami.');

    const fence = s.match(/```(?:json|jsonc)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();

    const orcl = s.match(/\/\*\s*@orclipper\s*([\s\S]*?)\*\//i);
    if (orcl) s = orcl[1].trim();

    const firstBrace = s.indexOf('{');
    const lastBrace = s.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      s = s.slice(firstBrace, lastBrace + 1);
    }

    s = s.replace(/,\s*([}\]])/g, '$1');
    const parsed = JSON.parse(s);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Oczekiwano obiektu JSON { ... }.');
    }
    return parsed;
  }

  function resetOptionalOverrides() {
    const clearSelectors = [
      '#layerHeightInput', '#wallLoopsInput', '#topShellsInput', '#bottomShellsInput',
      '#infillDensityInput', '#infillPatternSelect', '#wallGeneratorSelect',
      '#lineWidthInput', '#outerWallSpeedInput', '#seamPositionSelect',
      '#nozzleTempInput', '#bedTempInput', '#firstLayerSpeedInput', '#noCoolingLayersInput',
      '#fanSpeedInput', '#overhangFanSpeedInput', '#elephantFootInput',
      '#zHopInput', '#zHopTypeSelect', '#travelSpeedInput', '#travelAccelInput',
      '#supportTopZ', '#supportInterfaceSpacing', '#supportAngle', '#brimGap',
    ];
    for (const sel of clearSelectors) setInputVal(sel, '');
    setCheckVal('#disableReduceInfillRetractInput', false);
    setCheckVal('#varLayerEnable', false);
  }

  const INFILL_PATTERNS = new Set([
    'gyroid', 'grid', 'cubic', 'adaptivecubic', 'crosshatch',
    'rectilinear', 'alignedrectilinear', 'triangles', '3dhoneycomb', 'lightning',
  ]);
  const ZHOP_MAP = {
    spiral: 'Spiral Lift',
    'spiral lift': 'Spiral Lift',
    slope: 'Slope Lift',
    'slope lift': 'Slope Lift',
    normal: 'Normal Lift',
    'normal lift': 'Normal Lift',
    auto: 'Auto Lift',
    'auto lift': 'Auto Lift',
  };

  function applyJsonParams(obj) {
    if (resetChk?.checked) {
      resetOptionalOverrides();
    }

    const applied = [];
    const warnings = [];
    const handled = new Set();

    const data = { ...obj };
    if (data.elephant_foot_compensation !== undefined && data.elefant_foot_compensation === undefined) {
      data.elefant_foot_compensation = data.elephant_foot_compensation;
      delete data.elephant_foot_compensation;
    }
    if (data.scad_name !== undefined && data.name === undefined) {
      data.name = data.scad_name;
      delete data.scad_name;
    }
    if (data.supports !== undefined && data.enable_support === undefined) {
      data.enable_support = data.supports;
      delete data.supports;
    }
    if (data.brim !== undefined && data.brim_mode === undefined) {
      if (typeof data.brim === 'boolean') data.brim_mode = data.brim ? 'on' : 'off';
      else data.brim_mode = data.brim;
      delete data.brim;
    }

    if (data.name !== undefined && String(data.name).trim()) {
      handled.add('name');
      if (setInputVal('#scadName', String(data.name).trim())) applied.push('name');
    }

    const slotSel = document.querySelector('#slotSelect');
    const filSel = document.querySelector('#filamentSelect');
    const procSel = document.querySelector('#processSelect');

    if (data.slot !== undefined && data.slot !== null && String(data.slot).trim() !== '') {
      handled.add('slot');
      const sNum = parseInt(String(data.slot).replace(/[^0-9]/g, ''), 10);
      if (Number.isInteger(sNum) && sNum >= 0 && sNum <= 3 && slotSel) {
        const matched = matchSelectOption(slotSel, String(sNum));
        if (matched !== null) {
          slotSel.value = matched;
          fireEvents(slotSel);
          applied.push(`slot=${sNum}`);
        }
      } else {
        warnings.push(`slot="${data.slot}" poza zakresem 0..3`);
      }
    }

    if (data.material !== undefined && String(data.material).trim()) {
      handled.add('material');
      const matQ = String(data.material).trim().toUpperCase().replace(/[^A-Z0-9+]/g, '');
      let matchedAny = false;
      if (data.slot === undefined && slotSel) {
        const opts = Array.from(slotSel.options);
        const sOpt = opts.find((o) => {
          const dm = (o.dataset?.material || '').toUpperCase().replace(/[^A-Z0-9+]/g, '');
          const tx = o.textContent.toUpperCase();
          return (dm && (dm === matQ || dm.startsWith(matQ))) || tx.includes(matQ);
        });
        if (sOpt) {
          slotSel.value = sOpt.value;
          fireEvents(slotSel);
          applied.push(`slot(T${sOpt.value}:${matQ})`);
          matchedAny = true;
        }
      }
      if (data.filament === undefined && filSel) {
        const fOpt = Array.from(filSel.options).find((o) => o.value && (o.value.toUpperCase().includes(matQ) || o.textContent.toUpperCase().includes(matQ)));
        if (fOpt) {
          filSel.value = fOpt.value;
          fireEvents(filSel);
          if (!matchedAny) applied.push(`material=${matQ}`);
          matchedAny = true;
        }
      }
      if (!matchedAny) warnings.push(`nie znaleziono slotu/profilu dla material="${data.material}"`);
    }

    if (data.filament !== undefined && String(data.filament).trim()) {
      handled.add('filament');
      const mv = matchSelectOption(filSel, data.filament);
      if (mv) {
        filSel.value = mv;
        fireEvents(filSel);
        applied.push('filament');
      } else {
        warnings.push(`nieznany filament="${data.filament}"`);
      }
    }

    if (data.process !== undefined && String(data.process).trim()) {
      handled.add('process');
      const mv = matchSelectOption(procSel, data.process);
      if (mv) {
        procSel.value = mv;
        fireEvents(procSel);
        applied.push('process');
      } else {
        warnings.push(`nieznany process="${data.process}"`);
      }
    }

    if (data.print_sequence !== undefined) {
      handled.add('print_sequence');
      const sq = String(data.print_sequence).trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (sq === 'by_object' || sq === 'by_layer') {
        if (typeof setPrintSequence === 'function') setPrintSequence(sq);
        else setInputVal('#printSequenceInput', sq);
        applied.push(`print_sequence=${sq}`);
      } else {
        warnings.push(`nieznane print_sequence="${data.print_sequence}"`);
      }
    }

    const boolSpecs = [
      ['auto_orient', 'input[name="auto_orient"]'],
      ['auto_arrange', 'input[name="auto_arrange"]'],
      ['variable_layer_height', '#varLayerEnable'],
      ['disable_reduce_infill_retraction', '#disableReduceInfillRetractInput'],
    ];
    for (const [key, sel] of boolSpecs) {
      if (data[key] !== undefined) {
        handled.add(key);
        const bv = normBool(data[key]);
        if (bv !== null) {
          setCheckVal(sel, bv);
          applied.push(key);
        } else {
          warnings.push(`niepoprawna wartość ${key}`);
        }
      }
    }

    if (data.brim_mode !== undefined) {
      handled.add('brim_mode');
      const bm = String(data.brim_mode).trim().toLowerCase();
      if (bm === 'off' || bm === 'no_brim' || bm === 'none' || bm === 'false') {
        setCheckVal('#brimEnable', false);
        applied.push('brim=off');
      } else if (bm === 'auto' || bm === 'auto_brim') {
        setCheckVal('#brimEnable', true);
        setInputVal('#brimMode', 'auto');
        applied.push('brim=auto');
      } else if (bm === 'on' || bm === 'manual' || bm === 'outer' || bm === 'outer_only' || bm === 'true') {
        setCheckVal('#brimEnable', true);
        setInputVal('#brimMode', 'on');
        applied.push('brim=on');
      } else {
        warnings.push(`nieznane brim_mode="${data.brim_mode}"`);
      }
    }
    if (data.brim_width !== undefined) {
      handled.add('brim_width');
      const bw = normNum(data.brim_width, 1, 30, 1);
      if (bw !== null) {
        if (data.brim_mode === undefined) {
          setCheckVal('#brimEnable', true);
          setInputVal('#brimMode', 'on');
        }
        setInputVal('#brimWidth', bw);
        applied.push(`brim_width=${bw}`);
      }
    }
    if (data.brim_object_gap !== undefined) {
      handled.add('brim_object_gap');
      const bg = normNum(data.brim_object_gap, 0, 2, 2);
      if (bg !== null) {
        setInputVal('#brimGap', bg);
        applied.push(`brim_gap=${bg}`);
      }
    }
    if (typeof window._syncBrimSubOpt === 'function') window._syncBrimSubOpt();

    if (data.enable_support !== undefined) {
      handled.add('enable_support');
      const sv = normBool(data.enable_support);
      if (sv !== null) {
        setCheckVal('input[name="enable_support"]', sv);
        applied.push(`support=${sv ? 'on' : 'off'}`);
      }
    }
    if (data.support_type !== undefined) {
      handled.add('support_type');
      const st = String(data.support_type).trim().toLowerCase();
      if (st.includes('normal') || st.includes('snug')) {
        setInputVal('#supportType', 'normal_snug');
        applied.push('support_type=normal_snug');
      } else if (st.includes('tree')) {
        setInputVal('#supportType', 'tree');
        applied.push('support_type=tree');
      } else {
        warnings.push(`nieznany support_type="${data.support_type}"`);
      }
    }
    if (data.support_on_build_plate_only !== undefined) {
      handled.add('support_on_build_plate_only');
      const sb = normBool(data.support_on_build_plate_only);
      if (sb !== null) {
        setCheckVal('#supportBuildPlateOnly', sb);
        applied.push('support_build_plate');
      }
    }
    const supNums = [
      ['support_top_z_distance', '#supportTopZ', 0, 1, 2],
      ['support_interface_spacing', '#supportInterfaceSpacing', 0, 2, 2],
      ['support_threshold_angle', '#supportAngle', 1, 89, 0],
    ];
    for (const [k, sel, mn, mx, dec] of supNums) {
      if (data[k] !== undefined) {
        handled.add(k);
        const v = normNum(data[k], mn, mx, dec);
        if (v !== null) {
          setInputVal(sel, v);
          applied.push(k);
        }
      }
    }
    if (typeof window._syncSupportSubOpt === 'function') window._syncSupportSubOpt();

    const numSpecs = [
      ['layer_height', '#layerHeightInput', 0.04, 0.60, 2],
      ['wall_loops', '#wallLoopsInput', 1, 20, 0],
      ['top_shell_layers', '#topShellsInput', 0, 50, 0],
      ['bottom_shell_layers', '#bottomShellsInput', 0, 50, 0],
      ['infill_density', '#infillDensityInput', 0, 100, 0],
      ['line_width', '#lineWidthInput', 0.20, 1.20, 2],
      ['outer_wall_speed', '#outerWallSpeedInput', 10, 500, 0],
      ['nozzle_temp', '#nozzleTempInput', 150, 350, 0],
      ['bed_temp', '#bedTempInput', 0, 120, 0],
      ['first_layer_speed', '#firstLayerSpeedInput', 5, 150, 0],
      ['no_cooling_first_layers', '#noCoolingLayersInput', 0, 10, 0],
      ['fan_speed', '#fanSpeedInput', 0, 100, 0],
      ['overhang_fan_speed', '#overhangFanSpeedInput', 0, 100, 0],
      ['elefant_foot_compensation', '#elephantFootInput', 0, 1, 2],
      ['z_hop', '#zHopInput', 0, 5, 2],
      ['travel_speed', '#travelSpeedInput', 20, 1000, 0],
      ['travel_acceleration', '#travelAccelInput', 100, 50000, 0],
    ];
    for (const [k, sel, mn, mx, dec] of numSpecs) {
      if (data[k] !== undefined) {
        handled.add(k);
        if (data[k] === null || data[k] === '') {
          setInputVal(sel, '');
          applied.push(`${k}=profil`);
        } else {
          const v = normNum(data[k], mn, mx, dec);
          if (v !== null) {
            setInputVal(sel, v);
            applied.push(`${k}=${v}`);
          } else {
            warnings.push(`niepoprawne ${k}="${data[k]}"`);
          }
        }
      }
    }

    if (data.infill_pattern !== undefined) {
      handled.add('infill_pattern');
      const pat = String(data.infill_pattern || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
      if (!pat) {
        setInputVal('#infillPatternSelect', '');
        applied.push('infill_pattern=profil');
      } else if (INFILL_PATTERNS.has(pat)) {
        setInputVal('#infillPatternSelect', pat);
        applied.push(`infill_pattern=${pat}`);
      } else {
        warnings.push(`nieznany infill_pattern="${data.infill_pattern}"`);
      }
    }
    if (data.wall_generator !== undefined) {
      handled.add('wall_generator');
      const wg = String(data.wall_generator || '').trim().toLowerCase();
      if (!wg || wg === 'classic' || wg === 'arachne') {
        setInputVal('#wallGeneratorSelect', wg);
        applied.push(`wall_generator=${wg || 'profil'}`);
      } else {
        warnings.push(`nieznany wall_generator="${data.wall_generator}"`);
      }
    }
    if (data.seam_position !== undefined) {
      handled.add('seam_position');
      const sp = String(data.seam_position || '').trim().toLowerCase();
      if (!sp || ['aligned', 'back', 'nearest', 'random'].includes(sp)) {
        setInputVal('#seamPositionSelect', sp);
        applied.push(`seam_position=${sp || 'profil'}`);
      } else {
        warnings.push(`nieznane seam_position="${data.seam_position}"`);
      }
    }
    if (data.z_hop_type !== undefined) {
      handled.add('z_hop_type');
      const rawZ = String(data.z_hop_type || '').trim().toLowerCase();
      if (!rawZ) {
        setInputVal('#zHopTypeSelect', '');
        applied.push('z_hop_type=profil');
      } else if (ZHOP_MAP[rawZ]) {
        setInputVal('#zHopTypeSelect', ZHOP_MAP[rawZ]);
        applied.push(`z_hop_type=${ZHOP_MAP[rawZ]}`);
      } else {
        warnings.push(`nieznany z_hop_type="${data.z_hop_type}"`);
      }
    }

    if (data.rot_x !== undefined || data.rot_y !== undefined || data.rot_z !== undefined) {
      const rx = ((Math.round((Number(data.rot_x) || 0) / 90) * 90) % 360 + 360) % 360;
      const ry = ((Math.round((Number(data.rot_y) || 0) / 90) * 90) % 360 + 360) % 360;
      const rz = ((Math.round((Number(data.rot_z) || 0) / 90) * 90) % 360 + 360) % 360;
      if (data.rot_x !== undefined) handled.add('rot_x');
      if (data.rot_y !== undefined) handled.add('rot_y');
      if (data.rot_z !== undefined) handled.add('rot_z');
      if (typeof resetRotationState === 'function' && typeof rotateModelAxis === 'function') {
        resetRotationState(false);
        for (let i = 0; i < rx / 90; i += 1) rotateModelAxis('x');
        for (let i = 0; i < ry / 90; i += 1) rotateModelAxis('y');
        for (let i = 0; i < rz / 90; i += 1) rotateModelAxis('z');
        if (typeof applyPreviewScale === 'function') applyPreviewScale();
        applied.push(`rot=${rx}/${ry}/${rz}°`);
      }
    }

    const unknown = Object.keys(data).filter((k) => !handled.has(k));
    if (unknown.length) {
      warnings.push(`pominięto nieznane pola: ${unknown.join(', ')}`);
    }

    if (typeof window._syncQueueDiffHighlights === 'function') window._syncQueueDiffHighlights();

    if (badgeEl) {
      if (applied.length > 0) {
        badgeEl.textContent = `Zastosowano (${applied.length})`;
        badgeEl.classList.add('active');
      } else {
        badgeEl.textContent = 'Brak zmian';
        badgeEl.classList.remove('active');
      }
    }

    if (applied.length === 0) {
      showFeedback('warn', warnings.length ? warnings.join(' · ') : 'Nie znaleziono żadnych pasujących parametrów w JSON.');
    } else if (warnings.length) {
      showFeedback('warn', `Ustawiono ${applied.length} param. (${applied.slice(0, 6).join(', ')}${applied.length > 6 ? '…' : ''}). Uwagi: ${warnings.join(' · ')}`);
    } else {
      showFeedback('ok', `Ustawiono ${applied.length} param.: ${applied.join(', ')}`);
    }
  }

  copySchemaBtn?.addEventListener('click', async () => {
    const schema = buildSchemaForAI();
    const ok = await copyText(schema);
    if (ok) {
      showFeedback('ok', 'Skopiowano schemat + listę Twoich slotów i profili do schowka — wklej do AI.');
    } else {
      inputEl.value = schema;
      showFeedback('warn', 'Przeglądarka zablokowała schowek — schemat wklejono w pole poniżej do skopiowania.');
    }
  });

  exportBtn?.addEventListener('click', async () => {
    const jsonStr = exportCurrentFormToJson();
    inputEl.value = jsonStr;
    const ok = await copyText(jsonStr);
    showFeedback('ok', ok ? 'Wyeksportowano i skopiowano bieżące parametry formularza.' : 'Wyeksportowano bieżące parametry do pola powyżej.');
  });

  pasteBtn?.addEventListener('click', async () => {
    if (navigator.clipboard && navigator.clipboard.readText) {
      try {
        const txt = await navigator.clipboard.readText();
        if (txt) {
          inputEl.value = txt;
          showFeedback('ok', 'Wklejono ze schowka — kliknij „Zastosuj parametry”.');
          return;
        }
      } catch {}
    }
    inputEl.focus();
    showFeedback('warn', 'Wklej tekst ręcznie w pole powyżej (przytrzymaj palec → Wklej).');
  });

  clearBtn?.addEventListener('click', () => {
    inputEl.value = '';
    showFeedback('', '');
    if (badgeEl) {
      badgeEl.textContent = 'Import / schemat';
      badgeEl.classList.remove('active');
    }
  });

  applyBtn?.addEventListener('click', () => {
    try {
      const obj = extractJsonObject(inputEl.value);
      applyJsonParams(obj);
    } catch (err) {
      showFeedback('err', `Błąd JSON: ${err.message}`);
    }
  });
})();
