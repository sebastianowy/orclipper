#!/usr/bin/env bash
# Qidi Q2 (+ Qidi Box) Klipper macro patch:
# - Improves CLEAR_NOZZLE retraction after purge (E-2 F200 -> E-4 F1800)
# - Improves EXTRUSION_AND_FLUSH retraction before 5s cool dwell (E-1 F1800 -> E-3 F1800)
# - Moves final M109 heating in PRINT_START over the trash chute with a wipe
#
# IMPORTANT: Run this script directly ON THE PRINTER via SSH (not on the Orclipper host),
# when no print is active.
# Usage: bash fix_ooze.sh [--dry-run] [--restore]

set -euo pipefail

CFG_PATH="${CFG_PATH:-$HOME/printer_data/config/gcode_macro.cfg}"
DRY_RUN=0
RESTORE=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --restore) RESTORE=1 ;;
    -h|--help)
      echo "Usage: bash fix_ooze.sh [--dry-run] [--restore]"
      echo "  --dry-run   Preview changes (or restore diff) without modifying files"
      echo "  --restore   Restore the most recent gcode_macro.cfg.bak_ooze_* backup"
      exit 0
      ;;
    *)
      echo "[ERR] Unknown option: $arg" >&2
      echo "Usage: bash fix_ooze.sh [--dry-run] [--restore]" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "$CFG_PATH" ]]; then
  echo "[ERR] Config file not found: $CFG_PATH" >&2
  echo "[HINT] Run this script directly on the Qidi Q2 printer via SSH." >&2
  exit 1
fi

python3 - "$CFG_PATH" "$DRY_RUN" "$RESTORE" << 'PYEOF'
import difflib
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path

cfg = Path(sys.argv[1])
dry_run = sys.argv[2] == "1"
restore = sys.argv[3] == "1"
txt = cfg.read_text(encoding="utf-8")

