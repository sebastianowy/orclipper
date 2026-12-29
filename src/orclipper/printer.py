import time
import configparser
import os
import posixpath
import re
import shutil
from urllib.parse import quote

import requests
from fastapi import APIRouter, Form, Query
from fastapi.responses import JSONResponse, Response

from .config import JOBS_DIR, MOONRAKER_URL, SPOOLMAN_URL
from .jobs import _nat_key
from .profiles import fetch_slots_info

router = APIRouter()

_QIDI_CATALOG_LOADED = False

QIDI_MATERIAL_IDS = {
    "PLA": 7,
    "PLA+": 7,
    "PLA MATTE": 2,
    "PLA SILK": 4,
    "PLA-CF": 5,
    "PLA-WOOD": 6,
    "PLA-S": 10,
    "ABS": 11,
    "ABS-GF": 12,
    "ASA": 18,
    "ASA-AERO": 19,
    "ASA-CF": 20,
    "PC": 23,
    "ULTRAPA": 24,
    "PA-CF": 25,
    "ULTRAPA-CF25": 26,
    "PA12-CF": 27,
    "PAHT-CF": 30,
    "PAHT-GF": 31,
    "PAHT-S": 32,
    "PA-S": 33,
    "PC-ABS-FR": 34,
    "PC/ABS-FR": 34,
    "TPEE": 35,
    "PEBA": 36,
    "PET-CF": 37,
    "PET-GF": 38,
    "PETG": 39,
    "PETG-CF": 42,
    "PETG-GF": 43,
    "PPS-CF": 44,
    "PPS-GF": 46,
    "PVA": 47,
    "TPU-AERO 64D": 48,
    "TPU-AERO": 49,
    "TPU": 50,
}

QIDI_COLOR_DICT = {
    1: "#FAFAFA", 2: "#060606", 3: "#D9E3ED", 4: "#5CF30F",
    5: "#63E492", 6: "#2850FF", 7: "#FE98FE", 8: "#DFD628",
    9: "#228332", 10: "#99DEFF", 11: "#1714B0", 12: "#CEC0FE",
    13: "#CADE4B", 14: "#1353AB", 15: "#5EA9FD", 16: "#A878FF",
    17: "#FE717A", 18: "#FF362D", 19: "#E2DFCD", 20: "#898F9B",
    21: "#6E3812", 22: "#CAC59F", 23: "#F28636", 24: "#B87F2B",
}

def _nearest_qidi_color_id(hex_color: str) -> int | None:
    import colorsys
    h = (hex_color or "").strip().lstrip("#")
    if len(h) != 6:
        return None
    try:
        r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    except ValueError:
        return None
    _, s, v = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
    is_chromatic = s >= 0.20 and v >= 0.12
    best_id, best_dist = None, float("inf")
    for cid, chex in QIDI_COLOR_DICT.items():
        ch = chex.lstrip("#")
        cr, cg, cb = int(ch[0:2], 16), int(ch[2:4], 16), int(ch[4:6], 16)
        _, cs, _ = colorsys.rgb_to_hsv(cr / 255.0, cg / 255.0, cb / 255.0)
        dist = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2
        if is_chromatic and cs < 0.15:
            dist += 30000
        if dist < best_dist:
            best_dist = dist
            best_id = cid
    return best_id

QIDI_VENDORS = {0: "Generic", 1: "QIDI"}

QIDI_FILA_INFO = {
    1: ("PLA Rapido", "PLA"), 2: ("PLA Matte", "PLA"), 3: ("PLA Metal", "PLA"),
    4: ("PLA Silk", "PLA"), 5: ("PLA-CF", "PLA-CF"), 6: ("PLA-Wood", "PLA"),
    7: ("PLA Basic", "PLA"), 8: ("PLA Matte Basic", "PLA"), 10: ("Support For PLA", "PLA-S"),
    11: ("ABS Rapido", "ABS"), 12: ("ABS-GF", "ABS-GF"), 13: ("ABS-Metal", "ABS"),
    14: ("ABS-Odorless", "ABS"), 18: ("ASA", "ASA"), 19: ("ASA-Aero", "ASA-AERO"),
    20: ("ASA-CF", "ASA-CF"), 23: ("PC", "PC"), 24: ("UltraPA", "UltraPA"),
    25: ("PA-CF", "PA-CF"), 26: ("UltraPA-CF25", "UltraPA-CF25"), 27: ("PA12-CF", "PA12-CF"),
    30: ("PAHT-CF", "PAHT-CF"), 31: ("PAHT-GF", "PAHT-GF"), 32: ("Support For PAHT", "PAHT-S"),
    33: ("Support For PET/PA", "PA-S"), 34: ("PC/ABS-FR", "PC-ABS-FR"), 35: ("TPEE", "TPEE"),
    36: ("PEBA", "PEBA"), 37: ("PET-CF", "PET-CF"), 38: ("PET-GF", "PET-GF"),
    39: ("PETG Basic", "PETG"), 40: ("PETG-Tough", "PETG"), 41: ("PETG Rapido", "PETG"),
    42: ("PETG-CF", "PETG-CF"), 43: ("PETG-GF", "PETG-GF"), 44: ("PPS-CF", "PPS-CF"),
    45: ("PETG Translucent", "PETG"), 46: ("PPS-GF", "PPS-GF"), 47: ("PVA", "PVA"),
    48: ("TPU-AERO 64D", "TPU-AERO 64D"), 49: ("TPU-Aero", "TPU-AERO"), 50: ("TPU 95A-HF", "TPU"),
}

def _ensure_qidi_catalog():
    global _QIDI_CATALOG_LOADED
    if _QIDI_CATALOG_LOADED or not MOONRAKER_URL:
        return
    try:
        r = requests.get(f"{MOONRAKER_URL}/server/files/config/officiall_filas_list.cfg", timeout=3)
        r.raise_for_status()
        cp = configparser.ConfigParser(interpolation=None)
        cp.read_string(r.text)

        if cp.has_section("colordict"):
            for k, v in cp.items("colordict"):
                if k.isdigit() and v.strip():
                    QIDI_COLOR_DICT[int(k)] = v.strip()

        if cp.has_section("vendor_list"):
            for k, v in cp.items("vendor_list"):
                if k.isdigit() and v.strip():
                    QIDI_VENDORS[int(k)] = v.strip()

        for sec in cp.sections():
            if sec.startswith("fila") and sec[4:].isdigit():
                fid = int(sec[4:])
                fname = cp.get(sec, "filament", fallback="").strip()
                ftype = cp.get(sec, "type", fallback="").strip()
                if fname or ftype:
                    QIDI_FILA_INFO[fid] = (fname, ftype)
                    if fname:
                        QIDI_MATERIAL_IDS.setdefault(fname.upper(), fid)
                    if ftype:
                        QIDI_MATERIAL_IDS.setdefault(ftype.upper(), fid)

        _QIDI_CATALOG_LOADED = True
    except Exception:
        pass

def _apply_qidi_box_fallback(slots: dict) -> dict:
    _ensure_qidi_catalog()
    if not MOONRAKER_URL:
        return slots
    missing = [i for i in range(4) if not (slots.get(i) or {}).get("spool_id")]
    if not missing:
        return slots
    try:
        r = requests.get(f"{MOONRAKER_URL}/printer/objects/query?save_variables", timeout=3)
        r.raise_for_status()
        sv = r.json().get("result", {}).get("status", {}).get("save_variables", {}).get("variables", {}) or {}
    except Exception:
        return slots

    for i in missing:
        fil_id = sv.get(f"filament_slot{i}")
        col_id = sv.get(f"color_slot{i}")
        ven_id = sv.get(f"vendor_slot{i}")
        if fil_id is None and col_id is None:
            continue
        fila_name, mat_type = QIDI_FILA_INFO.get(int(fil_id), ("", "")) if fil_id is not None else ("", "")
        vendor_name = QIDI_VENDORS.get(int(ven_id), "") if ven_id is not None else ""
        color_hex = QIDI_COLOR_DICT.get(int(col_id), "") if col_id is not None else ""
        label_name = " ".join(x for x in [vendor_name, fila_name] if x).strip()
        if not label_name and not mat_type:
            continue
        entry = slots.get(i) or {}
        entry.update({
            "name": label_name or mat_type,
            "material": mat_type,
            "color": color_hex,
            "label": f"Slot {i + 1} (T{i}) — {label_name or mat_type}" + (f" ({mat_type})" if mat_type and mat_type not in label_name else ""),
        })
        slots[i] = entry
    return slots

