import html
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException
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
