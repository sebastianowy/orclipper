import html
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException, Form
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse

from .config import (
    FILAMENT_DIR,
    FLUIDD_PUBLIC_URL,
    LOCALES_DIR,
    PROCESS_DIR,
    SPOOLMAN_PUBLIC_URL,
    SPOOLMAN_URL,
)
from .profiles import (
    fetch_slots_info,
    get_bed_size,
    list_profiles,
    render_options,
    render_slot_options,
)

router = APIRouter()
TEMPLATE_PATH = Path(__file__).parent / "templates" / "index.html"
STATIC_DIR = Path(__file__).parent / "static"

def _asset_version() -> str:
    if not STATIC_DIR.is_dir():
        return "0"
    mtimes = [p.stat().st_mtime for p in STATIC_DIR.rglob("*") if p.is_file()]
    return str(int(max(mtimes))) if mtimes else "0"

@router.get("/static/{file_path:path}")
def serve_static(file_path: str):
    base = STATIC_DIR.resolve()
    target = (base / file_path).resolve()
    if not target.is_relative_to(base) or not target.is_file():
        raise HTTPException(status_code=404, detail="Not found")
    return FileResponse(target, headers={"Cache-Control": "no-cache"})
HTML_TEMPLATE = TEMPLATE_PATH.read_text(encoding="utf-8")

def _inject_ui_config(resp):
    bx, by = get_bed_size()
    repls = {
        "__BED_X__": str(bx),
        "__BED_Y__": str(by),
        "__HAS_SPOOLMAN__": "true" if SPOOLMAN_URL else "false",
        "__HAS_FLUIDD_LINK__": "true" if FLUIDD_PUBLIC_URL else "false",
        "__HAS_SPOOLMAN_LINK__": "true" if SPOOLMAN_PUBLIC_URL else "false",
        "__ASSET_V__": _asset_version(),
    }
    if isinstance(resp, str):
        for k, v in repls.items():
            resp = resp.replace(k, v)
        return resp
    if hasattr(resp, "body") and isinstance(resp.body, (bytes, bytearray)):
        body = resp.body.decode("utf-8", errors="ignore")
        for k, v in repls.items():
            body = body.replace(k, v)
        return HTMLResponse(body)
    return resp

def _available_locales() -> list[str]:
    if not LOCALES_DIR.is_dir():
        return []
    return sorted(f.stem for f in LOCALES_DIR.glob("*.json") if f.is_file())

@router.get("/locales")
def list_locales():
    return JSONResponse(_available_locales())

@router.get("/locales/{lang}.json")
def get_locale(lang: str):
    available = _available_locales()
    if not available:
        raise HTTPException(status_code=404, detail="No locales found")
    if lang not in available:
        lang = "en" if "en" in available else available[0]
    locale_file = LOCALES_DIR / f"{lang}.json"
    return JSONResponse(json.loads(locale_file.read_text(encoding="utf-8")))

@router.get("/", response_class=HTMLResponse)
def index():
    return _inject_ui_config(_orig_index())

def _orig_index():
    proc_opts = render_options(list_profiles(PROCESS_DIR, "process"))
    fil_opts = render_options(list_profiles(FILAMENT_DIR, "filament"))
    slot_opts = render_slot_options(fetch_slots_info())
    page = (
        TEMPLATE_PATH.read_text(encoding="utf-8")
        .replace("__PROC_OPTS__", proc_opts)
        .replace("__FIL_OPTS__", fil_opts)
        .replace("__SLOT_OPTS__", slot_opts)
        .replace("__FLUIDD_URL__", html.escape(FLUIDD_PUBLIC_URL))
        .replace("__SPOOLMAN_URL__", html.escape(SPOOLMAN_PUBLIC_URL))
    )
    return page

