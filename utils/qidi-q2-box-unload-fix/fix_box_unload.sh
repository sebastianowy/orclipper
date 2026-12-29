#!/usr/bin/env bash
# Qidi Q2 (+ Qidi Box + Spoolman AIO) Klipper macro patch:
# - Re-enables [gcode_macro UNLOAD_T0]..[gcode_macro UNLOAD_T3] in box1.cfg that were
#   accidentally commented out with "## AIO_DISABLED:" by the Spoolman AIO installer
# - Leaves [gcode_macro T0]..[gcode_macro T3] disabled in box1.cfg so Spoolman's
#   overrides in spoolman_qidi_box1.cfg keep tracking active spools
# - Prevents QDE_004_006 (Extruder loading failure) on multi-color tool changes (e.g. T0 -> T1)
#
# Idempotent: safe to run on configs that are already fixed or partially fixed.
# Saves both a full backup (*.bak_box_unload_*) and a unified diff (*.box_unload_*.patch).
# --restore reverses only the saved .patch (preserving other edits in box1.cfg).
# --restore-full overwrites box1.cfg from the latest full .bak_box_unload_* backup.
#
# IMPORTANT: Run this script directly ON THE PRINTER via SSH (not on the Orclipper host),
# when no print is active.
# Usage: bash fix_box_unload.sh [--dry-run] [--restore | --restore-full]

set -euo pipefail

CFG_PATH="${CFG_PATH:-$HOME/printer_data/config/box1.cfg}"
DRY_RUN=0
RESTORE_MODE=""

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --restore) RESTORE_MODE="patch" ;;
    --restore-full) RESTORE_MODE="full" ;;
    -h|--help)
      echo "Usage: bash fix_box_unload.sh [--dry-run] [--restore | --restore-full]"
      echo "  --dry-run       Preview changes without modifying files"
      echo "  --restore       Reverse-apply the latest .box_unload_*.patch (preserves other edits)"
      echo "  --restore-full  Overwrite config from the latest full .bak_box_unload_* backup"
      exit 0
      ;;
    *)
      echo "[ERR] Unknown option: $arg" >&2
      echo "Usage: bash fix_box_unload.sh [--dry-run] [--restore | --restore-full]" >&2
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
        cfg.parent.glob(f"{cfg.name}.box_unload_*.patch"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not patches:
        print(
            f"[ERR] No patch files ({cfg.name}.box_unload_*.patch) found in {cfg.parent}.\n"
            f"[HINT] Use --restore-full to restore from a full .bak_box_unload_* backup.",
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
        cfg.parent.glob(f"{cfg.name}.bak_box_unload_*"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not backups:
        print(f"[ERR] No backup files ({cfg.name}.bak_box_unload_*) found in {cfg.parent}", file=sys.stderr)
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

targets = [f"UNLOAD_T{i}" for i in range(4)]
active = {
    name
    for name in targets
    if re.search(rf"(?m)^\[gcode_macro[ \t]+{name}\][ \t]*$", txt)
}
disabled = {
    name
    for name in targets
    if re.search(rf"(?m)^#{{1,2}}[ \t]*AIO_DISABLED:[ \t]*\[gcode_macro[ \t]+{name}\][ \t]*$", txt)
}

if len(active) == len(targets):
    print("[OK] UNLOAD_T0..UNLOAD_T3 are already active — nothing to do.")
    sys.exit(0)

missing = [name for name in targets if name not in active and name not in disabled]
if missing:
    print(
        f"[ERR] Expected macro block(s) not found in {cfg.name}: {', '.join(missing)}",
        file=sys.stderr,
    )
    print("[ERR] File was not modified.", file=sys.stderr)
    sys.exit(2)

lines = txt.splitlines(keepends=True)
out = []
in_target_unload = False
re_aio_prefix = re.compile(r"^#{1,2}[ \t]*AIO_DISABLED:")
re_target_start = re.compile(
    r"^#{1,2}[ \t]*AIO_DISABLED:[ \t]*\[gcode_macro[ \t]+UNLOAD_T[0-3]\][ \t]*\r?$"
)
re_other_aio_sec = re.compile(r"^#{1,2}[ \t]*AIO_DISABLED:[ \t]*\[")

for ln in lines:
    if re_target_start.match(ln):
        in_target_unload = True
    elif in_target_unload and (not re_aio_prefix.match(ln) or re_other_aio_sec.match(ln)):
        in_target_unload = False

    if in_target_unload:
        out.append(re.sub(r"^#{1,2}[ \t]*AIO_DISABLED: ?", "", ln))
    else:
        out.append(ln)

updated = "".join(out)
diff = "".join(
    difflib.unified_diff(
        lines,
        out,
        fromfile=f"{cfg.name} (before)",
        tofile=f"{cfg.name} (after)",
    )
)

# Check if any other non-T0..T3 sections remain AIO_DISABLED
other_disabled = []
for m in re.finditer(r"(?m)^#{1,2}[ \t]*AIO_DISABLED:[ \t]*(\[[^\]]+\])", updated):
    sec = m.group(1)
    if not re.match(r"^\[gcode_macro[ \t]+T[0-3]\]$", sec):
        other_disabled.append(sec)

if dry_run:
    print("[DRY-RUN] Planned changes:\n")
    print(diff)
    if other_disabled:
        print(f"[WARN] Other AIO_DISABLED sections remain in {cfg.name}: {', '.join(other_disabled)}")
    sys.exit(0)

ts = datetime.now().strftime("%Y%m%d_%H%M%S")
bak = cfg.with_name(f"{cfg.name}.bak_box_unload_{ts}")
patch_file = cfg.with_name(f"{cfg.name}.box_unload_{ts}.patch")

shutil.copy2(cfg, bak)
patch_file.write_text(diff, encoding="utf-8")
cfg.write_text(updated, encoding="utf-8")

print(f"[OK] Full backup: {bak}")
print(f"[OK] Saved diff:  {patch_file}")
print(f"[OK] Patched:     {cfg}\n")
print(diff)
if other_disabled:
    print(f"[WARN] Other AIO_DISABLED sections remain in {cfg.name}: {', '.join(other_disabled)}")
print("Run FIRMWARE_RESTART (or: curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart)")
PYEOF