def _get_moonraker_active_spool_id():
    if not MOONRAKER_URL:
        return None
    try:
        r = requests.get(f"{MOONRAKER_URL}/server/spoolman/spool_id", timeout=3)
        r.raise_for_status()
        return r.json().get("result", {}).get("spool_id")
    except Exception:
        return None

def _get_spool_extruder_temp(spool_id: int, default_temp: int) -> int:
    if not SPOOLMAN_URL or spool_id is None:
        return default_temp
    try:
        r = requests.get(f"{SPOOLMAN_URL}/api/v1/spool/{int(spool_id)}", timeout=3)
        r.raise_for_status()
        temp = (r.json().get("filament") or {}).get("settings_extruder_temp")
        return int(temp) if temp else default_temp
    except Exception:
        return default_temp

# --- Zadania w tle: start wydruku (/upload i /api/printer/gcodes/print) ---
import threading as _print_threading
import uuid as _print_uuid

_PRINT_TASK_LOCK = _print_threading.Lock()
_PRINT_TASK: dict = {
    "task_id": None,
    "running": False,
    "done": True,
    "phase": "idle",
    "file": None,
    "error": None,
    "result": None,
}


def _extract_moonraker_err(resp) -> str:
    detail = (resp.text or "").strip()
    try:
        j = resp.json()
        detail = (j.get("error") or {}).get("message") or j.get("detail") or detail
    except Exception:
        pass
    return f"HTTP {resp.status_code}: {detail[:300]}" if detail else f"HTTP {resp.status_code}"


def _set_print_phase(task_id: str, phase: str) -> None:
    with _PRINT_TASK_LOCK:
        if _PRINT_TASK.get("task_id") == task_id:
            _PRINT_TASK["phase"] = phase


def _finish_print_task(task_id: str, result: dict | None = None, error: str | None = None) -> None:
    err_file = None
    with _PRINT_TASK_LOCK:
        if _PRINT_TASK.get("task_id") == task_id:
            _PRINT_TASK["running"] = False
            _PRINT_TASK["done"] = True
            _PRINT_TASK["phase"] = "error" if error else "done"
            _PRINT_TASK["error"] = error
            _PRINT_TASK["result"] = result
            if error:
                err_file = str(_PRINT_TASK.get("file") or "").strip() or "G-code"
    if error and err_file is not None:
        try:
            from .notifications import send_push_event_async

            clean_err = " ".join(str(error).split())[:160]
            detail = f" — {clean_err}" if clean_err else ""
            send_push_event_async(
                "print_start_error",
                tag="orclipper-print-start-error",
                file=os.path.basename(err_file) or err_file,
                detail=detail,
            )
        except Exception:
            pass


def _is_box_task_running() -> bool:
    lock = globals().get("_BOX_TASK_LOCK")
    task = globals().get("_BOX_TASK")
    if lock is None or task is None:
        return False
    with lock:
        return bool(task.get("running"))


@router.get("/api/printer/print/status")
def api_printer_print_status(task_id: str | None = None):
    with _PRINT_TASK_LOCK:
        st = dict(_PRINT_TASK)
    if task_id and st.get("task_id") and st["task_id"] != task_id:
        return {
            "task_id": task_id,
            "running": False,
            "done": True,
            "phase": "done",
            "file": None,
            "error": None,
            "result": None,
        }
    return st


def _run_upload_print_bg(
    task_id: str,
    gcode_path,
    job_dir,
    uploaded_name: str,
    slot: int | None,
    active_spool_id: int | None,
    slot_info: dict,
    used_slots: list[int] | None = None,
) -> None:
    try:
        if used_slots and len(used_slots) > 1 and MOONRAKER_URL:
            try:
                all_slots_info = fetch_slots_info() or {}
                sync_lines = []
                for _us in used_slots:
                    _si = all_slots_info.get(int(_us)) or {}
                    _usid = _si.get("spool_id")
                    _snum = int(_us) + 1
                    if _usid is not None:
                        sync_lines.append(f"SAVE_VARIABLE VARIABLE=box1_slot{_snum}__spool_id VALUE={int(_usid)}")
                        sync_lines.append(f"SET_GCODE_VARIABLE MACRO=BOX1_SLOT{_snum} VARIABLE=spool_id VALUE={int(_usid)}")
                    _mid = QIDI_MATERIAL_IDS.get((_si.get("material") or "").upper())
                    if _mid is not None:
                        sync_lines.append(f"SAVE_VARIABLE VARIABLE=filament_slot{int(_us)} VALUE={_mid}")
                    _cid = _nearest_qidi_color_id(_si.get("color") or "")
                    if _cid is not None:
                        sync_lines.append(f"SAVE_VARIABLE VARIABLE=color_slot{int(_us)} VALUE={_cid}")
                if sync_lines:
                    requests.post(
                        f"{MOONRAKER_URL}/printer/gcode/script",
                        json={"script": "\n".join(sync_lines)},
                        timeout=15,
                    ).raise_for_status()
            except Exception:
                pass

        if slot is not None and active_spool_id is not None and MOONRAKER_URL:
            old_spool_id = _get_moonraker_active_spool_id()
            if old_spool_id != active_spool_id:
                _set_print_phase(task_id, "switching_filament")
                old_temp = _get_spool_extruder_temp(old_spool_id, default_temp=240)
                new_temp = int(slot_info.get("extruder_temp") or _get_spool_extruder_temp(active_spool_id, default_temp=220))
                slot_num = int(slot) + 1
                gcode_lines = [
                    f"SAVE_VARIABLE VARIABLE=box1_slot{slot_num}__spool_id VALUE={int(active_spool_id)}",
                    f"SET_GCODE_VARIABLE MACRO=BOX1_SLOT{slot_num} VARIABLE=spool_id VALUE={int(active_spool_id)}",
                ]
                mat_id = QIDI_MATERIAL_IDS.get((slot_info.get("material") or "").upper())
                if mat_id is not None:
                    gcode_lines.append(f"SAVE_VARIABLE VARIABLE=filament_slot{int(slot)} VALUE={mat_id}")
                color_id = _nearest_qidi_color_id(slot_info.get("color") or "")
                if color_id is not None:
                    gcode_lines.append(f"SAVE_VARIABLE VARIABLE=color_slot{int(slot)} VALUE={color_id}")
                gcode_lines.extend([
                    f"M109 S{old_temp}",
                    f"T{int(slot)}",
                    f"M109 S{new_temp}",
                ])
                try:
                    requests.post(
                        f"{MOONRAKER_URL}/printer/gcode/script",
                        json={"script": "\n".join(gcode_lines)},
                        timeout=360,
                    ).raise_for_status()
                except Exception:
                    pass

        if active_spool_id is not None and MOONRAKER_URL:
            try:
                requests.post(
                    f"{MOONRAKER_URL}/server/spoolman/spool_id",
                    json={"spool_id": int(active_spool_id)},
                    timeout=5,
                ).raise_for_status()
            except Exception:
                pass

        _set_print_phase(task_id, "uploading")
        with open(gcode_path, "rb") as f:
            r = requests.post(
                f"{MOONRAKER_URL}/server/files/upload",
                files={"file": (uploaded_name, f)},
                data={"print": "true"},
                timeout=120,
            )
        if not r.ok:
            raise RuntimeError(_extract_moonraker_err(r))

        try:
            gcode_path.unlink(missing_ok=True)
            if not any(job_dir.glob("*.gcode")):
                shutil.rmtree(job_dir, ignore_errors=True)
        except Exception:
            pass

        _finish_print_task(task_id, result={"status": "ok", "file": uploaded_name, "printing": True})
    except Exception as e:
        _finish_print_task(task_id, error=str(e))