@router.get("/api/pricing")
def api_pricing():
    import json as _json
    import requests as _requests
    from . import config as _cfg

    spool_cost_per_g: dict[str, float] = {}
    currency = _cfg.CURRENCY
    spoolman_url = (getattr(_cfg, "SPOOLMAN_URL", "") or "").rstrip("/")

    if spoolman_url:
        try:
            r = _requests.get(f"{spoolman_url}/api/v1/spool", timeout=3)
            if r.ok:
                for sp in r.json():
                    sid = sp.get("id")
                    if sid is None:
                        continue
                    fil = sp.get("filament") or {}
                    price = sp.get("price")
                    if price is None or float(price) <= 0:
                        price = fil.get("price")
                    weight = sp.get("initial_weight") or fil.get("weight") or 1000.0
                    if price is not None and float(price) > 0 and float(weight) > 0:
                        spool_cost_per_g[str(sid)] = round(float(price) / float(weight), 6)
        except Exception:
            pass

        if not currency:
            try:
                rc = _requests.get(f"{spoolman_url}/api/v1/setting/currency", timeout=3)
                if rc.ok:
                    raw_val = (rc.json() or {}).get("value", "")
                    if isinstance(raw_val, str) and raw_val:
                        try:
                            currency = str(_json.loads(raw_val)).strip()
                        except Exception:
                            currency = raw_val.strip().strip('"')
            except Exception:
                pass

    if not currency:
        currency = "zł"
    elif currency.upper() == "PLN":
        currency = "zł"

    return {
        "currency": currency,
        "electricity_price_kwh": _cfg.ELECTRICITY_PRICE_KWH,
        "printer_avg_watts": _cfg.PRINTER_AVG_WATTS,
        "spool_cost_per_g": spool_cost_per_g,
    }

def _resolve_scad_history_path():
    from . import config as _cfg
    p = _cfg.SCAD_HISTORY_FILE
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        test_f = p.parent / ".scad_hist_write_test"
        test_f.touch(exist_ok=True)
        test_f.unlink(missing_ok=True)
        return p
    except Exception:
        fb = _cfg.JOBS_DIR / "scad_history.json"
        fb.parent.mkdir(parents=True, exist_ok=True)
        return fb


def _read_scad_history(path) -> list[dict]:
    import json as _json
    if not path.is_file():
        return []
    try:
        data = _json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


@router.get("/api/scad/history")
def api_scad_history_get():
    from . import config as _cfg
    path = _resolve_scad_history_path()
    return {"items": _read_scad_history(path)[: _cfg.SCAD_HISTORY_MAX], "max": _cfg.SCAD_HISTORY_MAX}


@router.post("/api/scad/history")
def api_scad_history_add(name: str = Form(""), code: str = Form(...)):
    import datetime as _dt
    import fcntl as _fcntl
    import json as _json
    import os as _os
    from . import config as _cfg

    trimmed = (code or "").strip()
    if not trimmed:
        return JSONResponse({"status": "empty_code"}, status_code=400)
    clean_name = (name or "").strip()[:120]
    first_line = next((ln.strip() for ln in trimmed.splitlines() if ln.strip()), "SCAD")
    preview = first_line[:48] + ("…" if len(first_line) > 48 else "")
    ts = _dt.datetime.now().strftime("%Y-%m-%d %H:%M")

    path = _resolve_scad_history_path()
    lock_path = path.with_suffix(".lock")
    with open(lock_path, "a+", encoding="utf-8") as lf:
        _fcntl.flock(lf.fileno(), _fcntl.LOCK_EX)
        try:
            items = [it for it in _read_scad_history(path) if isinstance(it, dict) and it.get("code") != trimmed]
            items.insert(0, {"ts": ts, "name": clean_name, "preview": preview, "code": trimmed})
            items = items[: _cfg.SCAD_HISTORY_MAX]
            tmp_path = path.with_suffix(".tmp")
            tmp_path.write_text(_json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
            _os.replace(tmp_path, path)
        finally:
            _fcntl.flock(lf.fileno(), _fcntl.LOCK_UN)

    return {"status": "ok", "items": items, "max": _cfg.SCAD_HISTORY_MAX}
