import sys
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import zipfile

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import FileResponse, JSONResponse

from .config import JOBS_DIR, MACHINE_PROFILE, ORCA_CONFIG_DIR, ORCA_SLICER_BIN, PROCESS_DIR
from .jobs import cleanup_old_jobs, _nat_key, parse_gcode_stats
from .model_utils import compile_scad_to_stl, convert_3mf_to_stl_bytes, transform_stl_file
from .profiles import _resolve_filament_path, fetch_slots_info
from .projects_queue import link_gcode_project, save_project_recipe, store_blob
from .threemf_builder import build_orca_3mf_bundle, parse_gcode_plate_plan

router = APIRouter()

import threading as _slice_threading

def _slice_status_path(task_id: str) -> pathlib.Path:
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    return JOBS_DIR / f"slice_task_{task_id}.json"


def _extract_orca_stage(line: str) -> str:
    low = (line or "").strip().lower()
    if not low:
        return ""
    if any(k in low for k in ("overhang, bottom, bothull", "unprintability", "orientation:", "best:", "auto-orient", "orienting")):
        return "slice_stage_orient"
    if "arrang" in low:
        return "slice_stage_arrange"
    if any(k in low for k in ("load_model", "loading ", "import", "reading stl", "read_stl", ".stl", ".3mf")):
        return "slice_stage_load"
    if any(k in low for k in ("tree support", "support", "generating support")):
        return "slice_stage_support"
    if any(k in low for k in ("infill", "fill_surfaces", "sparse")):
        return "slice_stage_infill"
    if any(k in low for k in ("perimeter", "slicing", "slice_mesh", "layer ", "layers")):
        return "slice_stage_layers"
    if any(k in low for k in ("export", "gcode", "toolpath", "writing ", "flush")):
        return "slice_stage_export"
    return ""


def _orca_env(base_env=None) -> dict[str, str]:
    env = dict(os.environ if base_env is None else base_env)
    env["LANG"] = "C.UTF-8"
    env["LC_ALL"] = "C.UTF-8"
    return env


def _exec_orca_streaming(full_cmd: list[str], *args, task_id: str | None = None, cwd=None, env=None, **kwargs) -> subprocess.CompletedProcess:
    lines: list[str] = []
    last_emit = 0.0
    with subprocess.Popen(
        full_cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
        bufsize=1,
        cwd=cwd,
        env=_orca_env(env),
    ) as proc:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            ln = raw_line.rstrip("\r\n")
            lines.append(ln)
            if ln.strip():
                print(f"[ORCA] {ln}", flush=True)
                if task_id:
                    now = time.monotonic()
                    if now - last_emit >= 0.8:
                        stage = _extract_orca_stage(ln)
                        if stage:
                            last_emit = now
                            _write_slice_status(task_id, {
                                "task_id": task_id,
                                "running": True,
                                "done": False,
                                "status_code": 200,
                                "stage": stage,
                                "result": None,
                            })
        rc = proc.wait()
    return subprocess.CompletedProcess(full_cmd, rc, stdout="\n".join(lines), stderr="")

def _write_slice_status(task_id: str, data: dict) -> None:
    p = _slice_status_path(task_id)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)

@router.get("/api/slice/status/{task_id}")
def api_slice_status(task_id: str):
    if not re.fullmatch(r"[0-9a-f]{12}", task_id):
        return JSONResponse({"status": "invalid_task"}, status_code=400)
    p = _slice_status_path(task_id)
    if not p.is_file():
        return JSONResponse({"status": "not_found"}, status_code=404)
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=500)




def _compute_slice_cache_key(
    workdir: str,
    cmd: list[str],
    all_inputs: list[str],
    slot: int,
    copies: int,
    safe_name: str,
) -> str:
    h = hashlib.sha256()
    h.update(f"v2|slot={slot}|copies={copies}|name={safe_name}\n".encode("utf-8"))
    for tok in cmd:
        norm_tok = str(tok).replace(workdir, "<WD>")
        h.update(f"tok:{norm_tok}\n".encode("utf-8"))
        for part in str(tok).split(";"):
            part = part.strip()
            if part and os.path.isfile(part):
                h.update(f"cfg:{os.path.basename(part)}\n".encode("utf-8"))
                with open(part, "rb") as f:
                    for chunk in iter(lambda: f.read(65536), b""):
                        h.update(chunk)
    for idx, inp in enumerate(all_inputs):
        h.update(f"in:{idx}\n".encode("utf-8"))
        if os.path.isfile(inp):
            with open(inp, "rb") as f:
                for chunk in iter(lambda: f.read(65536), b""):
                    h.update(chunk)
    return h.hexdigest()[:24]