@router.post("/upload")
def upload_gcode(
    job_id: str = Form(...),
    start_print: bool = Form(False),
    plate: int = Form(1),
    filename: str = Form(""),
    slot: int | None = Form(None),
    spool_id: int | None = Form(None),
    project_id: str = Form(""),
):
    if not re.fullmatch(r"[0-9a-f]{12}", job_id):
        return JSONResponse({"status": "invalid_job"}, status_code=400)
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    job_dir = JOBS_DIR / job_id
    files = sorted(job_dir.glob("*.gcode"), key=lambda x: _nat_key(x.name)) if job_dir.is_dir() else []
    if not files:
        return JSONResponse({"status": "job_expired"}, status_code=404)

    gcode_path = None
    if filename:
        cand = job_dir / os.path.basename(filename)
        if cand.is_file():
            gcode_path = cand
    if gcode_path is None:
        idx = max(0, min(plate - 1, len(files) - 1))
        gcode_path = files[idx]

    detected_used_slots: list[int] = []
    detected_first_slot: int | None = None
    try:
        raw_gc = gcode_path.read_text(encoding="utf-8", errors="ignore")
        _tc_set: set[int] = set()
        _m_ext = re.search(r"\bEXTRUDER=(\d+)\b", raw_gc[:25000])
        if _m_ext:
            detected_first_slot = max(0, min(3, int(_m_ext.group(1))))
            _tc_set.add(detected_first_slot)
        for _mt in re.finditer(r"(?m)^T([0-3])(?=\s*(?:;.*)?$)", raw_gc):
            _tc_set.add(int(_mt.group(1)))
        for _mtc in re.finditer(r"TOOL_CHANGE_START\s+F=([0-3])\s+T=([0-3])", raw_gc):
            _tc_set.add(int(_mtc.group(1)))
            _tc_set.add(int(_mtc.group(2)))
        detected_used_slots = sorted(_tc_set)
        is_multi_slot_gc = len(detected_used_slots) > 1
        if not is_multi_slot_gc and slot is not None and 0 <= int(slot) < 4:
            patched_gc = re.sub(r"EXTRUDER=\d+\b", f"EXTRUDER={int(slot)}", raw_gc)
            patched_gc = re.sub(r"(?m)^T\d+(?=\s*(?:;.*)?$)", f"T{int(slot)}", patched_gc)
            if patched_gc != raw_gc:
                gcode_path.write_text(patched_gc, encoding="utf-8")
        elif is_multi_slot_gc:
            slot = detected_first_slot if detected_first_slot is not None else detected_used_slots[0]
    except Exception:
        pass

    slot_info = fetch_slots_info().get(slot, {}) if slot is not None else {}
    active_spool_id = spool_id if spool_id is not None else slot_info.get("spool_id")
    uploaded_name = gcode_path.name
    if project_id.strip():
        from .projects_queue import link_gcode_project
        link_gcode_project(uploaded_name, project_id.strip())

    if start_print:
        if _is_box_task_running():
            return JSONResponse(
                {"status": "busy", "detail": "Trwa już operacja Qidi Boxa — poczekaj na jej zakończenie."},
                status_code=409,
            )
        task_id = _print_uuid.uuid4().hex[:12]
        with _PRINT_TASK_LOCK:
            if _PRINT_TASK.get("running"):
                return JSONResponse(
                    {"status": "busy", "detail": "Trwa już uruchamianie innego wydruku — poczekaj chwilę."},
                    status_code=409,
                )
            _PRINT_TASK.update({
                "task_id": task_id,
                "running": True,
                "done": False,
                "phase": "queued",
                "file": uploaded_name,
                "error": None,
                "result": None,
            })
        _print_threading.Thread(
            target=_run_upload_print_bg,
            args=(task_id, gcode_path, job_dir, uploaded_name, slot, active_spool_id, slot_info, detected_used_slots),
            daemon=True,
        ).start()
        return {"status": "started", "task_id": task_id, "file": uploaded_name, "printing": True}

    if active_spool_id is not None:
        try:
            requests.post(
                f"{MOONRAKER_URL}/server/spoolman/spool_id",
                json={"spool_id": int(active_spool_id)},
                timeout=5,
            ).raise_for_status()
        except Exception:
            pass

    try:
        with open(gcode_path, "rb") as f:
            r = requests.post(
                f"{MOONRAKER_URL}/server/files/upload",
                files={"file": (uploaded_name, f)},
                data={"print": "false"},
                timeout=60,
            )
        if not r.ok:
            return JSONResponse({"status": "error", "detail": _extract_moonraker_err(r)}, status_code=502)
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)

    try:
        gcode_path.unlink(missing_ok=True)
        if not any(job_dir.glob("*.gcode")):
            shutil.rmtree(job_dir, ignore_errors=True)
    except Exception:
        pass
    return {"status": "ok", "file": uploaded_name, "printing": False}

@router.get("/api/slots")
def api_get_slots():
    return {"enabled": bool(SPOOLMAN_URL), "slots": fetch_slots_info()}

@router.post("/api/slots/sync-box")
def api_sync_box():
    _ensure_qidi_catalog()
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    slots = fetch_slots_info()
    conflicts = [info.get("conflict") for info in slots.values() if info and info.get("conflict")]
    if conflicts:
        return JSONResponse({"status": "conflict", "detail": " | ".join(conflicts)}, status_code=409)
    gcode_lines = []
    synced = []
    for i in range(4):
        info = slots.get(i) or {}
        sid = info.get("spool_id")
        if sid is None:
            continue
        slot_num = i + 1
        gcode_lines.append(f"SAVE_VARIABLE VARIABLE=box1_slot{slot_num}__spool_id VALUE={int(sid)}")
        gcode_lines.append(f"SET_GCODE_VARIABLE MACRO=BOX1_SLOT{slot_num} VARIABLE=spool_id VALUE={int(sid)}")
        gcode_lines.append(f"SAVE_VARIABLE VARIABLE=value_t{i} VALUE='\"slot{i}\"'")
        mat_id = QIDI_MATERIAL_IDS.get((info.get("material") or "").upper())
        if mat_id is not None:
            gcode_lines.append(f"SAVE_VARIABLE VARIABLE=filament_slot{i} VALUE={mat_id}")
        color_id = _nearest_qidi_color_id(info.get("color") or "")
        if color_id is not None:
            gcode_lines.append(f"SAVE_VARIABLE VARIABLE=color_slot{i} VALUE={color_id}")
        synced.append(i)

    if not gcode_lines:
        return {"status": "ok", "synced": [], "message": "Brak przypisanych szpul do synchronizacji"}

    try:
        r = requests.post(
            f"{MOONRAKER_URL}/printer/gcode/script",
            json={"script": "\n".join(gcode_lines)},
            timeout=15,
        )
        r.raise_for_status()
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)

    return {"status": "ok", "synced": synced}

@router.post("/api/slots/{slot}")
def api_assign_slot(slot: int, spool_id: int | None = Form(None)):
    if not SPOOLMAN_URL:
        return JSONResponse({"status": "spoolman_not_configured"}, status_code=400)
    if not (0 <= slot < 4):
        return JSONResponse({"status": "invalid_slot"}, status_code=400)
    from .spoolman_client import assign_spool_to_slot
    assign_spool_to_slot(slot, spool_id)
    return {"status": "ok", "slot": slot, "spool_id": spool_id}


_CHAMBER_OBJ: str | None = None
_CHAMBER_CHECKED = False


def _detect_chamber_object() -> str | None:
    global _CHAMBER_OBJ, _CHAMBER_CHECKED
    if _CHAMBER_CHECKED or not MOONRAKER_URL:
        return _CHAMBER_OBJ
    _CHAMBER_CHECKED = True
    try:
        r = requests.get(f"{MOONRAKER_URL}/printer/objects/list", timeout=3)
        r.raise_for_status()
        objs = r.json().get("result", {}).get("objects", []) or []
        for pref in ("heater_generic ", "temperature_sensor ", "temperature_fan "):
            for o in objs:
                if o.startswith(pref) and "chamber" in o.lower():
                    _CHAMBER_OBJ = o
                    return _CHAMBER_OBJ
    except Exception:
        _CHAMBER_CHECKED = False
    return _CHAMBER_OBJ



import threading as _ctrl_threading
import time as _ctrl_time

_PENDING_CTRL_LOCK = _ctrl_threading.Lock()
_PENDING_CTRL: dict = {"action": None, "until": 0.0}
_TERMINAL_STATES = {"cancelled", "standby", "complete", "error"}


def _set_pending_ctrl(action: str | None, ttl: float = 180.0):
    with _PENDING_CTRL_LOCK:
        if action:
            _PENDING_CTRL["action"] = action
            _PENDING_CTRL["until"] = _ctrl_time.monotonic() + ttl
        else:
            _PENDING_CTRL["action"] = None
            _PENDING_CTRL["until"] = 0.0


def _get_pending_ctrl(state: str) -> str | None:
    st = (state or "").lower()
    with _PENDING_CTRL_LOCK:
        act = _PENDING_CTRL.get("action")
        if not act:
            return None
        if _ctrl_time.monotonic() >= float(_PENDING_CTRL.get("until") or 0.0):
            _PENDING_CTRL["action"] = None
            _PENDING_CTRL["until"] = 0.0
            return None
        done = (
            (act == "pause" and (st == "paused" or st in _TERMINAL_STATES))
            or (act == "resume" and (st == "printing" or st in _TERMINAL_STATES))
            or (act == "cancel" and st in _TERMINAL_STATES)
        )
        if done:
            _PENDING_CTRL["action"] = None
            _PENDING_CTRL["until"] = 0.0
            return None
        return act



