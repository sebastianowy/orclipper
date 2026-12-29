#!/usr/bin/env bash
# Qidi Q2 (+ Qidi Box) Klipper macro patch:
# - Reduces CLEAR_NOZZLE purge volume (G1 E80 F300 -> G1 E30 F300) to prevent
#   overfilling the trash chute when EXTRUSION_AND_FLUSH already runs in PRINT_START
# - Lowers CLEAR_NOZZLE first wipe threshold (hotendtemp-30 -> hotendtemp-45)
#   so PLA+ cools further before wiping and does not drag blobs onto the bed
#
# Saves both a full backup (*.bak_clear_nozzle_*) and a unified diff (*.clear_nozzle_*.patch).
# --restore reverses only the saved .patch (preserving other edits in gcode_macro.cfg).
# --restore-full overwrites gcode_macro.cfg from the latest full .bak_clear_nozzle_* backup.
#
# IMPORTANT: Run this script directly ON THE PRINTER via SSH (not on the Orclipper host),
# when no print is active.
# Usage: bash fix_clear_nozzle.sh [--dry-run] [--restore | --restore-full]

set -euo pipefail

CFG_PATH="${CFG_PATH:-$HOME/printer_data/config/gcode_macro.cfg}"
DRY_RUN=0
RESTORE_MODE=""

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --restore) RESTORE_MODE="patch" ;;
    --restore-full) RESTORE_MODE="full" ;;
    -h|--help)
      echo "Usage: bash fix_clear_nozzle.sh [--dry-run] [--restore | --restore-full]"
      echo "  --dry-run       Preview changes without modifying files"
      echo "  --restore       Reverse-apply the latest .clear_nozzle_*.patch (preserves other edits)"
      echo "  --restore-full  Overwrite config from the latest full .bak_clear_nozzle_* backup"
      exit 0
      ;;
    *)
      echo "[ERR] Unknown option: $arg" >&2
      echo "Usage: bash fix_clear_nozzle.sh [--dry-run] [--restore | --restore-full]" >&2
      exit 1
      ;;
  esac
done

if [[ ! -f "$CFG_PATH" ]]; then
  echo "[ERR] Config file not found: $CFG_PATH" >&2
  echo "[HINT] Run this script directly on the Qidi Q2 printer via SSH." >&2
  exit 1
fi

python3 - "$CFG_PATH" "$DRY_RUN" "$RESTORE_MODE" << 'PYEOF'
import difflib
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path

cfg = Path(sys.argv[1])
dry_run = sys.argv[2] == "1"
restore_mode = sys.argv[3]
txt = cfg.read_text(encoding="utf-8")


def reverse_apply_unified_diff(content: str, patch_text: str) -> str:
    """Reverse-apply a unified diff in pure Python, preserving unrelated edits."""
    lines = content.splitlines(keepends=True)
    hunks = []
    cur = None
    for raw in patch_text.splitlines(keepends=True):
        if raw.startswith(("--- ", "+++ ")):
            continue
        if raw.startswith("@@ "):
            if cur:
                hunks.append(cur)
            m = re.match(r"^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@", raw)
            if not m:
                raise ValueError(f"Invalid hunk header: {raw.strip()}")
            cur = {"new_start": int(m.group(1)), "lines": []}
        elif cur is not None:
            if raw.startswith("\\ No newline"):
                continue
            cur["lines"].append(raw)
    if cur:
        hunks.append(cur)
    if not hunks:
        raise ValueError("No hunks found in patch file")

    # Apply from bottom to top so line indices above stay valid
    for hunk in reversed(hunks):
        after_seq = [ln[1:] for ln in hunk["lines"] if ln.startswith((" ", "+"))]
        before_seq = [ln[1:] for ln in hunk["lines"] if ln.startswith((" ", "-"))]
        if not after_seq:
            raise ValueError("Empty target hunk in patch")

        hint = max(0, hunk["new_start"] - 1)
        n = len(after_seq)
        match_idx = None

        # Search near expected line first, then anywhere in file
        candidates = sorted(
            range(0, max(0, len(lines) - n + 1)),
            key=lambda i: abs(i - hint),
        )
        for i in candidates:
            if lines[i : i + n] == after_seq:
                match_idx = i
                break

        if match_idx is None:
            raise ValueError(
                f"Hunk around line {hunk['new_start']} does not match current file "
                "(block may have been modified or already reverted)."
            )
        lines[match_idx : match_idx + n] = before_seq

    return "".join(lines)