def _compute_pre_slice_cache_key(
    *,
    safe_name: str,
    slot: int,
    copies: int,
    settings_dict: dict,
    recipe_items: list[dict],
    machine_path: pathlib.Path,
    proc_path: pathlib.Path,
    fil_path: pathlib.Path,
    extra_fil_paths: list[pathlib.Path],
) -> str:
    # Hash all raw inputs, UI settings, and full on-disk profile JSONs (non-UI params included)
    h = hashlib.sha256()
    h.update(f"pre_v1|slot={slot}|copies={copies}|name={safe_name}\n".encode("utf-8"))
    h.update(f"bed_type={os.environ.get('BED_TYPE', '').strip()}\n".encode("utf-8"))
    try:
        st_bin = os.stat(ORCA_SLICER_BIN)
        h.update(f"orca={st_bin.st_size}:{st_bin.st_mtime_ns}\n".encode("utf-8"))
    except OSError:
        h.update(f"orca={ORCA_SLICER_BIN}\n".encode("utf-8"))

    norm_settings = dict(settings_dict)
    if norm_settings.get("brim_mode") != "on":
        norm_settings.pop("brim_width", None)
        norm_settings.pop("brim_object_gap", None)
    if not norm_settings.get("enable_support"):
        norm_settings.pop("support_on_build_plate_only", None)
        norm_settings.pop("support_type", None)
        norm_settings.pop("support_top_z_distance", None)
        norm_settings.pop("support_interface_spacing", None)
        norm_settings.pop("support_threshold_angle", None)
    h.update(("settings:" + json.dumps(norm_settings, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8"))

    norm_items = []
    for it in recipe_items:
        ovr = it.get("overrides") if isinstance(it.get("overrides"), dict) else {}
        clean_ovr = {str(k): str(v).strip() for k, v in sorted(ovr.items()) if str(v or "").strip() != ""}
        norm_items.append({
            "type": it.get("type"),
            "name": it.get("name"),
            "blob_sha": it.get("blob_sha"),
            "scad_sha": hashlib.sha256(str(it.get("scad_code", "")).encode("utf-8")).hexdigest() if it.get("type") == "scad" else None,
            "copies": int(it.get("copies", 1) or 1),
            "scale_x": round(float(it.get("scale_x", 1.0) or 1.0), 4),
            "scale_y": round(float(it.get("scale_y", 1.0) or 1.0), 4),
            "scale_z": round(float(it.get("scale_z", 1.0) or 1.0), 4),
            "rot_x": (int(round(float(it.get("rot_x", 0) or 0) / 90)) % 4) * 90,
            "rot_y": (int(round(float(it.get("rot_y", 0) or 0) / 90)) % 4) * 90,
            "rot_z": (int(round(float(it.get("rot_z", 0) or 0) / 90)) % 4) * 90,
            "slot": slot if it.get("slot") is None else int(it.get("slot")),
            "filament": str(it.get("filament") or "").strip(),
            "overrides": clean_ovr,
        })
    h.update(("items:" + json.dumps(norm_items, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8"))

    for label, pth in [("machine", machine_path), ("process", proc_path), ("filament", fil_path)] + [
        (f"slot_fil_{i}", fp) for i, fp in enumerate(extra_fil_paths)
    ]:
        h.update(f"prof:{label}:{pth.name}\n".encode("utf-8"))
        if pth.is_file():
            h.update(pth.read_bytes())
        h.update(b"\n")

    return "pre_" + h.hexdigest()[:24]


def _slice_cache_path() -> pathlib.Path:
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    return JOBS_DIR / "slice_cache.json"


def _get_cached_slice(cache_key: str) -> dict | None:
    if os.getenv("ORCLIPPER_DISABLE_SLICE_CACHE") == "1":
        return None
    p = _slice_cache_path()
    if not p.is_file():
        return None
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        entry = data.get(cache_key)
        if not isinstance(entry, dict):
            return None
        jid = str(entry.get("job_id") or "")
        plates = entry.get("plates") or []
        if not re.fullmatch(r"[0-9a-f]{12}", jid) or not plates:
            return None
        job_dir = JOBS_DIR / jid
        for pl in plates:
            fname = str(pl.get("file") or "")
            fpath = job_dir / os.path.basename(fname)
            if not fname or not fpath.is_file() or fpath.stat().st_size <= 0:
                return None
        try:
            os.utime(job_dir, None)
        except OSError:
            pass
        out = dict(entry)
        out["cached"] = True
        return out
    except Exception as exc:
        print(f"[SLICE_CACHE_ERR] read: {exc}", flush=True)
        return None


def _save_cached_slice(cache_key: str, payload: dict) -> None:
    if os.getenv("ORCLIPPER_DISABLE_SLICE_CACHE") == "1":
        return
    p = _slice_cache_path()
    try:
        data = json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {}
        if not isinstance(data, dict):
            data = {}
        stored = dict(payload)
        stored.pop("cached", None)
        data[cache_key] = stored
        if len(data) > 200:
            for k in list(data.keys())[:-200]:
                data.pop(k, None)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, p)
        print(f"[SLICE_CACHE_SAVE] key={cache_key} job={stored.get('job_id')}", flush=True)
    except Exception as exc:
        print(f"[SLICE_CACHE_ERR] write: {exc}", flush=True)


def _parse_gcode_temps(gcode_text: str, slot: int = 0) -> dict:
    def _pick_slot_val(raw: str) -> int | None:
        parts = [p.strip() for p in re.split(r"[,;]", raw or "") if p.strip()]
        if not parts:
            return None
        cand = parts[slot] if 0 <= slot < len(parts) else parts[0]
        m_num = re.search(r"(\d+(?:\.\d+)?)", cand)
        if m_num:
            v = int(round(float(m_num.group(1))))
            if v > 0:
                return v
        for p in parts:
            m_num = re.search(r"(\d+(?:\.\d+)?)", p)
            if m_num:
                v = int(round(float(m_num.group(1))))
                if v > 0:
                    return v
        return None

    lines = gcode_text.splitlines()
    head = lines[:350]
    tail = lines[-500:]

    cfg: dict[str, str] = {}
    for ln in tail:
        m = re.match(r"^\s*;\s*([a-z0-9_]+)\s*=\s*(.+?)\s*$", ln)
        if m:
            cfg[m.group(1)] = m.group(2)

    nozzle = _pick_slot_val(cfg.get("nozzle_temperature", ""))
    nozzle_first = _pick_slot_val(cfg.get("nozzle_temperature_initial_layer", ""))

    bed_type = (cfg.get("curr_bed_type") or "").lower()
    if "textured" in bed_type:
        bed_keys = ["textured_plate_temp", "hot_plate_temp", "bed_temperature"]
    elif "cool" in bed_type:
        bed_keys = ["cool_plate_temp", "hot_plate_temp", "bed_temperature"]
    elif "engineering" in bed_type or "eng" in bed_type:
        bed_keys = ["eng_plate_temp", "hot_plate_temp", "bed_temperature"]
    else:
        bed_keys = ["hot_plate_temp", "textured_plate_temp", "eng_plate_temp", "cool_plate_temp", "bed_temperature"]

    bed = None
    bed_first = None
    for bk in bed_keys:
        if bed is None and bk in cfg:
            bed = _pick_slot_val(cfg[bk])
        if bed_first is None and f"{bk}_initial_layer" in cfg:
            bed_first = _pick_slot_val(cfg[f"{bk}_initial_layer"])
    if bed_first is None and "first_layer_bed_temperature" in cfg:
        bed_first = _pick_slot_val(cfg["first_layer_bed_temperature"])

    chamber = None
    if cfg.get("activate_chamber_temp_control", "1").strip() != "0":
        chamber = _pick_slot_val(cfg.get("chamber_temperature", ""))

    for ln in head:
        code = ln.split(";", 1)[0].strip()
        if not code:
            continue
        up = code.upper()
        if "PRINT_START" in up or "START_PRINT" in up:
            for pat in (r"\bHOTEND=(\d+)", r"\bEXTRUDER_TEMP=(\d+)", r"\bNOZZLE(?:_TEMP)?=(\d+)"):
                m = re.search(pat, up)
                if m and int(m.group(1)) > 0:
                    val = int(m.group(1))
                    if nozzle_first is None:
                        nozzle_first = val
                    if nozzle is None:
                        nozzle = val
            m_b = re.search(r"\bBED(?:_TEMP)?=(\d+)", up)
            if m_b and int(m_b.group(1)) > 0:
                val = int(m_b.group(1))
                if bed_first is None:
                    bed_first = val
                if bed is None:
                    bed = val
            m_ch = re.search(r"\bCHAMBER(?:_TEMP)?=(\d+)", up)
            if m_ch and int(m_ch.group(1)) > 0 and chamber is None:
                chamber = int(m_ch.group(1))
        elif re.match(r"^M10[49]\b", up):
            m = re.search(r"\bS(\d+(?:\.\d+)?)", up)
            if m:
                val = int(round(float(m.group(1))))
                if val >= 160 and nozzle is None:
                    nozzle = val
        elif re.match(r"^M1[49]0\b", up):
            m = re.search(r"\bS(\d+(?:\.\d+)?)", up)
            if m:
                val = int(round(float(m.group(1))))
                if val > 0 and bed is None:
                    bed = val
        elif re.match(r"^M1[49]1\b", up):
            m = re.search(r"\bS(\d+(?:\.\d+)?)", up)
            if m:
                val = int(round(float(m.group(1))))
                if val > 0 and chamber is None:
                    chamber = val

    if nozzle is None and nozzle_first is not None:
        nozzle = nozzle_first
    if bed is None and bed_first is not None:
        bed = bed_first

    return {
        "nozzle": nozzle,
        "nozzle_first": nozzle_first,
        "bed": bed,
        "bed_first": bed_first,
        "chamber": chamber,
    }

def _extract_slice_err_detail(payload: dict | None) -> str:
    if not isinstance(payload, dict):
        return ""
    raw = str(payload.get("stderr") or payload.get("detail") or payload.get("status") or "").strip()
    if not raw:
        return ""
    if "[Sugestie]" in raw:
        after = raw.split("[Sugestie]", 1)[1]
        for ln in after.splitlines():
            clean = ln.strip().lstrip("•- ").strip()
            if clean:
                return f" — {clean[:150]}"
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip()]
    snippet = lines[-1] if lines else raw
    return f" — {snippet[:150]}"


def _notify_slice_outcome(
    file_label: str,
    status_code: int,
    payload: dict | None,
    elapsed_sec: float,
) -> None:
    try:
        from . import config as _cfg
        from .notifications import _fmt_duration, send_push_event_async

        fname = os.path.basename(
            str((payload or {}).get("file") or file_label or "model")
        )
        is_ok = (
            status_code < 400
            and isinstance(payload, dict)
            and payload.get("status") == "ok"
        )
        if not is_ok:
            send_push_event_async(
                "slice_error",
                tag="orclipper-slice-error",
                file=fname,
                detail=_extract_slice_err_detail(payload),
            )
            return

        if payload.get("cached"):
            return
        min_sec = float(getattr(_cfg, "PUSH_SLICE_MIN_SEC", 20))
        if elapsed_sec >= min_sec:
            send_push_event_async(
                "slice_done",
                tag="orclipper-slice",
                file=fname,
                dur=_fmt_duration(elapsed_sec),
            )
    except Exception:
        pass


def _strip_gcode_3mf_to_clean_3mf(src_path: str, dst_path: str) -> tuple[bool, str]:
    """Strip foreign Metadata/ and embedded G-code from a .gcode.3mf, keeping 3D geometry."""
    try:
        with zipfile.ZipFile(src_path, "r") as zin:
            entries = zin.infolist()
            has_mesh = False
            for info in entries:
                low = info.filename.lower()
                if low.startswith("metadata/") or low.endswith(".gcode"):
                    continue
                if low.endswith(".model"):
                    raw_xml = zin.read(info.filename)
                    if b"<mesh" in raw_xml or b"<triangle" in raw_xml or b"<vertex" in raw_xml:
                        has_mesh = True
                        break
            if not has_mesh:
                return (
                    False,
                    "Ten plik .gcode.3mf nie zawiera siatki 3D (tylko gotowy G-code innej drukarki). Pobierz czysty .3mf lub .stl.",
                )
            with zipfile.ZipFile(dst_path, "w", zipfile.ZIP_DEFLATED) as zout:
                for info in entries:
                    low = info.filename.lower()
                    if low.startswith("metadata/") or low.endswith(".gcode"):
                        continue
                    zout.writestr(info, zin.read(info.filename))
        return True, ""
    except zipfile.BadZipFile:
        return False, "Uszkodzone archiwum .gcode.3mf."
    except Exception as exc:
        return False, f"Nie udało się wyodrębnić modelu 3D z .gcode.3mf: {exc}"


def _parse_gcode_header_meta(gcode: str) -> dict:
    """Extract printer/filament/process hints and tool slot from an uploaded G-code file."""
    lines = gcode.splitlines()
    sample = lines[:300] + (lines[-300:] if len(lines) > 300 else [])

    meta: dict[str, str] = {}
    patterns = {
        "printer_model": re.compile(r"^;\s*(?:printer_model|printer_settings_id)\s*=\s*(.+)$", re.I),
        "filament_settings": re.compile(r"^;\s*filament_settings_id\s*=\s*(.+)$", re.I),
        "filament_type": re.compile(r"^;\s*filament_type\s*=\s*(.+)$", re.I),
        "process_label": re.compile(r"^;\s*print_settings_id\s*=\s*(.+)$", re.I),
    }
    for ln in sample:
        s = ln.strip()
        if not s.startswith(";"):
            continue
        for key, pat in patterns.items():
            if key in meta:
                continue
            m = pat.match(s)
            if m:
                val = m.group(1).strip().strip('"')
                if ";" in val:
                    val = val.split(";", 1)[0].strip().strip('"')
                if val:
                    meta[key] = val

    detected_slot = None
    m_ext = re.search(r"EXTRUDER=([0-3])\b", gcode[:50000])
    if m_ext:
        detected_slot = int(m_ext.group(1))
    else:
        m_tool = re.search(r"(?m)^T([0-3])(?=\s*(?:;.*)?$)", gcode[:50000])
        if m_tool:
            detected_slot = int(m_tool.group(1))

    filament_label = meta.get("filament_settings") or meta.get("filament_type") or ""
    printer_model = meta.get("printer_model") or ""
    process_label = meta.get("process_label") or ""

    printer_warning = ""
    try:
        from . import config as _cfg

        cfg_machine = str(getattr(_cfg, "MACHINE_PROFILE", "") or "").lower()
        pm_low = printer_model.lower()
        if pm_low and "qidi" in cfg_machine and "qidi" not in pm_low:
            printer_warning = (
                f"Plik G-code wygląda na pocięty pod inną drukarkę ({printer_model}). "
                "Upewnij się przed uruchomieniem, że jest zgodny z Twoją drukarką."
            )
    except Exception:
        pass

    return {
        "printer_model": printer_model,
        "filament_label": filament_label,
        "process_label": process_label,
        "detected_slot": detected_slot,
        "printer_warning": printer_warning,
    }


def _build_slice_hints(
    rc: int,
    full_out: str,
    auto_orient: bool,
    enable_support: bool,
    has_3mf: bool,
) -> str:
    low = (full_out or "").lower()
    hints: list[str] = []

    if rc == 137:
        hints.append("Brak pamięci RAM (OOM Killer, kod 137) — wyłącz 'Auto-orientację', zmniejsz liczbę kopii lub zwiększ RAM/Swap.")
    elif rc in (134, 139, -6, -11):
        hints.append(f"OrcaSlicer niespodziewanie się wyłączył (kod {rc}) — wyłącz 'Auto-orientację' i ustaw model ręcznie obrotem 90°.")
    elif rc == 232 and has_3mf:
        hints.append("Plik .3mf zawiera nieobsługiwaną strukturę — wyeksportuj model jako .stl.")

    if any(k in low for k in ("outside", "out of", "exceed", "too large", "doesn't fit", "does not fit")):
        hints.append("Model prawdopodobnie nie mieści się na stole — zmniejsz skalę, obróć o 90° lub wyłącz Rondo (Brim).")
    if any(k in low for k in ("non-manifold", "manifold", "empty", "no geometry", "0 triangles", "corrupt")):
        hints.append("Uszkodzona lub pusta siatka modelu — napraw plik STL przed cięciem.")
    if auto_orient and ("orient" in low or not hints):
        hints.append("Spróbuj wyłączyć 'Auto-orientację' i obrócić model ręcznie w Kroku 1.")
    if enable_support and "support" in low:
        hints.append("Problem z generowaniem podpór (Tree) — zmień orientację modelu lub wyłącz podpory.")

    if not hints:
        return ""
    # Deduplikacja z zachowaniem kolejności
    uniq = list(dict.fromkeys(hints))
    return "\n\n[Sugestie]\n• " + "\n• ".join(uniq)


@router.post("/slice")
async def slice_model(
    file: UploadFile = File(None),
    scad_code: str = Form(""),
    scad_name: str = Form("openscad_model"),
    process: str = Form(...),
    filament: str = Form(""),
    slot: int = Form(0),
    auto_orient: bool = Form(False),
    auto_arrange: bool = Form(False),
    copies: int = Form(1),
    scale_x: float = Form(1.0),
    scale_y: float = Form(1.0),
    scale_z: float = Form(1.0),
    rot_x: int = Form(0),
    rot_y: int = Form(0),
    rot_z: int = Form(0),
    enable_support: bool = Form(False),
    support_on_build_plate_only: bool = Form(False),
    variable_layer_height: bool = Form(False),
    wall_loops: str = Form(""),
    wall_generator: str = Form(""),
    infill_density: str = Form(""),
    infill_pattern: str = Form(""),
    layer_height: str = Form(""),
    top_shell_layers: str = Form(""),
    bottom_shell_layers: str = Form(""),
    brim_mode: str = Form("auto"),
    brim_width: float = Form(5.0),
    brim_object_gap: str = Form(""),
    first_layer_speed: str = Form(""),
    bed_temp: str = Form(""),
    z_hop: str = Form(""),
    z_hop_type: str = Form(""),
    no_cooling_first_layers: str = Form(""),
    travel_speed: str = Form(""),
    travel_acceleration: str = Form(""),
    disable_reduce_infill_retraction: bool = Form(False),
    support_top_z_distance: str = Form(""),
    support_threshold_angle: str = Form(""),
    line_width: str = Form(""),
    outer_wall_speed: str = Form(""),
    nozzle_temp: str = Form(""),
    fan_speed: str = Form(""),
    overhang_fan_speed: str = Form(""),
    print_sequence: str = Form("by_layer"),
    seam_position: str = Form(""),
    support_type: str = Form("tree"),
    support_interface_spacing: str = Form(""),
    elefant_foot_compensation: str = Form(""),
    files: list[UploadFile] = File(default=[]),
    items_meta: str = Form(""),
    async_mode: bool = Form(False),
):
    cleanup_old_jobs()
    proc_path = PROCESS_DIR / os.path.basename(process)
    if not filament.strip():
        slot_info = fetch_slots_info().get(slot, {})
        filament = slot_info.get("orca_profile") or ""
    fil_path = _resolve_filament_path(filament)
    if not proc_path.is_file() or not fil_path:
        return JSONResponse({"status": "invalid_profile", "filament": filament}, status_code=400)

    workdir = tempfile.mkdtemp()
    bg_started = False
    try:
        out_dir = os.path.join(workdir, "out")
        os.makedirs(out_dir, exist_ok=True)
        all_inputs = []
        input_groups = []
        recipe_items = []

        def _maybe_transform(in_path, sx, sy, sz, rx=0, ry=0, rz=0):
            sx = max(0.01, min(float(sx), 20.0))
            sy = max(0.01, min(float(sy), 20.0))
            sz = max(0.01, min(float(sz), 20.0))
            rx = (int(round(float(rx or 0) / 90)) % 4) * 90
            ry = (int(round(float(ry or 0) / 90)) % 4) * 90
            rz = (int(round(float(rz or 0) / 90)) % 4) * 90
            has_scale = abs(sx - 1.0) > 1e-4 or abs(sy - 1.0) > 1e-4 or abs(sz - 1.0) > 1e-4
            has_rot = bool(rx or ry or rz)
            if has_scale or has_rot:
                if in_path.lower().endswith('.3mf'):
                    tmp_stl = os.path.join(workdir, pathlib.Path(in_path).stem + '_conv.stl')
                    pathlib.Path(tmp_stl).write_bytes(convert_3mf_to_stl_bytes(pathlib.Path(in_path).read_bytes()))
                    in_path = tmp_stl
                out_stl = os.path.join(workdir, pathlib.Path(in_path).stem + '_xform.stl')
                transform_stl_file(in_path, out_stl, sx, sy, sz, rx, ry, rz)
                return out_stl
            return in_path

        bundle_entries: list[dict] = []
        if items_meta.strip():
            meta_list = json.loads(items_meta)
            if not meta_list:
                return JSONResponse({"status": "missing_input"}, status_code=400)
            first_stem = "multi_plate"
            for idx, item in enumerate(meta_list):
                itype = item.get("type")
                icopies = max(1, min(int(item.get("copies", 1)), 100))
                if itype == "file":
                    fobj = files[int(item["file_index"])]
                    orig_name = os.path.basename(fobj.filename or f"model_{idx}.stl")
                    in_path = os.path.join(workdir, f"p{idx}_{orig_name}")
                    with open(in_path, "wb") as f:
                        shutil.copyfileobj(fobj.file, f)
                    if orig_name.lower().endswith(".gcode.3mf"):
                        clean_name = orig_name[:-10] + ".3mf"
                        clean_path = os.path.join(workdir, f"p{idx}_{clean_name}")
                        ok_3mf, err_3mf = _strip_gcode_3mf_to_clean_3mf(in_path, clean_path)
                        if not ok_3mf:
                            return JSONResponse({"status": "gcode_3mf_not_supported", "stderr": err_3mf}, status_code=400)
                        orig_name = clean_name
                        in_path = clean_path
                    if idx == 0:
                        first_stem = pathlib.Path(orig_name).stem
                    if orig_name.lower().endswith(".scad"):
                        stl_path = os.path.join(workdir, f"p{idx}_{pathlib.Path(orig_name).stem}.stl")
                        scad_res = compile_scad_to_stl(in_path, stl_path)
                        if scad_res.returncode != 0 or not os.path.isfile(stl_path):
                            return JSONResponse({"status": "scad_error", "stderr": (scad_res.stderr or scad_res.stdout)[-1500:]}, status_code=400)
                        in_path = stl_path
                elif itype == "scad":
                    base = re.sub(r"[^a-zA-Z0-9._-]+", "_", str(item.get("name") or f"scad_{idx}")).strip("._") or f"scad_{idx}"
                    if idx == 0:
                        first_stem = base
                    scad_path = os.path.join(workdir, f"p{idx}_{base}.scad")
                    in_path = os.path.join(workdir, f"p{idx}_{base}.stl")
                    pathlib.Path(scad_path).write_text(str(item.get("scad_code", "")), encoding="utf-8")
                    scad_res = compile_scad_to_stl(scad_path, in_path)
                    if scad_res.returncode != 0 or not os.path.isfile(in_path):
                        return JSONResponse({"status": "scad_error", "stderr": (scad_res.stderr or scad_res.stdout)[-1500:]}, status_code=400)
                else:
                    continue
                _raw_islot = item.get("slot")
                _item_slot = slot
                if _raw_islot is not None and str(_raw_islot).strip() != "":
                    try:
                        _item_slot = max(0, min(3, int(_raw_islot)))
                    except (ValueError, TypeError):
                        _item_slot = slot
                _item_fil = str(item.get("filament") or "").strip()
                _item_ovr = item.get("overrides") if isinstance(item.get("overrides"), dict) else {}
                _item_dz = item.get("dims_z")
                _item_orig_dims = item.get("orig_dims") if isinstance(item.get("orig_dims"), dict) else None
                _item_label = orig_name if itype == "file" else str(item.get("name") or base)

                if itype == "file":
                    _orig_raw = pathlib.Path(os.path.join(workdir, f"p{idx}_{orig_name}")).read_bytes()
                    recipe_items.append({
                        "type": "file",
                        "name": orig_name,
                        "blob_sha": store_blob(_orig_raw),
                        "copies": icopies,
                        "scale_x": float(item.get("scale_x", 1.0)),
                        "scale_y": float(item.get("scale_y", 1.0)),
                        "scale_z": float(item.get("scale_z", 1.0)),
                        "rot_x": int(item.get("rot_x", 0) or 0),
                        "rot_y": int(item.get("rot_y", 0) or 0),
                        "rot_z": int(item.get("rot_z", 0) or 0),
                        "slot": None if (_raw_islot is None or str(_raw_islot).strip() == "") else _item_slot,
                        "filament": _item_fil,
                        "overrides": _item_ovr,
                        "dims_z": _item_dz,
                        "orig_dims": _item_orig_dims,
                    })
                elif itype == "scad":
                    recipe_items.append({
                        "type": "scad",
                        "name": str(item.get("name") or base),
                        "scad_code": str(item.get("scad_code", "")),
                        "copies": icopies,
                        "scale_x": float(item.get("scale_x", 1.0)),
                        "scale_y": float(item.get("scale_y", 1.0)),
                        "scale_z": float(item.get("scale_z", 1.0)),
                        "rot_x": int(item.get("rot_x", 0) or 0),
                        "rot_y": int(item.get("rot_y", 0) or 0),
                        "rot_z": int(item.get("rot_z", 0) or 0),
                        "slot": None if (_raw_islot is None or str(_raw_islot).strip() == "") else _item_slot,
                        "filament": _item_fil,
                        "overrides": _item_ovr,
                        "dims_z": _item_dz,
                        "orig_dims": _item_orig_dims,
                    })
                in_path = _maybe_transform(in_path, item.get("scale_x", 1.0), item.get("scale_y", 1.0), item.get("scale_z", 1.0), item.get("rot_x", 0), item.get("rot_y", 0), item.get("rot_z", 0))
                all_inputs.extend([in_path] * icopies)
                input_groups.append([in_path] * icopies)
                bundle_entries.append({
                    "path": in_path,
                    "name": _item_label,
                    "copies": icopies,
                    "slot": _item_slot,
                    "filament": _item_fil,
                    "overrides": _item_ovr,
                })
            if not all_inputs:
                return JSONResponse({"status": "missing_input"}, status_code=400)
            safe_name = f"{first_stem}_multi{len(meta_list)}.stl" if len(meta_list) > 1 else f"{first_stem}.stl"
            copies = len(all_inputs)
        else:
            has_file = file is not None and bool(file.filename)
            if has_file:
                safe_name = os.path.basename(file.filename)
                input_path = os.path.join(workdir, safe_name)
                with open(input_path, "wb") as f:
                    shutil.copyfileobj(file.file, f)
                if safe_name.lower().endswith(".gcode.3mf"):
                    clean_name = safe_name[:-10] + ".3mf"
                    clean_path = os.path.join(workdir, clean_name)
                    ok_3mf, err_3mf = _strip_gcode_3mf_to_clean_3mf(input_path, clean_path)
                    if not ok_3mf:
                        return JSONResponse({"status": "gcode_3mf_not_supported", "stderr": err_3mf}, status_code=400)
                    safe_name = clean_name
                    input_path = clean_path
                if safe_name.lower().endswith(".scad"):
                    stl_path = os.path.join(workdir, pathlib.Path(safe_name).stem + ".stl")
                    scad_res = compile_scad_to_stl(input_path, stl_path)
                    if scad_res.returncode != 0 or not os.path.isfile(stl_path):
                        return JSONResponse({"status": "scad_error", "stderr": (scad_res.stderr or scad_res.stdout)[-1500:]}, status_code=400)
                    input_path = stl_path
            elif scad_code.strip():
                base = re.sub(r"[^a-zA-Z0-9._-]+", "_", scad_name.strip() or "openscad_model").strip("._") or "openscad_model"
                safe_name = base + ".stl"
                scad_path = os.path.join(workdir, base + ".scad")
                input_path = os.path.join(workdir, safe_name)
                pathlib.Path(scad_path).write_text(scad_code, encoding="utf-8")
                scad_res = compile_scad_to_stl(scad_path, input_path)
                if scad_res.returncode != 0 or not os.path.isfile(input_path):
                    return JSONResponse({"status": "scad_error", "stderr": (scad_res.stderr or scad_res.stdout)[-1500:]}, status_code=400)
            else:
                return JSONResponse({"status": "missing_input"}, status_code=400)

            if has_file:
                _orig_single = pathlib.Path(os.path.join(workdir, safe_name)).read_bytes()
                recipe_items.append({
                    "type": "file",
                    "name": safe_name,
                    "blob_sha": store_blob(_orig_single),
                    "copies": max(1, min(copies, 100)),
                    "scale_x": float(scale_x),
                    "scale_y": float(scale_y),
                    "scale_z": float(scale_z),
                    "rot_x": int(rot_x or 0),
                    "rot_y": int(rot_y or 0),
                    "rot_z": int(rot_z or 0),
                })
            else:
                recipe_items.append({
                    "type": "scad",
                    "name": scad_name.strip() or "openscad_model",
                    "scad_code": scad_code,
                    "copies": max(1, min(copies, 100)),
                    "scale_x": float(scale_x),
                    "scale_y": float(scale_y),
                    "scale_z": float(scale_z),
                    "rot_x": int(rot_x or 0),
                    "rot_y": int(rot_y or 0),
                    "rot_z": int(rot_z or 0),
                })
            input_path = _maybe_transform(input_path, scale_x, scale_y, scale_z, rot_x, rot_y, rot_z)
            copies = max(1, min(copies, 100))
            all_inputs = [input_path] * copies
            input_groups = [all_inputs]

        def _run_slice_pipeline(task_id: str | None = None):
            try:
                cmd = ["nice", "-n", "15", "xvfb-run", "-a", ORCA_SLICER_BIN, "--debug", os.getenv("ORCA_DEBUG_LEVEL", "2")]
                if auto_orient:
                    cmd += ["--orient", "1"]
                _is_by_object = (print_sequence or "").strip().lower() in ("by_object", "by object")
                _has_per_obj_cfg = any(
                    (e.get("slot") != slot)
                    or bool(e.get("filament"))
                    or any(str(v or "").strip() for v in (e.get("overrides") or {}).values())
                    for e in bundle_entries
                )
                _total_bundle_copies = sum(int(e.get("copies") or 1) for e in bundle_entries)
                use_3mf_bundle = bool(bundle_entries) and (
                    _has_per_obj_cfg or (_is_by_object and _total_bundle_copies > 1)
                )
                bundle_meta = {"objects": [], "used_slots": [slot], "multi_slot": False, "clearance_warnings": []}
                slice_inputs = list(all_inputs)
                slice_groups = list(input_groups)

                if auto_arrange or len(all_inputs) > 1 or use_3mf_bundle:
                    cmd += ["--arrange", "1"]
                proc_cfg = json.loads(pathlib.Path(proc_path).read_text(encoding="utf-8"))
                proc_cfg["exclude_object"] = "1"
                if _is_by_object:
                    proc_cfg["print_sequence"] = "by object"
                    proc_cfg["enable_prime_tower"] = "0"
                proc_cfg["enable_support"] = "1" if enable_support else "0"
                if enable_support:
                    _st_mode = (support_type or "tree").strip().lower()
                    if _st_mode in ("normal_snug", "normal", "snug"):
                        proc_cfg["support_type"] = "normal(auto)"
                        proc_cfg["support_style"] = "snug"
                    else:
                        proc_cfg["support_type"] = "tree(auto)"
                    proc_cfg["support_on_build_plate_only"] = "1" if support_on_build_plate_only else "0"
                _stz_set = False
                _stz_raw = (support_top_z_distance or "").strip().replace(",", ".")
                if _stz_raw:
                    try:
                        _stz_val = float(_stz_raw)
                        if 0.0 <= _stz_val <= 1.0:
                            proc_cfg["support_top_z_distance"] = f"{_stz_val:.2f}".rstrip("0").rstrip(".")
                            proc_cfg["support_interface_top_layers"] = "2"
                            proc_cfg["support_interface_pattern"] = "rectilinear"
                            _stz_set = True
                    except ValueError:
                        pass
                _sis_raw = (support_interface_spacing or "").strip().replace(",", ".")
                if _sis_raw:
                    try:
                        _sis_val = float(_sis_raw)
                        if 0.0 <= _sis_val <= 2.0:
                            proc_cfg["support_interface_spacing"] = f"{_sis_val:.2f}".rstrip("0").rstrip(".")
                            proc_cfg["support_interface_top_layers"] = "2"
                            proc_cfg["support_interface_pattern"] = "rectilinear"
                    except ValueError:
                        pass
                elif _stz_set:
                    proc_cfg["support_interface_spacing"] = "0.2"
                _sta_raw = (support_threshold_angle or "").strip()
                if _sta_raw.isdigit():
                    _sta_val = int(_sta_raw)
                    if 1 <= _sta_val <= 89:
                        proc_cfg["support_threshold_angle"] = str(_sta_val)
                if brim_mode == "on":
                    proc_cfg["brim_type"] = "outer_only"
                    proc_cfg["brim_width"] = str(max(1.0, min(float(brim_width), 30.0)))
                    _bg_raw = (brim_object_gap or "").strip().replace(",", ".")
                    if _bg_raw:
                        try:
                            _bg_val = float(_bg_raw)
                            if 0.0 <= _bg_val <= 2.0:
                                proc_cfg["brim_object_gap"] = f"{_bg_val:.2f}".rstrip("0").rstrip(".")
                        except ValueError:
                            pass
                elif brim_mode == "off":
                    proc_cfg["brim_type"] = "no_brim"
                else:
                    proc_cfg["brim_type"] = "auto_brim"
                m_cfg = json.loads(pathlib.Path(MACHINE_PROFILE).read_text(encoding="utf-8"))
                bed_type = (
                    os.environ.get("BED_TYPE", "").strip()
                    or (m_cfg.get("curr_bed_type") or m_cfg.get("default_bed_type") or "").strip()
                    or "Textured PEI Plate"
                )
                m_cfg["support_multi_bed_types"] = "1"
                _zh_s = ""
                _zh_raw = (z_hop or "").strip().replace(",", ".")
                if _zh_raw:
                    try:
                        _zh_val = float(_zh_raw)
                        if 0.0 <= _zh_val <= 5.0:
                            _zh_s = f"{_zh_val:.2f}".rstrip("0").rstrip(".")
                    except ValueError:
                        pass
                _zht_val = (z_hop_type or "").strip()
                if _zht_val not in {"Auto Lift", "Normal Lift", "Slope Lift", "Spiral Lift"}:
                    _zht_val = ""
                if _zh_s:
                    _cur_zh = m_cfg.get("z_hop")
                    m_cfg["z_hop"] = [_zh_s] * max(1, len(_cur_zh)) if isinstance(_cur_zh, list) else [_zh_s]
                if _zht_val:
                    _cur_zht = m_cfg.get("z_hop_types")
                    m_cfg["z_hop_types"] = [_zht_val] * max(1, len(_cur_zht)) if isinstance(_cur_zht, list) else [_zht_val]
                eff_machine_path = os.path.join(workdir, "machine_override.json")
                pathlib.Path(eff_machine_path).write_text(json.dumps(m_cfg, sort_keys=True), encoding="utf-8")
                if use_3mf_bundle:
                    _bed_x, _bed_y = 270.0, 270.0
                    try:
                        _pa = m_cfg.get("printable_area") or []
                        _xs = [float(str(pt).split("x")[0]) for pt in _pa if "x" in str(pt)]
                        _ys = [float(str(pt).split("x")[1]) for pt in _pa if "x" in str(pt)]
                        if _xs and _ys:
                            _bed_x = max(_xs) - min(_xs)
                            _bed_y = max(_ys) - min(_ys)
                    except Exception:
                        pass
                    try:
                        _clr_h = float(m_cfg.get("extruder_clearance_height_to_rod") or 47.0)
                    except Exception:
                        _clr_h = 47.0
                    _bundle_path = os.path.join(workdir, "project_bundle.3mf")
                    bundle_meta = build_orca_3mf_bundle(
                        bundle_entries,
                        _bundle_path,
                        by_object=_is_by_object,
                        bed_x=_bed_x,
                        bed_y=_bed_y,
                        clearance_height=_clr_h,
                    )
                    slice_inputs = [_bundle_path]
                    slice_groups = [[_bundle_path]]

                _wl = (wall_loops or "").strip()
                if _wl.isdigit():
                    proc_cfg["wall_loops"] = str(max(1, min(20, int(_wl))))
                _wg = (wall_generator or "").strip().lower()
                if _wg in ("classic", "arachne"):
                    proc_cfg["wall_generator"] = _wg
                _ipat = (infill_pattern or "").strip().lower()
                if _ipat in {"gyroid", "grid", "cubic", "adaptivecubic", "crosshatch", "rectilinear", "alignedrectilinear", "triangles", "3dhoneycomb", "lightning"}:
                    proc_cfg["sparse_infill_pattern"] = _ipat
                _idens = (infill_density or "").strip().rstrip("%").strip()
                if _idens.isdigit():
                    _id_i = max(0, min(100, int(_idens)))
                    proc_cfg["sparse_infill_density"] = f"{_id_i}%"
                    if _id_i == 100 and str(proc_cfg.get("sparse_infill_pattern") or "").lower() not in {"rectilinear", "alignedrectilinear", "monotonic", "monotonicline"}:
                        proc_cfg["sparse_infill_pattern"] = "rectilinear"
                _lh_raw = (layer_height or "").strip().replace(",", ".")
                _lh_set = False
                if _lh_raw:
                    try:
                        _lh_val = float(_lh_raw)
                        if 0.04 <= _lh_val <= 0.60:
                            proc_cfg["layer_height"] = f"{_lh_val:.2f}".rstrip("0").rstrip(".")
                            _lh_set = True
                    except ValueError:
                        pass
                _tl = (top_shell_layers or "").strip()
                if _tl.isdigit():
                    proc_cfg["top_shell_layers"] = str(max(0, min(50, int(_tl))))
                    proc_cfg["top_shell_thickness"] = "0"
                _bl = (bottom_shell_layers or "").strip()
                if _bl.isdigit():
                    proc_cfg["bottom_shell_layers"] = str(max(0, min(50, int(_bl))))
                    proc_cfg["bottom_shell_thickness"] = "0"
                _fls_raw = (first_layer_speed or "").strip().replace(",", ".")
                if _fls_raw:
                    try:
                        _fls_val = float(_fls_raw)
                        if 5.0 <= _fls_val <= 150.0:
                            _fls_str = f"{_fls_val:.1f}".rstrip("0").rstrip(".")
                            proc_cfg["initial_layer_speed"] = _fls_str
                            proc_cfg["initial_layer_infill_speed"] = _fls_str
                    except ValueError:
                        pass
                _ts_raw = (travel_speed or "").strip().replace(",", ".")
                if _ts_raw:
                    try:
                        _ts_val = float(_ts_raw)
                        if 20.0 <= _ts_val <= 1000.0:
                            proc_cfg["travel_speed"] = f"{_ts_val:.1f}".rstrip("0").rstrip(".")
                    except ValueError:
                        pass
                _ta_raw = (travel_acceleration or "").strip()
                if _ta_raw.isdigit():
                    _ta_val = int(_ta_raw)
                    if 100 <= _ta_val <= 50000:
                        proc_cfg["travel_acceleration"] = str(_ta_val)
                if disable_reduce_infill_retraction:
                    proc_cfg["reduce_infill_retraction"] = "0"
                _lw_raw = (line_width or "").strip().replace(",", ".")
                if _lw_raw:
                    try:
                        _lw_val = float(_lw_raw)
                        if 0.20 <= _lw_val <= 1.20:
                            _lw_s = f"{_lw_val:.2f}".rstrip("0").rstrip(".")
                            for _lwk in (
                                "line_width",
                                "outer_wall_line_width",
                                "inner_wall_line_width",
                                "sparse_infill_line_width",
                                "internal_solid_infill_line_width",
                            ):
                                proc_cfg[_lwk] = _lw_s
                    except ValueError:
                        pass
                _ows_raw = (outer_wall_speed or "").strip().replace(",", ".")
                if _ows_raw:
                    try:
                        _ows_val = float(_ows_raw)
                        if 10.0 <= _ows_val <= 500.0:
                            proc_cfg["outer_wall_speed"] = f"{_ows_val:.1f}".rstrip("0").rstrip(".")
                    except ValueError:
                        pass
                _seam = (seam_position or "").strip().lower()
                if _seam in {"aligned", "back", "nearest", "random"}:
                    proc_cfg["seam_position"] = _seam
                _efc_raw = (elefant_foot_compensation or "").strip().replace(",", ".")
                if _efc_raw:
                    try:
                        _efc_val = float(_efc_raw)
                        if 0.0 <= _efc_val <= 1.0:
                            proc_cfg["elefant_foot_compensation"] = f"{_efc_val:.2f}".rstrip("0").rstrip(".")
                    except ValueError:
                        pass
                if variable_layer_height and not _lh_set and "layer_height" in proc_cfg:
                    proc_cfg.setdefault("adaptive_layer_height", "1")
                proc_cfg.setdefault("curr_bed_type", bed_type)
                eff_proc_path = os.path.join(workdir, "process_override.json")
                pathlib.Path(eff_proc_path).write_text(json.dumps(proc_cfg, sort_keys=True), encoding="utf-8")
                _bt_val = None
                _bt_raw = (bed_temp or "").strip().replace(",", ".")
                if _bt_raw:
                    try:
                        _tmp_bt = int(round(float(_bt_raw)))
                        if 0 <= _tmp_bt <= 120:
                            _bt_val = _tmp_bt
                    except ValueError:
                        pass
                _nt_val = None
                _nt_raw = (nozzle_temp or "").strip().replace(",", ".")
                if _nt_raw:
                    try:
                        _tmp_nt = int(round(float(_nt_raw)))
                        if 150 <= _tmp_nt <= 350:
                            _nt_val = _tmp_nt
                    except ValueError:
                        pass
                _nc_val = None
                _nc_raw = (no_cooling_first_layers or "").strip()
                if _nc_raw.isdigit():
                    _tmp_nc = int(_nc_raw)
                    if 0 <= _tmp_nc <= 10:
                        _nc_val = _tmp_nc
                _fs_val = None
                _fs_raw = (fan_speed or "").strip().rstrip("%").strip()
                if _fs_raw.isdigit():
                    _tmp_fs = int(_fs_raw)
                    if 0 <= _tmp_fs <= 100:
                        _fs_val = _tmp_fs
                _ofs_val = None
                _ofs_raw = (overhang_fan_speed or "").strip().rstrip("%").strip()
                if _ofs_raw.isdigit():
                    _tmp_ofs = int(_ofs_raw)
                    if 0 <= _tmp_ofs <= 100:
                        _ofs_val = _tmp_ofs

                _has_fil_overrides = any(x is not None for x in (_bt_val, _nt_val, _nc_val, _fs_val, _ofs_val)) or bool(_zh_s) or bool(_zht_val)

                def _materialize_filament_json(src_path: pathlib.Path, out_name: str) -> str:
                    if not _has_fil_overrides:
                        return str(src_path)
                    try:
                        fil_cfg = json.loads(pathlib.Path(src_path).read_text(encoding="utf-8"))
                        def _set_fil_arr(key: str, val_s: str):
                            _cur = fil_cfg.get(key)
                            fil_cfg[key] = [val_s] * max(1, len(_cur)) if isinstance(_cur, list) else [val_s]
                        if _bt_val is not None:
                            _bt_s = str(_bt_val)
                            _bed_keys = [
                                "textured_plate_temp", "textured_plate_temp_initial_layer",
                                "hot_plate_temp", "hot_plate_temp_initial_layer",
                                "cool_plate_temp", "cool_plate_temp_initial_layer",
                                "eng_plate_temp", "eng_plate_temp_initial_layer",
                            ]
                            for _bk in ("supertack_plate_temp", "supertack_plate_temp_initial_layer"):
                                if _bk in fil_cfg:
                                    _bed_keys.append(_bk)
                            for _bk in _bed_keys:
                                _set_fil_arr(_bk, _bt_s)
                        if _nt_val is not None:
                            _nt_s = str(_nt_val)
                            _set_fil_arr("nozzle_temperature", _nt_s)
                            _set_fil_arr("nozzle_temperature_initial_layer", _nt_s)
                        if _nc_val is not None:
                            _set_fil_arr("close_fan_the_first_x_layers", str(_nc_val))
                        if _fs_val is not None:
                            _fs_s = str(_fs_val)
                            _set_fil_arr("fan_min_speed", _fs_s)
                            _set_fil_arr("fan_max_speed", _fs_s)
                        if _ofs_val is not None:
                            _set_fil_arr("overhang_fan_speed", str(_ofs_val))
                        if _zh_s:
                            _set_fil_arr("filament_z_hop", _zh_s)
                        if _zht_val:
                            _set_fil_arr("filament_z_hop_types", _zht_val)
                        out_p = os.path.join(workdir, out_name)
                        pathlib.Path(out_p).write_text(json.dumps(fil_cfg, sort_keys=True), encoding="utf-8")
                        return out_p
                    except Exception:
                        return str(src_path)

                eff_fil_path = _materialize_filament_json(fil_path, "filament_override.json")
                filaments_arg = eff_fil_path
                if use_3mf_bundle and (bundle_meta.get("multi_slot") or any(s > 0 for s in (bundle_meta.get("used_slots") or []))):
                    _slots_map = fetch_slots_info() or {}
                    _slot_explicit_fil: dict[int, str] = {}
                    for _be in bundle_entries:
                        if _be.get("filament"):
                            _slot_explicit_fil[int(_be["slot"])] = str(_be["filament"])
                    _slot_fil_paths = []
                    for _si in range(4):
                        _cand = None
                        if _si in _slot_explicit_fil:
                            _cand = _resolve_filament_path(_slot_explicit_fil[_si])
                        elif _si == slot:
                            _cand = fil_path
                        else:
                            _sp_prof = (_slots_map.get(_si) or {}).get("orca_profile") or ""
                            if _sp_prof:
                                _cand = _resolve_filament_path(_sp_prof)
                        if _cand is None:
                            _cand = fil_path
                        _slot_fil_paths.append(_materialize_filament_json(_cand, f"filament_slot{_si}.json"))
                    filaments_arg = ";".join(_slot_fil_paths)

                base_cmd = cmd + [
                    "--slice", "0",
                    "--load-settings", f"{eff_machine_path};{eff_proc_path}",
                    "--load-filaments", filaments_arg,
                ]

                def _run_orca(inp_list, target_dir):
                    os.makedirs(target_dir, exist_ok=True)
                    run_cmd = base_cmd + ["--outputdir", target_dir] + inp_list
                    return _exec_orca_streaming(run_cmd, task_id=task_id, capture_output=True, text=True, cwd=(ORCA_CONFIG_DIR if (os.path.isdir(ORCA_CONFIG_DIR) and os.access(ORCA_CONFIG_DIR, os.R_OK | os.X_OK)) else workdir)), run_cmd

                _slice_settings_snapshot = {
                    "process": os.path.basename(process),
                    "filament": filament,
                    "slot": slot,
                    "auto_orient": bool(auto_orient),
                    "auto_arrange": bool(auto_arrange),
                    "enable_support": bool(enable_support),
                    "support_on_build_plate_only": bool(support_on_build_plate_only),
                    "variable_layer_height": bool(variable_layer_height),
                    "wall_loops": wall_loops,
                    "wall_generator": wall_generator,
                    "infill_density": infill_density,
                    "infill_pattern": infill_pattern,
                    "layer_height": layer_height,
                    "top_shell_layers": top_shell_layers,
                    "bottom_shell_layers": bottom_shell_layers,
                    "brim_mode": brim_mode,
                    "brim_width": float(brim_width),
                    "brim_object_gap": brim_object_gap,
                    "first_layer_speed": first_layer_speed,
                    "bed_temp": bed_temp,
                    "z_hop": z_hop,
                    "z_hop_type": z_hop_type,
                    "no_cooling_first_layers": no_cooling_first_layers,
                    "travel_speed": travel_speed,
                    "travel_acceleration": travel_acceleration,
                    "disable_reduce_infill_retraction": bool(disable_reduce_infill_retraction),
                    "support_top_z_distance": support_top_z_distance,
                    "support_threshold_angle": support_threshold_angle,
                    "line_width": line_width,
                    "outer_wall_speed": outer_wall_speed,
                    "nozzle_temp": nozzle_temp,
                    "fan_speed": fan_speed,
                    "overhang_fan_speed": overhang_fan_speed,
                    "print_sequence": print_sequence,
                    "seam_position": seam_position,
                    "support_type": support_type,
                    "support_interface_spacing": support_interface_spacing,
                    "elefant_foot_compensation": elefant_foot_compensation,
                }
                _extra_fil_paths = [
                    pathlib.Path(p.strip()) for p in filaments_arg.split(";") if p.strip()
                ]
                _pre_cache_key = _compute_pre_slice_cache_key(
                    safe_name=safe_name,
                    slot=slot,
                    copies=copies,
                    settings_dict=_slice_settings_snapshot,
                    recipe_items=recipe_items,
                    machine_path=pathlib.Path(MACHINE_PROFILE),
                    proc_path=proc_path,
                    fil_path=fil_path,
                    extra_fil_paths=_extra_fil_paths,
                )
                _slice_cache_key = _compute_slice_cache_key(workdir, base_cmd, slice_inputs, slot, copies, safe_name)
                _cached_res = _get_cached_slice(_pre_cache_key) or _get_cached_slice(_slice_cache_key)
                if _cached_res is not None:
                    print(f"[SLICE_CACHE_HIT] key={_slice_cache_key} job={_cached_res.get('job_id')}", flush=True)
                    return _cached_res
                res, last_cmd = _run_orca(slice_inputs, out_dir)
                gcode_paths = []
                if res.returncode == 0:
                    gcode_paths = [
                        pathlib.Path(out_dir) / f
                        for f in sorted([f for f in os.listdir(out_dir) if f.endswith(".gcode")], key=_nat_key)
                    ]
                elif len(slice_inputs) > 1:
                    print(f"[SLICE_FALLBACK] rc={res.returncode} — dzielenie na osobne stoły ({len(input_groups)} grup)", flush=True)
                    batches = slice_groups if len(slice_groups) > 1 else [[x] for x in slice_inputs]
                    for b_idx, batch in enumerate(batches, 1):
                        sub_dir = os.path.join(out_dir, f"batch_{b_idx}")
                        sub_res, last_cmd = _run_orca(batch, sub_dir)
                        if sub_res.returncode != 0 and len(batch) > 1:
                            for s_idx, single in enumerate(batch, 1):
                                s_dir = os.path.join(out_dir, f"batch_{b_idx}_{s_idx}")
                                s_res, last_cmd = _run_orca([single], s_dir)
                                if s_res.returncode != 0:
                                    full_out = ((s_res.stderr or "") + "\n" + (s_res.stdout or "")).strip()
                                    print(f"[SLICE_ERROR] rc={s_res.returncode} cmd={last_cmd}\n{full_out[-2000:]}", flush=True)
                                    return JSONResponse({"status": "slice_error", "stderr": full_out[-1500:]}, status_code=500)
                                gcode_paths.extend([
                                    pathlib.Path(s_dir) / f
                                    for f in sorted([f for f in os.listdir(s_dir) if f.endswith(".gcode")], key=_nat_key)
                                ])
                        elif sub_res.returncode != 0:
                            full_out = ((sub_res.stderr or "") + "\n" + (sub_res.stdout or "")).strip()
                            print(f"[SLICE_ERROR] rc={sub_res.returncode} cmd={last_cmd}\n{full_out[-2000:]}", flush=True)
                            return JSONResponse({"status": "slice_error", "stderr": full_out[-1500:]}, status_code=500)
                        else:
                            gcode_paths.extend([
                                pathlib.Path(sub_dir) / f
                                for f in sorted([f for f in os.listdir(sub_dir) if f.endswith(".gcode")], key=_nat_key)
                            ])
                else:
                    if not use_3mf_bundle and res.returncode == 232 and len(slice_inputs) == 1 and str(slice_inputs[0]).lower().endswith(".3mf"):
                        clean_3mf = str(all_inputs[0])[:-4] + "_clean.3mf"
                        print("[SLICE_FALLBACK] rc=232 — usuwanie Metadata/ z 3MF i ponawianie cięcia", flush=True)
                        try:
                            with zipfile.ZipFile(all_inputs[0], "r") as zin, zipfile.ZipFile(clean_3mf, "w", zipfile.ZIP_DEFLATED) as zout:
                                for item in zin.infolist():
                                    if item.filename.startswith("Metadata/"):
                                        continue
                                    zout.writestr(item, zin.read(item.filename))
                            res, last_cmd = _run_orca([clean_3mf], out_dir)
                        except Exception as e:
                            print(f"[SLICE_FALLBACK_ERR] {e}", flush=True)
                    if res.returncode == 0:
                        gcode_paths = [
                            pathlib.Path(out_dir) / f
                            for f in sorted([f for f in os.listdir(out_dir) if f.endswith(".gcode")], key=_nat_key)
                        ]
                    else:
                        full_out = ((res.stderr or "") + "\n" + (res.stdout or "")).strip()
                        print(f"[SLICE_ERROR] rc={res.returncode} cmd={last_cmd}\n{full_out[-2000:]}", flush=True)
                        hint = _build_slice_hints(
                            res.returncode,
                            full_out,
                            auto_orient=auto_orient,
                            enable_support=enable_support,
                            has_3mf=any(str(x).lower().endswith(".3mf") for x in all_inputs),
                        )
                        return JSONResponse({"status": "slice_error", "stderr": (full_out[-1500:] + hint).strip()}, status_code=500)

                if not gcode_paths:
                    return JSONResponse({"status": "no_gcode_generated"}, status_code=500)

                job_id = uuid.uuid4().hex[:12]
                ts = time.strftime("%Y%m%d_%H%M%S")
                job_dir = JOBS_DIR / job_id
                job_dir.mkdir(parents=True, exist_ok=True)
                suffix = f"_x{copies}" if copies > 1 else ""
                plates = []
                gcodes = gcode_paths
                for idx, src_gcode in enumerate(gcode_paths, 1):
                    plate_suffix = f"_plate{idx}" if len(gcodes) > 1 else ""
                    upload_name = f"{pathlib.Path(safe_name).stem}{suffix}{plate_suffix}_{ts}_{job_id[:4]}.gcode"
                    gcode = src_gcode.read_text(encoding="utf-8", errors="ignore")
                    _is_multi_slot_job = bool(use_3mf_bundle and bundle_meta.get("multi_slot"))
                    _eff_single_slot = (bundle_meta.get("used_slots") or [slot])[0] if use_3mf_bundle else slot
                    if not _is_multi_slot_job:
                        gcode = re.sub(r"EXTRUDER=\d+\b", f"EXTRUDER={_eff_single_slot}", gcode)
                        gcode = re.sub(r"(?m)^T\d+(?=\s*(?:;.*)?$)", f"T{_eff_single_slot}", gcode)
                        src_gcode.write_text(gcode, encoding="utf-8")
                    saved_gcode = job_dir / upload_name
                    shutil.move(str(src_gcode), str(saved_gcode))
                    est_time, est_weight = parse_gcode_stats(saved_gcode)
                    plate_plan = parse_gcode_plate_plan(gcode, default_slot=_eff_single_slot)
                    if use_3mf_bundle and bundle_meta.get("clearance_warnings"):
                        plate_plan["clearance_warnings"] = bundle_meta["clearance_warnings"]
                    else:
                        plate_plan["clearance_warnings"] = []
                    temps = _parse_gcode_temps(gcode, slot=plate_plan.get("first_tool", _eff_single_slot))
                    plates.append({
                        "index": idx,
                        "file": upload_name,
                        "est_time": est_time,
                        "est_weight": est_weight,
                        "temps": temps,
                        "size_mb": round(saved_gcode.stat().st_size / (1024 * 1024), 1),
                        "gcode_url": f"/gcode/{job_id}?plate={idx}",
                        "plate_plan": plate_plan,
                        "multi_slot": bool(plate_plan.get("multi_slot")),
                        "used_slots": plate_plan.get("used_slots") or [_eff_single_slot],
                        "tool_changes": int(plate_plan.get("tool_changes") or 0),
                        "print_sequence": plate_plan.get("print_sequence") or "by_layer",
                    })

                _base_slice_result = {
                    "status": "ok",
                    "job_id": job_id,
                    "file": plates[0]["file"],
                    "slot": slot + 1,
                    "est_time": plates[0]["est_time"],
                    "est_weight": plates[0]["est_weight"],
                    "gcode_url": plates[0]["gcode_url"],
                    "plates": plates,
                }

                project_id = None
                try:
                    project_id = save_project_recipe(
                        name=pathlib.Path(safe_name).stem,
                        settings=_slice_settings_snapshot,
                        items=recipe_items,
                        job_id=job_id,
                        slice_result=_base_slice_result,
                        slice_cache_key=_slice_cache_key,
                    )
                    if project_id:
                        for _pl in plates:
                            if _pl.get("file"):
                                link_gcode_project(_pl["file"], project_id)
                except Exception as _pe:
                    print(f"[PROJECT_SAVE_WARN] {_pe}", flush=True)

                _slice_payload = dict(_base_slice_result, project_id=project_id)
                _save_cached_slice(_slice_cache_key, _slice_payload)
                _save_cached_slice(_pre_cache_key, _slice_payload)
                return _slice_payload
            finally:
                shutil.rmtree(workdir, ignore_errors=True)

        if not async_mode:
            bg_started = True
            return _run_slice_pipeline()

        task_id = uuid.uuid4().hex[:12]
        _write_slice_status(task_id, {"task_id": task_id, "running": True, "done": False, "status_code": 200, "result": None})

        def _bg_worker():
            t0 = time.monotonic()
            try:
                out = _run_slice_pipeline(task_id)
                if isinstance(out, JSONResponse):
                    sc = out.status_code
                    payload = json.loads(out.body.decode("utf-8"))
                else:
                    sc = 200
                    payload = out
                _write_slice_status(task_id, {"task_id": task_id, "running": False, "done": True, "status_code": sc, "result": payload})
                _notify_slice_outcome(safe_name, sc, payload, time.monotonic() - t0)
            except Exception as exc:
                err_payload = {"status": "slice_error", "stderr": str(exc)}
                _write_slice_status(task_id, {"task_id": task_id, "running": False, "done": True, "status_code": 500, "result": err_payload})
                _notify_slice_outcome(safe_name, 500, err_payload, time.monotonic() - t0)

        bg_started = True
        _slice_threading.Thread(target=_bg_worker, daemon=True).start()
        return {"status": "started", "task_id": task_id}
    finally:
        if not bg_started:
            shutil.rmtree(workdir, ignore_errors=True)

@router.get("/gcode/{job_id}")
def get_gcode(job_id: str, plate: int = 1):
    if not re.fullmatch(r"[0-9a-f]{12}", job_id):
        return JSONResponse({"status": "invalid_job"}, status_code=400)
    job_dir = JOBS_DIR / job_id
    files = sorted(job_dir.glob("*.gcode"), key=lambda x: _nat_key(x.name)) if job_dir.is_dir() else []
    if not files:
        return JSONResponse({"status": "not_found"}, status_code=404)
    idx = max(0, min(plate - 1, len(files) - 1))
    return FileResponse(files[idx], media_type="text/plain; charset=utf-8")

@router.post("/upload-gcode")
async def upload_gcode_direct(
    file: UploadFile = File(...),
    slot: int = Form(0),
):
    cleanup_old_jobs()
    orig_name = os.path.basename((file.filename or "").strip())
    if not orig_name or not orig_name.lower().endswith(".gcode"):
        return JSONResponse(
            {"status": "invalid_gcode", "stderr": "Wymagany jest plik z rozszerzeniem .gcode."},
            status_code=400,
        )

    raw_bytes = await file.read()
    if not raw_bytes:
        return JSONResponse({"status": "empty_gcode", "stderr": "Plik .gcode jest pusty."}, status_code=400)

    job_id = uuid.uuid4().hex[:12]
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    safe_stem = re.sub(r"[^a-zA-Z0-9._-]+", "_", pathlib.Path(orig_name).stem).strip("._") or "uploaded"
    upload_name = f"{safe_stem}.gcode"
    saved_gcode = job_dir / upload_name
    saved_gcode.write_bytes(raw_bytes)

    gcode_text = raw_bytes.decode("utf-8", errors="ignore")
    hdr = _parse_gcode_header_meta(gcode_text)
    eff_slot = hdr["detected_slot"] if hdr["detected_slot"] is not None else slot
    est_time, est_weight = parse_gcode_stats(saved_gcode)
    temps = _parse_gcode_temps(gcode_text, slot=eff_slot)
    size_mb = round(saved_gcode.stat().st_size / (1024 * 1024), 1)

    plate = {
        "index": 1,
        "file": upload_name,
        "est_time": est_time,
        "est_weight": est_weight,
        "temps": temps,
        "size_mb": size_mb,
        "gcode_url": f"/gcode/{job_id}?plate=1",
    }
    return {
        "status": "ok",
        "uploaded_gcode": True,
        "job_id": job_id,
        "project_id": None,
        "file": upload_name,
        "size_mb": size_mb,
        "est_time": est_time,
        "est_weight": est_weight,
        "gcode_url": plate["gcode_url"],
        "filament_label": hdr["filament_label"],
        "process_label": hdr["process_label"],
        "printer_model": hdr["printer_model"],
        "printer_warning": hdr["printer_warning"],
        "detected_slot": hdr["detected_slot"],
        "plates": [plate],
    }