def _detect_pause_alert() -> dict | None:
    """Scan recent Moonraker gcode_store for QDE_* errors since last start/resume."""
    try:
        r = requests.get(f"{MOONRAKER_URL}/server/gcode_store?count=25", timeout=2)
        if not r.ok:
            return None
        store = r.json().get("result", {}).get("gcode_store") or []
        for item in reversed(store):
            msg = str(item.get("message") or "").strip()
            if not msg:
                continue
            upper = msg.upper()
            if any(tok in upper for tok in ("RESUME", "PRINT_START", "SDCARD_RESET_FILE", "DONE PRINTING FILE")):
                break
            m = re.search(r"Code:(QDE_[0-9_]+)\s*;\s*Message:\s*(.+)", msg)
            if m:
                return {"code": m.group(1), "message": m.group(2).strip()}
    except Exception:
        pass
    return None


@router.get("/api/printer/status")
def api_printer_status():
    if not MOONRAKER_URL:
        return JSONResponse({"enabled": False}, status_code=200)
    try:
        chamber_obj = _detect_chamber_object()
        q = "print_stats&display_status&extruder&heater_bed&gcode_move&filament_switch_sensor%20filament_switch_sensor&box_extras&exclude_object&virtual_sdcard"
        if chamber_obj:
            q += f"&{chamber_obj}"
        r = requests.get(f"{MOONRAKER_URL}/printer/objects/query?{q}", timeout=3)
        r.raise_for_status()
        st = r.json().get("result", {}).get("status", {}) or {}
        ps = st.get("print_stats") or {}
        ds = st.get("display_status") or {}
        vsd = st.get("virtual_sdcard") or {}
        file_pos = vsd.get("file_position")
        file_size = vsd.get("file_size")
        ext = st.get("extruder") or {}
        bed = st.get("heater_bed") or {}
        chamber = None
        if chamber_obj and isinstance(st.get(chamber_obj), dict):
            ch = st[chamber_obj]
            is_heater = chamber_obj.startswith("heater_generic ")
            chamber = {
                "temp": round(ch.get("temperature") or 0, 1),
                "target": round(ch.get("target") or 0, 1) if "target" in ch else None,
                "heater": chamber_obj.split(" ", 1)[1] if is_heater else None,
            }
        gm = st.get("gcode_move") or {}
        homing = gm.get("homing_origin") or [0, 0, 0, 0]
        z_off = round(float(homing[2]), 3) if len(homing) >= 3 else 0.0
        gpos = gm.get("gcode_position") or []
        current_z = round(float(gpos[2]), 3) if len(gpos) >= 3 and gpos[2] is not None else None
        ps_info = ps.get("info") or {}
        cur_layer = ps_info.get("current_layer")
        tot_layer = ps_info.get("total_layer")
        bg_task = None
        with _PRINT_TASK_LOCK:
            if _PRINT_TASK.get("running"):
                bg_task = {
                    "kind": "print",
                    "phase": _PRINT_TASK.get("phase") or "queued",
                    "file": _PRINT_TASK.get("file") or "",
                }
        if bg_task is None:
            with _BOX_TASK_LOCK:
                if _BOX_TASK.get("running"):
                    bg_task = {
                        "kind": "box",
                        "action": _BOX_TASK.get("action") or "",
                        "slot": _BOX_TASK.get("slot"),
                    }
        cur_state = ps.get("state", "standby")
        fs = st.get("filament_switch_sensor filament_switch_sensor") or {}
        bx = st.get("box_extras") or {}
        if "filament_detected" in fs:
            filament_detected = bool(fs.get("filament_detected"))
        elif "e_endstop_state" in bx:
            filament_detected = bool(bx.get("e_endstop_state"))
        else:
            filament_detected = None

        pause_reason = None
        printer_alert = None
        if cur_state == "paused":
            if filament_detected is False:
                pause_reason = "filament"
            printer_alert = _detect_pause_alert()
            if pause_reason is None and printer_alert:
                pause_reason = "alert"

        eo = st.get("exclude_object") or {}
        eo_objects = eo.get("objects") if isinstance(eo.get("objects"), list) else []
        eo_excluded = eo.get("excluded_objects") if isinstance(eo.get("excluded_objects"), list) else []

        return {
            "enabled": True,
            "state": cur_state,
            "exclude_objects_count": len(eo_objects),
            "excluded_objects_count": len(eo_excluded),
            "pending_action": _get_pending_ctrl(cur_state),
            "filament_detected": filament_detected,
            "pause_reason": pause_reason,
            "printer_alert": printer_alert,
            "bg_task": bg_task,
            "z_offset": z_off,
            "filename": ps.get("filename", ""),
            "print_duration": round(ps.get("print_duration") or 0),
            "progress": round((ds.get("progress") or 0) * 100, 1),
            "file_position": int(file_pos) if file_pos is not None else None,
            "file_size": int(file_size) if file_size is not None else None,
            "current_z": current_z,
            "current_layer": int(cur_layer) if cur_layer is not None else None,
            "total_layer": int(tot_layer) if tot_layer is not None else None,
            "extruder": {
                "temp": round(ext.get("temperature") or 0, 1),
                "target": round(ext.get("target") or 0, 1),
            },
            "bed": {
                "temp": round(bed.get("temperature") or 0, 1),
                "target": round(bed.get("target") or 0, 1),
            },
            "chamber": chamber,
        }
    except Exception as e:
        return JSONResponse({"enabled": True, "state": "offline", "detail": str(e)}, status_code=200)


@router.get("/api/printer/exclude-objects")
def api_printer_exclude_objects():
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    try:
        r = requests.get(f"{MOONRAKER_URL}/printer/objects/query?exclude_object&toolhead", timeout=3)
        r.raise_for_status()
        st = r.json().get("result", {}).get("status", {}) or {}
        eo = st.get("exclude_object") or {}
        th = st.get("toolhead") or {}
        return {
            "status": "ok",
            "objects": eo.get("objects") if isinstance(eo.get("objects"), list) else [],
            "excluded_objects": eo.get("excluded_objects") if isinstance(eo.get("excluded_objects"), list) else [],
            "current_object": eo.get("current_object") or None,
            "axis_minimum": th.get("axis_minimum") or [0, 0],
            "axis_maximum": th.get("axis_maximum") or [270, 270],
        }
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.post("/api/printer/exclude-object")
def api_printer_exclude_object(payload: dict):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    name = str((payload or {}).get("name") or "").strip()
    if not name or "\n" in name or "\r" in name or '"' in name:
        return JSONResponse({"status": "invalid_name"}, status_code=400)
    try:
        qr = requests.get(f"{MOONRAKER_URL}/printer/objects/query?exclude_object", timeout=3)
        qr.raise_for_status()
        eo = (qr.json().get("result", {}).get("status", {}) or {}).get("exclude_object") or {}
        valid_names = {
            str(obj.get("name"))
            for obj in (eo.get("objects") or [])
            if isinstance(obj, dict) and obj.get("name")
        }
        if valid_names and name not in valid_names:
            return JSONResponse({"status": "unknown_object", "name": name}, status_code=404)

        cmd = f"EXCLUDE_OBJECT NAME={name}"
        sr = requests.post(
            f"{MOONRAKER_URL}/printer/gcode/script",
            json={"script": cmd},
            timeout=10,
        )
        sr.raise_for_status()
        return {"status": "ok", "excluded": name}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.post("/api/printer/control/{action}")