if restore_mode == "patch":
    patches = sorted(
        cfg.parent.glob(f"{cfg.name}.clear_nozzle_*.patch"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not patches:
        print(
            f"[ERR] No patch files ({cfg.name}.clear_nozzle_*.patch) found in {cfg.parent}.\n"
            f"[HINT] Use --restore-full to restore from a full .bak_clear_nozzle_* backup.",
            file=sys.stderr,
        )
        sys.exit(1)
    latest_patch = patches[0]
    patch_txt = latest_patch.read_text(encoding="utf-8")
    try:
        reverted = reverse_apply_unified_diff(txt, patch_txt)
    except ValueError as e:
        print(f"[ERR] Cannot cleanly reverse-apply {latest_patch.name}: {e}", file=sys.stderr)
        print("[HINT] Other edits were NOT touched. Use --restore-full to force full backup restore.", file=sys.stderr)
        sys.exit(2)

    diff = "".join(
        difflib.unified_diff(
            txt.splitlines(keepends=True),
            reverted.splitlines(keepends=True),
            fromfile=f"{cfg.name} (current)",
            tofile=f"{cfg.name} (after reversing {latest_patch.name})",
        )
    )
    if dry_run:
        print(f"[DRY-RUN] Would reverse-apply {latest_patch.name} (other edits preserved):\n")
        print(diff)
        sys.exit(0)

    cfg.write_text(reverted, encoding="utf-8")
    print(f"[OK] Reverse-applied {latest_patch.name} -> {cfg} (other edits preserved)\n")
    print(diff)
    print("Run FIRMWARE_RESTART (or: curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart)")
    sys.exit(0)

if restore_mode == "full":
    backups = sorted(
        cfg.parent.glob(f"{cfg.name}.bak_clear_nozzle_*"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not backups:
        print(f"[ERR] No backup files ({cfg.name}.bak_clear_nozzle_*) found in {cfg.parent}", file=sys.stderr)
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
            tofile=f"{latest.name} (full restore)",
        )
    )
    if dry_run:
        print(f"[DRY-RUN] Would overwrite from full backup {latest}:\n")
        print(diff)
        sys.exit(0)
    shutil.copy2(latest, cfg)
    print(f"[OK] Restored full backup {latest} -> {cfg}\n")
    print(diff)
    print("Run FIRMWARE_RESTART (or: curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart)")
    sys.exit(0)

# Scope changes strictly to [gcode_macro CLEAR_NOZZLE]
m_macro = re.search(r"(?ms)^\[gcode_macro[ \t]+CLEAR_NOZZLE\][^\n]*\n.*?(?=^\[|\Z)", txt)
if not m_macro:
    print("[ERR] Section [gcode_macro CLEAR_NOZZLE] not found.", file=sys.stderr)
    print("[ERR] File was not modified.", file=sys.stderr)
    sys.exit(2)

block = m_macro.group(0)

# 1. CLEAR_NOZZLE purge volume (G1 E80 F300 -> G1 E30 F300)
re_old_purge = re.compile(
    r"(?m)^([ \t]*)G92[ \t]+E0[ \t]*\r?\n"
    r"[ \t]*G1[ \t]+E80[ \t]+F300[ \t]*$"
)
re_new_purge = re.compile(
    r"(?m)^[ \t]*G92[ \t]+E0[ \t]*\r?\n"
    r"[ \t]*G1[ \t]+E30[ \t]+F300[ \t]*$"
)

# 2. CLEAR_NOZZLE first wipe cooldown threshold (hotendtemp-30 -> hotendtemp-45)
re_old_temp = re.compile(
    r"(?m)^([ \t]*)TEMPERATURE_WAIT[ \t]+SENSOR=extruder[ \t]+MAXIMUM=\{hotendtemp-30\}[ \t]*$"
)
re_new_temp = re.compile(
    r"(?m)^[ \t]*TEMPERATURE_WAIT[ \t]+SENSOR=extruder[ \t]+MAXIMUM=\{hotendtemp-45\}[ \t]*$"
)

has_old_purge = bool(re_old_purge.search(block))
has_new_purge = bool(re_new_purge.search(block))
has_old_temp = bool(re_old_temp.search(block))
has_new_temp = bool(re_new_temp.search(block))

if has_new_purge and has_new_temp:
    print("[OK] Patch is already applied — nothing to do.")
    sys.exit(0)

missing = []
if not has_old_purge and not has_new_purge:
    missing.append("CLEAR_NOZZLE purge block (G1 E80 F300)")
if not has_old_temp and not has_new_temp:
    missing.append("CLEAR_NOZZLE wipe threshold (MAXIMUM={hotendtemp-30})")

if missing:
    print(f"[ERR] Expected stock Qidi Q2 macro block(s) not found: {', '.join(missing)}", file=sys.stderr)
    print("[ERR] File was not modified.", file=sys.stderr)
    sys.exit(2)

new_block = block
if has_old_purge:
    new_block = re_old_purge.sub(
        lambda m: f"{m.group(1)}G92 E0\n{m.group(1)}G1 E30 F300",
        new_block,
        count=1,
    )
if has_old_temp:
    new_block = re_old_temp.sub(
        lambda m: f"{m.group(1)}TEMPERATURE_WAIT SENSOR=extruder MAXIMUM={{hotendtemp-45}}",
        new_block,
        count=1,
    )

updated = txt[:m_macro.start()] + new_block + txt[m_macro.end():]

# Use n=1 context lines so saved hunks do not overlap with fix_ooze.sh's retraction line
diff = "".join(
    difflib.unified_diff(
        txt.splitlines(keepends=True),
        updated.splitlines(keepends=True),
        fromfile=f"{cfg.name} (before)",
        tofile=f"{cfg.name} (after)",
        n=1,
    )
)

if dry_run:
    print("[DRY-RUN] Planned changes:\n")
    print(diff)
    sys.exit(0)

ts = datetime.now().strftime("%Y%m%d_%H%M%S")
bak = cfg.with_name(f"{cfg.name}.bak_clear_nozzle_{ts}")
patch_file = cfg.with_name(f"{cfg.name}.clear_nozzle_{ts}.patch")

shutil.copy2(cfg, bak)
patch_file.write_text(diff, encoding="utf-8")
cfg.write_text(updated, encoding="utf-8")

print(f"[OK] Full backup: {bak}")
print(f"[OK] Saved diff:  {patch_file}")
print(f"[OK] Patched:     {cfg}\n")
print(diff)
print("Run FIRMWARE_RESTART (or: curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart)")
PYEOF