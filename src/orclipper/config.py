import os
from pathlib import Path

MOONRAKER_URL = os.getenv("MOONRAKER_URL", "").rstrip("/")
SPOOLMAN_URL = os.getenv("SPOOLMAN_URL", "").rstrip("/")
FLUIDD_PUBLIC_URL = os.getenv("FLUIDD_PUBLIC_URL", "").rstrip("/")
SPOOLMAN_PUBLIC_URL = os.getenv("SPOOLMAN_PUBLIC_URL", "").rstrip("/")
FLAT_DIR = Path(os.getenv("PROFILES_DIR", "/profiles"))
MACHINE_PROFILE = FLAT_DIR / "machine.json"
PROCESS_DIR = FLAT_DIR / "process"
FILAMENT_DIR = FLAT_DIR / "filament"
def _resolve_jobs_dir() -> Path:
    explicit = os.getenv("JOBS_DIR", "").strip()
    if explicit:
        p = Path(explicit)
        p.mkdir(parents=True, exist_ok=True)
        return p
    cand = Path(os.getenv("DATA_DIR", "/data")) / "jobs"
    try:
        cand.mkdir(parents=True, exist_ok=True)
        probe = cand / ".write_probe"
        probe.write_text("ok", encoding="utf-8")
        probe.unlink(missing_ok=True)
        return cand
    except Exception:
        fb = Path("/tmp/orca_jobs")
        fb.mkdir(parents=True, exist_ok=True)
        return fb


JOBS_DIR = _resolve_jobs_dir()
JOBS_MAX_AGE_SEC = int(os.getenv("JOBS_MAX_AGE_SEC", str(7 * 86400)))
JOBS_MAX_MB = int(os.getenv("JOBS_MAX_MB", "500"))
JOBS_MAX_COUNT = int(os.getenv("JOBS_MAX_COUNT", "25"))
PROJECT_ROOT = Path(__file__).resolve().parents[2]
LOCALES_DIR = PROJECT_ROOT / "locales"
ORCA_SLICER_BIN = os.getenv("ORCA_SLICER_BIN", "/opt/orcaslicer/bin/orca-slicer")
ORCA_CONFIG_DIR = os.getenv("ORCA_CONFIG_DIR", "/root/.config/OrcaSlicer")

def _env_float(name: str, default: float) -> float:
    raw = (os.getenv(name) or "").strip().replace(",", ".")
    if not raw:
        return default
    try:
        return float(raw)
    except ValueError:
        return default


CURRENCY = (os.getenv("CURRENCY") or "").strip()
ELECTRICITY_PRICE_KWH = _env_float("ELECTRICITY_PRICE_KWH", 1.15)
PRINTER_AVG_WATTS = _env_float("PRINTER_AVG_WATTS", 150.0)

SCAD_HISTORY_MAX = 200

DATA_DIR = Path(os.getenv("DATA_DIR", "/data"))
SCAD_HISTORY_FILE = Path(os.getenv("SCAD_HISTORY_FILE", str(DATA_DIR / "scad_history.json")))
PROJECTS_MAX = 100

DISK_WARN_FREE_MB = int(os.getenv("DISK_WARN_FREE_MB", "1024"))
DISK_CRIT_FREE_MB = int(os.getenv("DISK_CRIT_FREE_MB", "300"))
DISK_WARN_FREE_PCT = float(os.getenv("DISK_WARN_FREE_PCT", "10"))

PUSH_ENABLED = os.getenv("ENABLE_PUSH", "0").strip().lower() in ("1", "true", "yes", "on")
PUSH_SLICE_MIN_SEC = float(os.getenv("PUSH_SLICE_MIN_SEC", "20"))