def api_printer_control(action: str):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    routes = {
        "pause": "/printer/print/pause",
        "resume": "/printer/print/resume",
        "cancel": "/printer/print/cancel",
        "estop": "/printer/emergency_stop",
    }
    ep = routes.get(action)
    if not ep:
        return JSONResponse({"status": "invalid_action"}, status_code=400)
    if action in ("pause", "resume", "cancel"):
        _set_pending_ctrl(action)
    elif action == "estop":
        _set_pending_ctrl(None)
    try:
        timeout = (3, 5) if action == "estop" else (3, 8)
        requests.post(f"{MOONRAKER_URL}{ep}", timeout=timeout).raise_for_status()
        return {"status": "ok", "action": action}
    except requests.exceptions.ReadTimeout:
        if action in ("pause", "resume", "cancel"):
            return JSONResponse({"status": "queued", "action": action}, status_code=202)
        return JSONResponse({"status": "error", "detail": "Moonraker read timeout"}, status_code=502)
    except Exception as e:
        if action in ("pause", "resume", "cancel"):
            _set_pending_ctrl(None)
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.get("/api/spoolman/filaments")
def api_spoolman_filaments():
    if not SPOOLMAN_URL:
        return {"enabled": False, "filaments": []}
    try:
        from .spoolman_client import fetch_filaments
        out = []
        for f in fetch_filaments():
            vendor = (f.get("vendor") or {}).get("name") or ""
            out.append({
                "id": f.get("id"),
                "vendor": vendor,
                "name": f.get("name") or "",
                "material": (f.get("material") or "").upper(),
                "color_hex": (f.get("color_hex") or "").lstrip("#"),
                "weight": f.get("weight"),
                "price": f.get("price"),
            })
        out.sort(key=lambda x: (x["vendor"].lower(), x["material"].lower(), x["name"].lower()))
        return {"enabled": True, "filaments": out}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.post("/api/spoolman/spools")
def api_spoolman_create_spool(
    filament_id: int = Form(...),
    slot: int = Form(...),
    remaining_weight: float | None = Form(None),
    price: float | None = Form(None),
):
    if not SPOOLMAN_URL:
        return JSONResponse({"status": "spoolman_not_configured"}, status_code=400)
    if not (0 <= slot < 4):
        return JSONResponse({"status": "invalid_slot"}, status_code=400)
    try:
        from .spoolman_client import create_spool_and_assign
        spool = create_spool_and_assign(filament_id, slot, remaining_weight, price)
        try:
            api_sync_box()
        except Exception:
            pass
        return {"status": "ok", "spool": spool, "slots": fetch_slots_info()}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.post("/api/printer/temperature")
def api_printer_temperature(heater: str = Form(...), target: float = Form(...)):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    limits = {"extruder": (0.0, 320.0), "heater_bed": (0.0, 120.0)}
    ch_obj = _detect_chamber_object()
    if ch_obj and ch_obj.startswith("heater_generic "):
        limits[ch_obj.split(" ", 1)[1]] = (0.0, 70.0)
    if heater not in limits:
        return JSONResponse({"status": "invalid_heater"}, status_code=400)
    lo, hi = limits[heater]
    val = max(lo, min(hi, float(target)))
    try:
        requests.post(
            f"{MOONRAKER_URL}/printer/gcode/script",
            json={"script": f"SET_HEATER_TEMPERATURE HEATER={heater} TARGET={val:.1f}"},
            timeout=5,
        ).raise_for_status()
        return {"status": "ok", "heater": heater, "target": val}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.get("/api/spoolman/external-filaments")
def api_spoolman_external_filaments():
    if not SPOOLMAN_URL:
        return {"enabled": False, "filaments": []}
    try:
        from .spoolman_client import fetch_external_filaments
        out = [
            {
                "id": f.get("id"),
                "vendor": f.get("manufacturer") or "",
                "name": f.get("name") or "",
                "material": (f.get("material") or "").upper(),
                "weight": f.get("weight"),
            }
            for f in fetch_external_filaments()
        ]
        out.sort(key=lambda x: (x["vendor"].lower(), x["material"].lower(), x["name"].lower()))
        return {"enabled": True, "filaments": out}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.get("/api/spoolman/unassigned")
def api_spoolman_unassigned():
    if not SPOOLMAN_URL:
        return {"enabled": False, "spools": []}
    try:
        from .spoolman_client import fetch_unassigned_spools
        return {"enabled": True, "spools": fetch_unassigned_spools()}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.post("/api/spoolman/spools/external")
def api_spoolman_create_external_spool(
    external_id: str = Form(...),
    slot: int = Form(...),
    remaining_weight: float | None = Form(None),
    price: float | None = Form(None),
):
    if not SPOOLMAN_URL:
        return JSONResponse({"status": "spoolman_not_configured"}, status_code=400)
    if not (0 <= slot < 4):
        return JSONResponse({"status": "invalid_slot"}, status_code=400)
    try:
        from .spoolman_client import create_spool_from_external
        spool = create_spool_from_external(external_id, slot, remaining_weight, price)
        try:
            api_sync_box()
        except Exception:
            pass
        return {"status": "ok", "spool": spool}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.post("/api/spoolman/spools/assign")
def api_spoolman_assign_existing(spool_id: int = Form(...), slot: int = Form(...)):
    if not SPOOLMAN_URL:
        return JSONResponse({"status": "spoolman_not_configured"}, status_code=400)
    if not (0 <= slot < 4):
        return JSONResponse({"status": "invalid_slot"}, status_code=400)
    try:
        prev_slots = fetch_slots_info()
        old_slot = next((idx for idx, info in prev_slots.items() if info.get("spool_id") == spool_id), None)
        from .spoolman_client import assign_spool_to_slot
        assign_spool_to_slot(slot, spool_id)
        if old_slot is not None and old_slot != slot:
            _clear_klipper_slot_spool(old_slot)
        try:
            api_sync_box()
        except Exception:
            pass
        return {"status": "ok", "slot": slot, "spool_id": spool_id}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.post("/api/printer/preheat")
def api_printer_preheat(preset: str = Form(...)):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    presets = {
        "pla": (210, 55, 0),
        "petg": (240, 75, 0),
        "abs": (260, 100, 50),
        "cooldown": None,
    }
    if preset not in presets:
        return JSONResponse({"status": "invalid_preset"}, status_code=400)
    if preset == "cooldown":
        script = "TURN_OFF_HEATERS"
    else:
        ext_t, bed_t, ch_t = presets[preset]
        lines = [
            f"SET_HEATER_TEMPERATURE HEATER=extruder TARGET={ext_t}",
            f"SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET={bed_t}",
        ]
        ch_obj = _detect_chamber_object()
        if ch_obj and ch_obj.startswith("heater_generic "):
            ch_name = ch_obj.split(" ", 1)[1]
            lines.append(f"SET_HEATER_TEMPERATURE HEATER={ch_name} TARGET={ch_t}")
        script = "\n".join(lines)
    try:
        requests.post(
            f"{MOONRAKER_URL}/printer/gcode/script",
            json={"script": script},
            timeout=5,
        ).raise_for_status()
        return {"status": "ok", "preset": preset}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.post("/api/printer/firmware-restart")
def api_printer_firmware_restart():
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    try:
        requests.post(f"{MOONRAKER_URL}/printer/firmware_restart", timeout=5).raise_for_status()
        return {"status": "ok"}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


import threading as _threading
import uuid as _uuid

_BOX_TASK_LOCK = _threading.Lock()
_BOX_TASK: dict = {
    "task_id": None,
    "running": False,
    "done": True,
    "action": None,
    "slot": None,
    "error": None,
}


def _run_box_gcode_bg(task_id: str, script: str) -> None:
    err_msg = None
    try:
        r = requests.post(
            f"{MOONRAKER_URL}/printer/gcode/script",
            json={"script": script},
            timeout=300,
        )
        if not r.ok:
            detail = (r.text or "").strip()
            try:
                j = r.json()
                detail = (j.get("error") or {}).get("message") or j.get("detail") or detail
            except Exception:
                pass
            err_msg = f"HTTP {r.status_code}: {detail[:300]}" if detail else f"HTTP {r.status_code}"
    except Exception as e:
        err_msg = str(e)
    finally:
        with _BOX_TASK_LOCK:
            if _BOX_TASK.get("task_id") == task_id:
                _BOX_TASK["running"] = False
                _BOX_TASK["done"] = True
                _BOX_TASK["error"] = err_msg


@router.get("/api/printer/action/status")
def api_printer_action_status(task_id: str | None = None):
    with _BOX_TASK_LOCK:
        st = dict(_BOX_TASK)
    if task_id and st.get("task_id") and st["task_id"] != task_id:
        return {"task_id": task_id, "running": False, "done": True, "action": None, "slot": None, "error": None}
    return st