if restore:
    backups = sorted(
        cfg.parent.glob(f"{cfg.name}.bak_ooze_*"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not backups:
        print(f"[ERR] No backup files ({cfg.name}.bak_ooze_*) found in {cfg.parent}", file=sys.stderr)
        sys.exit(1)
    latest = backups[0]
    bak_txt = latest.read_text(encoding="utf-8")
    if bak_txt == txt:
        print(f"[OK] {cfg.name} already matches latest backup ({latest.name}) — nothing to restore.")
        sys.exit(0)
    diff = "".join(
        difflib.unified_diff(
            txt.splitlines(keepends=True),
            bak_txt.splitlines(keepends=True),
            fromfile=f"{cfg.name} (current)",
            tofile=f"{latest.name} (restore)",
        )
    )
    if dry_run:
        print(f"[DRY-RUN] Would restore from {latest}:\n")
        print(diff)
        sys.exit(0)
    shutil.copy2(latest, cfg)
    print(f"[OK] Restored {cfg} from {latest}\n")
    print(diff)
    print("Run FIRMWARE_RESTART (or: curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart)")
    sys.exit(0)

# 1. CLEAR_NOZZLE retraction block
re_old_retract = re.compile(
    r"(?m)^([ \t]*)G92[ \t]+E0[ \t]*\r?\n"
    r"[ \t]*G1[ \t]+E-2[ \t]+F200[ \t]*\r?\n"
    r"[ \t]*M400[ \t]*$"
)
re_new_retract = re.compile(r"(?m)^[ \t]*G1[ \t]+E-4[ \t]+F1800[ \t]*$")

# 2. EXTRUSION_AND_FLUSH retraction block (before M106 S255 + G4 P5000)
re_old_flush = re.compile(
    r"(?m)^([ \t]*)G1[ \t]+E-1[ \t]+F1800[ \t]*\r?\n"
    r"([ \t]*M400[ \t]*\r?\n"
    r"[ \t]*M106[ \t]+S255[ \t]*\r?\n"
    r"[ \t]*M400[ \t]*\r?\n"
    r"[ \t]*G4[ \t]+P5000[ \t]*)$"
)
re_new_flush = re.compile(
    r"(?m)^[ \t]*G1[ \t]+E-3[ \t]+F1800[ \t]*\r?\n"
    r"[ \t]*M400[ \t]*\r?\n"
    r"[ \t]*M106[ \t]+S255[ \t]*$"
)

# 3. PRINT_START final heating block (G29 -> park over bed -> M109)
re_old_start = re.compile(
    r"(?m)^([ \t]*)G29[ \t]*\r?\n"
    r"[ \t]*G0[ \t]+Z50[ \t]+F600[ \t]*\r?\n"
    r"[ \t]*G0[ \t]+X260[ \t]+Y5[ \t]+F30000[ \t]*\r?\n"
    r"([ \t]*\{%[ \t]*if[ \t]+[^\n]*enable_box[^\n]*%\}[ \t]*\r?\n"
    r"[ \t]*BUFFER_MONITORING[ \t]+ENABLE=1[ \t]*\r?\n"
    r"[ \t]*\{%[ \t]*endif[ \t]*%\}[ \t]*\r?\n)"
    r"[ \t]*M191[ \t]+S\{chambertemp\}[ \t]*\r?\n"
    r"[ \t]*M109[ \t]+S\{hotendtemp\}[ \t]*\r?\n"
    r"[ \t]*M204[ \t]+S10000[ \t]*$"
)
re_new_start = re.compile(
    r"(?m)^[ \t]*G29[ \t]*\r?\n[ \t]*MOVE_TO_TRASH[ \t]*$"
)

has_old_retract = bool(re_old_retract.search(txt))
has_new_retract = bool(re_new_retract.search(txt))
has_old_flush = bool(re_old_flush.search(txt))
has_new_flush = bool(re_new_flush.search(txt))
has_old_start = bool(re_old_start.search(txt))
has_new_start = bool(re_new_start.search(txt))

if has_new_retract and has_new_flush and has_new_start:
    print("[OK] Patch is already applied — nothing to do.")
    sys.exit(0)

missing = []
if not has_old_retract and not has_new_retract:
    missing.append("CLEAR_NOZZLE retraction block")
if not has_old_flush and not has_new_flush:
    missing.append("EXTRUSION_AND_FLUSH retraction block")
if not has_old_start and not has_new_start:
    missing.append("PRINT_START final heating block")

if missing:
    print(f"[ERR] Expected stock Qidi Q2 macro block(s) not found: {', '.join(missing)}", file=sys.stderr)
    print("[ERR] File was not modified.", file=sys.stderr)
    sys.exit(2)

updated = txt
if has_old_retract:
    updated = re_old_retract.sub(
        lambda m: f"{m.group(1)}G92 E0\n{m.group(1)}G1 E-4 F1800\n{m.group(1)}M400",
        updated,
        count=1,
    )
if has_old_flush:
    updated = re_old_flush.sub(
        lambda m: f"{m.group(1)}G1 E-3 F1800\n{m.group(2)}",
        updated,
        count=1,
    )
if has_old_start:
    def _repl_start(m):
        ind = m.group(1)
        buf_blk = m.group(2).rstrip("\r\n")
        return (
            f"{ind}G29\n"
            f"{ind}MOVE_TO_TRASH\n"
            f"{buf_blk}\n"
            f"{ind}M191 S{{chambertemp}}\n"
            f"{ind}M109 S{{hotendtemp}}\n"
            f"{ind}G92 E0\n"
            f"{ind}G1 E-1.5 F1800\n"
            f"{ind}G1 X103 F5000\n"
            f"{ind}G1 X90 F5000\n"
            f"{ind}G1 X125 F15000\n"
            f"{ind}G0 X260 Y5 F30000\n"
            f"{ind}M204 S10000"
        )
    updated = re_old_start.sub(_repl_start, updated, count=1)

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
