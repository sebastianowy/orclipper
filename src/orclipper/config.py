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
JOBS_DIR = Path("/tmp/orca_jobs")
PROJECT_ROOT = Path(__file__).resolve().parents[2]
LOCALES_DIR = PROJECT_ROOT / "locales"
ORCA_SLICER_BIN = os.getenv("ORCA_SLICER_BIN", "/opt/orcaslicer/bin/orca-slicer")
ORCA_CONFIG_DIR = os.getenv("ORCA_CONFIG_DIR", "/root/.config/OrcaSlicer")