@router.post("/api/printer/action")
def api_printer_action(action: str = Form(...), slot: int = Form(0)):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    try:
        slot_idx = max(0, min(3, int(slot)))
        is_box_action = action in ("load_slot", "unload_slot", "uninstall_slot")
        if is_box_action:
            with _BOX_TASK_LOCK:
                if _PRINT_TASK.get("running"):
                    return JSONResponse(
                        {"status": "busy", "detail": "Trwa uruchamianie wydruku — poczekaj na zakończenie wymiany filamentu."},
                        status_code=409,
                    )
                if _BOX_TASK.get("running"):
                    return JSONResponse(
                        {"status": "busy", "detail": "Trwa już inna operacja Qidi Boxa — poczekaj na jej zakończenie."},
                        status_code=409,
                    )

        if action == "home":
            script = "G28"
        elif action == "z_up":
            script = "SET_GCODE_OFFSET Z_ADJUST=0.02 MOVE=1"
        elif action == "z_down":
            script = "SET_GCODE_OFFSET Z_ADJUST=-0.02 MOVE=1"
        elif action == "uninstall_slot":
            script = f"E_BOX SLOT={slot_idx}"
        elif action in ("load_slot", "unload_slot"):
            r_obj = requests.get(f"{MOONRAKER_URL}/printer/objects/list", timeout=3)
            objs = r_obj.json().get("result", {}).get("objects", []) if r_obj.ok else []
            macros = {o.split(" ", 1)[1].upper(): o.split(" ", 1)[1] for o in objs if o.startswith("gcode_macro ")}

            if action == "load_slot" and "E_LOAD" in macros:
                script = f'{macros["E_LOAD"]} SLOT={slot_idx}'
            elif action == "unload_slot" and "E_UNLOAD" in macros:
                script = f'{macros["E_UNLOAD"]} SLOT={slot_idx}'
            else:
                r = requests.get(f"{MOONRAKER_URL}/printer/objects/query?extruder", timeout=3)
                r.raise_for_status()
                ext = (r.json().get("result", {}).get("status", {}) or {}).get("extruder") or {}
                cur_t = float(ext.get("temperature") or 0)
                slot_info = fetch_slots_info().get(slot_idx, {})
                target_t = int(slot_info.get("extruder_temp") or 220)
                lines = []
                if cur_t < max(190, target_t - 15):
                    lines.append(f"M109 S{target_t}")
                if action == "load_slot":
                    lines.append(f"T{slot_idx}")
                elif "UNLOAD_FILAMENT" in macros:
                    lines.append(f'{macros["UNLOAD_FILAMENT"]} T={slot_idx}')
                else:
                    lines.extend(["M83", "G92 E0", "G1 E-50 F300", "M82"])
                script = "\n".join(lines)
        else:
            return JSONResponse({"status": "invalid_action"}, status_code=400)

        if is_box_action:
            task_id = _uuid.uuid4().hex[:12]
            with _BOX_TASK_LOCK:
                if _BOX_TASK.get("running"):
                    return JSONResponse(
                        {"status": "busy", "detail": "Trwa już inna operacja Qidi Boxa — poczekaj na jej zakończenie."},
                        status_code=409,
                    )
                _BOX_TASK.update({
                    "task_id": task_id,
                    "running": True,
                    "done": False,
                    "action": action,
                    "slot": slot_idx,
                    "error": None,
                })
            _threading.Thread(target=_run_box_gcode_bg, args=(task_id, script), daemon=True).start()
            return {"status": "started", "task_id": task_id, "action": action, "slot": slot_idx, "script": script}

        requests.post(
            f"{MOONRAKER_URL}/printer/gcode/script",
            json={"script": script},
            timeout=10,
        ).raise_for_status()
        return {"status": "ok", "action": action, "slot": slot_idx, "script": script}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.get("/api/printer/gcodes")
def api_printer_gcodes():
    if not MOONRAKER_URL:
        return {"enabled": False, "files": [], "total_bytes": 0, "total_count": 0}
    try:
        r = requests.get(f"{MOONRAKER_URL}/server/files/list?root=gcodes", timeout=5)
        r.raise_for_status()
        items = r.json().get("result", []) or []
        items.sort(key=lambda x: float(x.get("modified") or 0), reverse=True)
        from .projects_queue import get_gcode_project_map
        proj_map = get_gcode_project_map()
        valid_items = [it for it in items if it.get("path")]
        total_bytes = sum(int(it.get("size") or 0) for it in valid_items)
        files = [
            {
                "path": it.get("path"),
                "size_bytes": int(it.get("size") or 0),
                "size_mb": round((it.get("size") or 0) / (1024 * 1024), 1),
                "modified": int(it.get("modified") or 0),
                "project_id": proj_map.get(os.path.basename(it.get("path") or "")),
            }
            for it in valid_items[:25]
        ]
        return {
            "enabled": True,
            "files": files,
            "total_bytes": total_bytes,
            "total_count": len(valid_items),
        }
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


def _run_gcodes_print_bg(task_id: str, clean: str, slot: int | None) -> None:
    try:
        target_file = clean
        if slot is not None and 0 <= int(slot) < 4:
            slot_idx = int(slot)
            detected = _detect_gcode_slot(clean)
            slot_info = fetch_slots_info().get(slot_idx, {})
            active_spool_id = slot_info.get("spool_id")

            if detected is not None and detected != slot_idx:
                _set_print_phase(task_id, "remapping")
                rg = requests.get(
                    f"{MOONRAKER_URL}/server/files/gcodes/{quote(clean, safe='/')}",
                    timeout=30,
                )
                if not rg.ok:
                    raise RuntimeError(_extract_moonraker_err(rg))
                gcode = rg.content.decode("utf-8", errors="ignore")
                gcode = re.sub(r"EXTRUDER=\d+\b", f"EXTRUDER={slot_idx}", gcode)
                gcode = re.sub(r"(?m)^T\d+(?=\s*(?:;.*)?$)", f"T{slot_idx}", gcode)
                stem, ext = posixpath.splitext(clean)
                stem = re.sub(r"_T\d+$", "", stem)
                target_file = f"{stem}_T{slot_idx}{ext or '.gcode'}"
                ru = requests.post(
                    f"{MOONRAKER_URL}/server/files/upload",
                    files={"file": (posixpath.basename(target_file), gcode.encode("utf-8"))},
                    data={"path": posixpath.dirname(target_file), "print": "false"},
                    timeout=60,
                )
                if not ru.ok:
                    raise RuntimeError(_extract_moonraker_err(ru))

            if active_spool_id is not None:
                old_spool_id = _get_moonraker_active_spool_id()
                if old_spool_id != active_spool_id:
                    _set_print_phase(task_id, "switching_filament")
                    old_temp = _get_spool_extruder_temp(old_spool_id, default_temp=240)
                    new_temp = int(slot_info.get("extruder_temp") or _get_spool_extruder_temp(active_spool_id, default_temp=220))
                    slot_num = slot_idx + 1
                    gcode_lines = [
                        f"SAVE_VARIABLE VARIABLE=box1_slot{slot_num}__spool_id VALUE={int(active_spool_id)}",
                        f"SET_GCODE_VARIABLE MACRO=BOX1_SLOT{slot_num} VARIABLE=spool_id VALUE={int(active_spool_id)}",
                    ]
                    mat_id = QIDI_MATERIAL_IDS.get((slot_info.get("material") or "").upper())
                    if mat_id is not None:
                        gcode_lines.append(f"SAVE_VARIABLE VARIABLE=filament_slot{slot_idx} VALUE={mat_id}")
                    color_id = _nearest_qidi_color_id(slot_info.get("color") or "")
                    if color_id is not None:
                        gcode_lines.append(f"SAVE_VARIABLE VARIABLE=color_slot{slot_idx} VALUE={color_id}")
                    gcode_lines.extend([f"M109 S{old_temp}", f"T{slot_idx}", f"M109 S{new_temp}"])
                    try:
                        requests.post(
                            f"{MOONRAKER_URL}/printer/gcode/script",
                            json={"script": "\n".join(gcode_lines)},
                            timeout=360,
                        ).raise_for_status()
                    except Exception:
                        pass
                try:
                    requests.post(
                        f"{MOONRAKER_URL}/server/spoolman/spool_id",
                        json={"spool_id": int(active_spool_id)},
                        timeout=5,
                    ).raise_for_status()
                except Exception:
                    pass

        _set_print_phase(task_id, "starting")
        rs = requests.post(
            f"{MOONRAKER_URL}/printer/print/start",
            json={"filename": target_file},
            timeout=15,
        )
        if not rs.ok:
            raise RuntimeError(_extract_moonraker_err(rs))
        _finish_print_task(task_id, result={"status": "ok", "filename": target_file})
    except Exception as e:
        _finish_print_task(task_id, error=str(e))


