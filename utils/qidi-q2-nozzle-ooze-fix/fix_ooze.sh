#!/usr/bin/env bash
# Qidi Q2 (+ Qidi Box) Klipper macro patch:
# - Improves CLEAR_NOZZLE retraction after purge (E-2 F200 -> E-4 F1800)
# - Moves final M109 heating in PRINT_START over the trash chute with a wipe
#
# Run directly on the printer via SSH when idle.
# Usage: bash fix_ooze.sh [--dry-run]

set -euo pipefail

CFG_PATH="${CFG_PATH:-$HOME/printer_data/config/gcode_macro.cfg}"
DRY_RUN=0

if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

if [[ ! -f "$CFG_PATH" ]]; then
  echo "[ERR] Config file not found: $CFG_PATH" >&2
  exit 1
fi

python3 - "$CFG_PATH" "$DRY_RUN" << 'PYEOF'
import difflib
import shutil
import sys
from datetime import datetime
from pathlib import Path

cfg = Path(sys.argv[1])
dry_run = sys.argv[2] == "1"
txt = cfg.read_text(encoding="utf-8")

old_retract = """    G92 E0
    G1 E-2 F200
    M400"""

new_retract = """    G92 E0
    G1 E-4 F1800
    M400"""

old_start = """    G29
    G0 Z50 F600
    G0 X260 Y5  F30000
    {% if printer.save_variables.variables.box_count >= 1 and printer["box_extras"] and printer.save_variables.variables.enable_box == 1 %}
        BUFFER_MONITORING ENABLE=1
    {% endif %}
    M191 S{chambertemp}
    M109 S{hotendtemp}
    M204 S10000"""

new_start = """    G29
    MOVE_TO_TRASH
    {% if printer.save_variables.variables.box_count >= 1 and printer["box_extras"] and printer.save_variables.variables.enable_box == 1 %}
        BUFFER_MONITORING ENABLE=1
    {% endif %}
    M191 S{chambertemp}
    M109 S{hotendtemp}
    G92 E0
    G1 E-1.5 F1800
    G1 X103 F5000
    G1 X90 F5000
    G1 X125 F15000
    G0 X260 Y5 F30000
    M204 S10000"""

if new_retract in txt and new_start in txt:
    print("[OK] Patch is already applied — nothing to do.")
    sys.exit(0)

missing = []
if old_retract not in txt and new_retract not in txt:
    missing.append("CLEAR_NOZZLE retraction block")
if old_start not in txt and new_start not in txt:
    missing.append("PRINT_START final heating block")

if missing:
    print(f"[ERR] Expected stock Qidi Q2 macro block(s) not found: {', '.join(missing)}", file=sys.stderr)
    print("[ERR] File was not modified.", file=sys.stderr)
    sys.exit(2)

updated = txt
if old_retract in updated:
    updated = updated.replace(old_retract, new_retract, 1)
if old_start in updated:
    updated = updated.replace(old_start, new_start, 1)

diff = "".join(
    difflib.unified_diff(
        txt.splitlines(keepends=True),
        updated.splitlines(keepends=True),
        fromfile=f"{cfg.name} (before)",
        tofile=f"{cfg.name} (after)",
    )
)

if dry_run:
    print("[DRY-RUN] Planned changes:\n")
    print(diff)
    sys.exit(0)

bak = cfg.with_name(f"gcode_macro.cfg.bak_ooze_{datetime.now().strftime('%Y%m%d_%H%M%S')}")
shutil.copy2(cfg, bak)
cfg.write_text(updated, encoding="utf-8")

print(f"[OK] Backup saved: {bak}")
print(f"[OK] Patched:      {cfg}\n")
print(diff)
print("Run FIRMWARE_RESTART (or: curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart)")
PYEOF