@router.post("/api/printer/gcodes/print")
def api_printer_gcodes_print(filename: str = Form(...), slot: int | None = Form(None)):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    clean = _safe_gcode_relpath(filename)
    if not clean:
        return JSONResponse({"status": "invalid_filename"}, status_code=400)
    if _is_box_task_running():
        return JSONResponse(
            {"status": "busy", "detail": "Trwa już operacja Qidi Boxa — poczekaj na jej zakończenie."},
            status_code=409,
        )
    task_id = _print_uuid.uuid4().hex[:12]
    with _PRINT_TASK_LOCK:
        if _PRINT_TASK.get("running"):
            return JSONResponse(
                {"status": "busy", "detail": "Trwa już uruchamianie innego wydruku — poczekaj chwilę."},
                status_code=409,
            )
        _PRINT_TASK.update({
            "task_id": task_id,
            "running": True,
            "done": False,
            "phase": "queued",
            "file": clean,
            "error": None,
            "result": None,
        })
    _print_threading.Thread(
        target=_run_gcodes_print_bg,
        args=(task_id, clean, slot),
        daemon=True,
    ).start()
    return {"status": "started", "task_id": task_id, "filename": clean}


def _is_gcode_currently_active(clean_path: str) -> bool:
    target = clean_path.strip().lstrip("/")
    if not target:
        return False
    with _PRINT_TASK_LOCK:
        if _PRINT_TASK.get("running"):
            tfile = str(_PRINT_TASK.get("file") or "").strip().lstrip("/")
            if tfile and tfile == target:
                return True
    if not MOONRAKER_URL:
        return False
    try:
        r = requests.get(f"{MOONRAKER_URL}/printer/objects/query?print_stats", timeout=3)
        if not r.ok:
            return False
        ps = (r.json().get("result") or {}).get("status", {}).get("print_stats") or {}
        state = str(ps.get("state") or "").lower()
        active_file = str(ps.get("filename") or "").strip().lstrip("/")
        if state in ("printing", "paused") and active_file == target:
            return True
    except Exception:
        pass
    return False


@router.delete("/api/printer/gcodes")
def api_printer_gcodes_delete(filename: str = Query(...)):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    clean = _safe_gcode_relpath(filename)
    if not clean:
        return JSONResponse({"status": "invalid_filename"}, status_code=400)
    if _is_gcode_currently_active(clean):
        return JSONResponse(
            {"status": "busy", "detail": "Nie można usunąć pliku podczas jego drukowania."},
            status_code=409,
        )
    try:
        enc = quote(clean, safe="/")
        requests.delete(f"{MOONRAKER_URL}/server/files/gcodes/{enc}", timeout=10).raise_for_status()
        return {"status": "ok", "filename": clean}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


def _get_active_print_spool() -> tuple[bool, int | None]:
    import requests as _requests
    from .config import MOONRAKER_URL as _MOONRAKER_URL

    if not _MOONRAKER_URL:
        return False, None
    base = _MOONRAKER_URL.rstrip("/")
    try:
        r = _requests.get(f"{base}/printer/objects/query?print_stats", timeout=2)
        if not r.ok:
            return False, None
        state = (
            r.json()
            .get("result", {})
            .get("status", {})
            .get("print_stats", {})
            .get("state", "")
            .lower()
        )
        if state not in ("printing", "paused"):
            return False, None
    except Exception:
        return False, None

    active_id = None
    try:
        rs = _requests.get(f"{base}/server/spoolman/spool_id", timeout=2)
        if rs.ok:
            sid = rs.json().get("result", {}).get("spool_id")
            if sid is not None:
                active_id = int(sid)
    except Exception:
        pass
    return True, active_id


def _orig_api_spoolman_spools_list():
    if not SPOOLMAN_URL:
        return {"enabled": False, "spools": []}
    try:
        from .spoolman_client import list_all_spools_summary
        slots_info = fetch_slots_info()
        loaded_slots = {i + 1 for i, info in slots_info.items() if info.get("loaded")}
        loaded_sids = {info.get("spool_id") for info in slots_info.values() if info.get("loaded") and info.get("spool_id") is not None}
        spools = list_all_spools_summary()
        for sp in spools:
            sp["loaded"] = (sp.get("slot") in loaded_slots) or (sp.get("id") in loaded_sids)
        return {"enabled": True, "spools": spools}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.get("/api/spoolman/spools")
def api_spoolman_spools_list():
    import requests as _requests
    from .config import MOONRAKER_URL as _MOONRAKER_URL, SPOOLMAN_URL as _SPOOLMAN_URL
    from .profiles import fetch_slots_info as _fetch_slots_info

    res = _orig_api_spoolman_spools_list()
    if isinstance(res, dict) and res.get("enabled") and _SPOOLMAN_URL:
        is_printing, active_spool_id = _get_active_print_spool()
        slots_info = _fetch_slots_info()
        has_box = any(info.get("box_state") is not None for info in slots_info.values())
        res["printing"] = is_printing
        res["has_box"] = has_box
        res["moonraker_enabled"] = bool(_MOONRAKER_URL)
        spools_list = res.get("spools") or []
        by_id = {}
        try:
            r = _requests.get(f"{_SPOOLMAN_URL.rstrip('/')}/api/v1/spool", timeout=5)
            if r.ok:
                by_id = {sp.get("id"): sp for sp in r.json() if isinstance(sp, dict)}
        except Exception:
            pass
        for item in spools_list:
            if not isinstance(item, dict):
                continue
            sid = item.get("id")
            raw_sp = by_id.get(sid) or {}
            fil = raw_sp.get("filament") or {}
            raw_init = raw_sp.get("initial_weight") or fil.get("weight")
            if raw_init is not None:
                item["initial_weight"] = round(float(raw_init))
            elif item.get("initial_weight") is None:
                item["initial_weight"] = 1000
            raw_price = raw_sp.get("price") if raw_sp.get("price") is not None else fil.get("price")
            if raw_price is not None:
                item["price"] = round(float(raw_price), 2)
            elif "price" not in item:
                item["price"] = None
            slot_num = item.get("slot")
            box_st = None
            if isinstance(slot_num, int) and 1 <= slot_num <= 4:
                s_info = slots_info.get(slot_num - 1) or {}
                box_st = s_info.get("box_state")
                if box_st is not None:
                    item["loaded"] = (box_st == 2)
            item["box_state"] = box_st
            is_active = bool(item.get("loaded")) or (
                active_spool_id is not None and sid is not None and int(sid) == active_spool_id
            )
            item["in_use"] = bool(is_printing and is_active)
    return res


@router.patch("/api/spoolman/spools/{spool_id}")
def api_spoolman_spool_patch(
    spool_id: int,
    remaining_weight: float | None = Form(None),
    initial_weight: float | None = Form(None),
    price: float | None = Form(None),
    archived: bool | None = Form(None),
):
    import requests as _requests
    from .config import SPOOLMAN_URL as _SPOOLMAN_URL

    if not _SPOOLMAN_URL:
        return JSONResponse({"status": "spoolman_not_configured"}, status_code=400)
    if remaining_weight is not None:
        is_printing, active_spool_id = _get_active_print_spool()
        if is_printing and active_spool_id is not None and int(active_spool_id) == int(spool_id):
            return JSONResponse(
                {"status": "spool_in_use", "detail": "Cannot edit remaining weight while spool is in use"},
                status_code=409,
            )
    payload = {}
    if remaining_weight is not None:
        payload["remaining_weight"] = float(remaining_weight)
    if initial_weight is not None:
        payload["initial_weight"] = float(initial_weight)
    if price is not None:
        payload["price"] = float(price)
    if archived is not None:
        payload["archived"] = bool(archived)
    if not payload:
        return JSONResponse({"status": "nothing_to_update"}, status_code=400)
    try:
        r = _requests.patch(
            f"{_SPOOLMAN_URL.rstrip('/')}/api/v1/spool/{spool_id}",
            json=payload,
            timeout=10,
        )
        r.raise_for_status()
        updated = r.json() if r.content else {}
        fil = updated.get("filament") or {}
        out_price = updated.get("price") if updated.get("price") is not None else fil.get("price")
        out_init = updated.get("initial_weight") or fil.get("weight")
        return {
            "status": "ok",
            "remaining_weight": round(float(updated["remaining_weight"])) if updated.get("remaining_weight") is not None else None,
            "initial_weight": round(float(out_init)) if out_init is not None else None,
            "price": round(float(out_price), 2) if out_price is not None else None,
        }
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


def _clear_klipper_slot_spool(slot: int) -> None:
    if not MOONRAKER_URL or not (0 <= int(slot) < 4):
        return
    slot_num = int(slot) + 1
    script = (
        f"SAVE_VARIABLE VARIABLE=box1_slot{slot_num}__spool_id VALUE=0\n"
        f"SET_GCODE_VARIABLE MACRO=BOX1_SLOT{slot_num} VARIABLE=spool_id VALUE=0"
    )
    try:
        requests.post(
            f"{MOONRAKER_URL}/printer/gcode/script",
            json={"script": script},
            timeout=10,
        ).raise_for_status()
    except Exception:
        pass


@router.post("/api/slots/{slot}/unassign")
def api_slot_unassign(slot: int):
    if not SPOOLMAN_URL:
        return JSONResponse({"status": "spoolman_not_configured"}, status_code=400)
    if not (0 <= slot < 4):
        return JSONResponse({"status": "invalid_slot"}, status_code=400)
    try:
        from .spoolman_client import assign_spool_to_slot
        assign_spool_to_slot(slot, None)
        _clear_klipper_slot_spool(slot)
        return {"status": "ok", "slot": slot}
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


def _detect_gcode_slot(clean: str) -> int | None:
    try:
        r = requests.get(
            f"{MOONRAKER_URL}/server/files/gcodes/{quote(clean, safe='/')}",
            headers={"Range": "bytes=0-65535"},
            timeout=5,
            stream=True,
        )
        if not r.ok:
            return None
        chunk = r.raw.read(65536, decode_content=True)
        r.close()
        head = chunk.decode("utf-8", errors="ignore")
        m = re.search(r"EXTRUDER=(\d+)\b", head)
        if not m:
            m = re.search(r"(?m)^T(\d+)(?=\s*(?:;.*)?$)", head)
        if m:
            val = int(m.group(1))
            if 0 <= val < 16:
                return val
    except Exception:
        pass
    return None


def _safe_gcode_relpath(raw_path: str) -> str | None:
    rel = (raw_path or "").strip().lstrip("/")
    if not rel:
        return None
    norm = posixpath.normpath(rel)
    if norm.startswith("..") or "/../" in f"/{norm}/" or norm.startswith("/"):
        return None
    return norm


@router.get("/api/printer/gcodes/metadata")
def api_printer_gcode_metadata(filename: str = Query(...)):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    clean = _safe_gcode_relpath(filename)
    if not clean:
        return JSONResponse({"status": "invalid_filename"}, status_code=400)
    try:
        r = requests.get(
            f"{MOONRAKER_URL}/server/files/metadata",
            params={"filename": clean},
            timeout=5,
        )
        r.raise_for_status()
        m = r.json().get("result") or {}
        thumbs = m.get("thumbnails") or []
        thumb_url = None
        if thumbs:
            best = max(thumbs, key=lambda t: int(t.get("width") or 0) * int(t.get("height") or 0))
            rel_t = (best.get("relative_path") or "").strip()
            if rel_t:
                base_dir = posixpath.dirname(clean)
                full_t = posixpath.join(base_dir, rel_t) if base_dir else rel_t
                safe_t = _safe_gcode_relpath(full_t)
                if safe_t:
                    thumb_url = f"/api/printer/gcodes/thumb?path={quote(safe_t, safe='')}"
        return {
            "filename": clean,
            "size_mb": round((m.get("size") or 0) / (1024 * 1024), 1),
            "estimated_time": m.get("estimated_time"),
            "filament_weight_total": m.get("filament_weight_total"),
            "filament_total": m.get("filament_total"),
            "filament_type": m.get("filament_type"),
            "filament_name": m.get("filament_name"),
            "layer_height": m.get("layer_height"),
            "first_layer_height": m.get("first_layer_height"),
            "first_layer_extr_temp": m.get("first_layer_extr_temp"),
            "first_layer_bed_temp": m.get("first_layer_bed_temp"),
            "chamber_temp": m.get("chamber_temp"),
            "nozzle_diameter": m.get("nozzle_diameter"),
            "object_height": m.get("object_height"),
            "slicer": m.get("slicer"),
            "thumbnail_url": thumb_url,
            "detected_slot": _detect_gcode_slot(clean),
        }
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


@router.get("/api/printer/gcodes/thumb")
def api_printer_gcode_thumb(path: str = Query(...)):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    clean = _safe_gcode_relpath(path)
    if not clean:
        return JSONResponse({"status": "invalid_path"}, status_code=400)
    try:
        r = requests.get(
            f"{MOONRAKER_URL}/server/files/gcodes/{quote(clean, safe='/')}",
            timeout=5,
        )
        if not r.ok:
            return JSONResponse({"status": "not_found"}, status_code=404)
        return Response(
            content=r.content,
            media_type=r.headers.get("Content-Type", "image/png"),
            headers={"Cache-Control": "public, max-age=300"},
        )
    except Exception:
        return JSONResponse({"status": "not_found"}, status_code=404)


@router.get("/api/printer/gcodes/raw")
def api_printer_gcode_raw(filename: str = Query(...)):
    if not MOONRAKER_URL:
        return JSONResponse({"status": "moonraker_not_configured"}, status_code=400)
    clean = _safe_gcode_relpath(filename)
    if not clean:
        return JSONResponse({"status": "invalid_filename"}, status_code=400)
    try:
        r = requests.get(
            f"{MOONRAKER_URL}/server/files/gcodes/{quote(clean, safe='/')}",
            timeout=30,
        )
        r.raise_for_status()
        return Response(content=r.content, media_type="text/plain; charset=utf-8")
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=502)


_STORAGE_CACHE: dict[str, object] = {"ts": 0.0, "data": None}


def _eval_disk_stats(total: int, used: int, free: int) -> dict:
    from . import config as _cfg

    warn_mb = getattr(_cfg, "DISK_WARN_FREE_MB", 1024)
    crit_mb = getattr(_cfg, "DISK_CRIT_FREE_MB", 300)
    warn_pct = getattr(_cfg, "DISK_WARN_FREE_PCT", 10.0)

    free_mb = round(free / (1024 * 1024), 1)
    total_gb = round(total / (1024 * 1024 * 1024), 2)
    free_gb = round(free / (1024 * 1024 * 1024), 2)
    free_pct = round((free / total) * 100.0, 1) if total > 0 else 0.0

    if free_mb < crit_mb or (free_pct < 3.0 and free_mb < 1024):
        level = "crit"
    elif free_mb < warn_mb or (free_pct < warn_pct and free_mb < 5120):
        level = "warn"
    else:
        level = "ok"

    return {
        "total_bytes": int(total),
        "used_bytes": int(used),
        "free_bytes": int(free),
        "total_gb": total_gb,
        "free_gb": free_gb,
        "free_mb": free_mb,
        "free_pct": free_pct,
        "level": level,
    }


@router.get("/api/system/storage")
def api_system_storage(force: int = Query(0)):
    from . import config as _cfg
    from .projects_queue import resolve_data_dir

    now = time.monotonic()
    cached = _STORAGE_CACHE.get("data")
    if not force and cached is not None and (now - float(_STORAGE_CACHE.get("ts") or 0.0)) < 30.0:
        return cached

    host_stats = None
    paths_to_check = [resolve_data_dir(), JOBS_DIR]
    best_usage = None
    for p in paths_to_check:
        try:
            u = shutil.disk_usage(p)
            if best_usage is None or u.free < best_usage.free:
                best_usage = u
        except OSError:
            pass
    if best_usage is not None:
        host_stats = _eval_disk_stats(best_usage.total, best_usage.used, best_usage.free)

    printer_stats = None
    if MOONRAKER_URL:
        try:
            r = requests.get(
                f"{MOONRAKER_URL}/server/files/directory",
                params={"path": "gcodes"},
                timeout=3,
            )
            if r.ok:
                du = (r.json().get("result") or {}).get("disk_usage")
                if isinstance(du, dict) and du.get("total"):
                    printer_stats = _eval_disk_stats(
                        int(du["total"]),
                        int(du.get("used") or 0),
                        int(du.get("free") or 0),
                    )
        except Exception:
            printer_stats = None

    payload = {
        "orclipper": host_stats,
        "printer": printer_stats,
        "thresholds": {
            "warn_mb": getattr(_cfg, "DISK_WARN_FREE_MB", 1024),
            "crit_mb": getattr(_cfg, "DISK_CRIT_FREE_MB", 300),
            "warn_pct": getattr(_cfg, "DISK_WARN_FREE_PCT", 10.0),
        },
    }
    _STORAGE_CACHE["ts"] = now
    _STORAGE_CACHE["data"] = payload
    return payload
