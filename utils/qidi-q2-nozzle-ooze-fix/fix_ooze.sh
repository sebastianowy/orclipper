#!/usr/bin/env bash
# Qidi Q2 (+ Qidi Box) Klipper macro patch:
# - Reduces CLEAR_NOZZLE purge volume (G1 E80 F300 -> G1 E30 F300)
# - Improves CLEAR_NOZZLE retraction after purge (E-2 F200 -> E-4 F1800)
# - Lowers CLEAR_NOZZLE first wipe threshold (hotendtemp-30 -> hotendtemp-45)
# - Improves EXTRUSION_AND_FLUSH retraction before 5s cool dwell (E-1 F1800 -> E-3 F1800)
# - Moves final M109 heating in PRINT_START over the trash chute with a wipe
#
# Idempotent: works on both stock configs and configs already patched by an earlier fix_ooze.sh.
# Saves both a full backup (*.bak_ooze_*) and a unified diff (*.ooze_*.patch).
# --restore reverses only the saved .patch (preserving other edits in gcode_macro.cfg).
# --restore-full overwrites gcode_macro.cfg from the latest full .bak_ooze_* backup.
#
# IMPORTANT: Run this script directly ON THE PRINTER via SSH (not on the Orclipper host),
# when no print is active.
# Usage: bash fix_ooze.sh [--dry-run] [--restore | --restore-full]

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
      echo "Usage: bash fix_ooze.sh [--dry-run] [--restore | --restore-full]"
      echo "  --dry-run       Preview changes without modifying files"
      echo "  --restore       Reverse-apply the latest .ooze_*.patch (preserves other edits)"
      echo "  --restore-full  Overwrite config from the latest full .bak_ooze_* backup"
      exit 0
      ;;
    *)
      echo "[ERR] Unknown option: $arg" >&2
      echo "Usage: bash fix_ooze.sh [--dry-run] [--restore | --restore-full]" >&2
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
        cfg.parent.glob(f"{cfg.name}.ooze_*.patch"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not patches:
        print(
            f"[ERR] No patch files ({cfg.name}.ooze_*.patch) found in {cfg.parent}.\n"
            f"[HINT] Use --restore-full to restore from a full .bak_ooze_* backup.",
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

# Locate [gcode_macro CLEAR_NOZZLE] to scope CLEAR_NOZZLE-specific edits
m_clear = re.search(r"(?ms)^\[gcode_macro[ \t]+CLEAR_NOZZLE\][^\n]*\n.*?(?=^\[|\Z)", txt)
if not m_clear:
    print("[ERR] Section [gcode_macro CLEAR_NOZZLE] not found.", file=sys.stderr)
    print("[ERR] File was not modified.", file=sys.stderr)
    sys.exit(2)

clear_block = m_clear.group(0)

# 1. CLEAR_NOZZLE purge volume (G1 E80 F300 -> G1 E30 F300)
re_old_purge = re.compile(
    r"(?m)^([ \t]*)G92[ \t]+E0[ \t]*\r?\n"
    r"[ \t]*G1[ \t]+E80[ \t]+F300[ \t]*$"
)
re_new_purge = re.compile(
    r"(?m)^[ \t]*G92[ \t]+E0[ \t]*\r?\n"
    r"[ \t]*G1[ \t]+E30[ \t]+F300[ \t]*$"
)

# 2. CLEAR_NOZZLE retraction block (G1 E-2 F200 -> G1 E-4 F1800)
re_old_retract = re.compile(
    r"(?m)^([ \t]*)G92[ \t]+E0[ \t]*\r?\n"
    r"[ \t]*G1[ \t]+E-2[ \t]+F200[ \t]*\r?\n"
    r"[ \t]*M400[ \t]*$"
)
re_new_retract = re.compile(r"(?m)^[ \t]*G1[ \t]+E-4[ \t]+F1800[ \t]*$")

# 3. CLEAR_NOZZLE first wipe cooldown threshold (hotendtemp-30 -> hotendtemp-45)
re_old_temp = re.compile(
    r"(?m)^([ \t]*)TEMPERATURE_WAIT[ \t]+SENSOR=extruder[ \t]+MAXIMUM=\{hotendtemp-30\}[ \t]*$"
)
re_new_temp = re.compile(
    r"(?m)^[ \t]*TEMPERATURE_WAIT[ \t]+SENSOR=extruder[ \t]+MAXIMUM=\{hotendtemp-45\}[ \t]*$"
)

# 4. EXTRUSION_AND_FLUSH retraction block (before M106 S255 + G4 P5000)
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

# 5. PRINT_START final heating block (G29 -> park over bed -> M109)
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

has_old_purge = bool(re_old_purge.search(clear_block))
has_new_purge = bool(re_new_purge.search(clear_block))
has_old_retract = bool(re_old_retract.search(clear_block))
has_new_retract = bool(re_new_retract.search(clear_block))
has_old_temp = bool(re_old_temp.search(clear_block))
has_new_temp = bool(re_new_temp.search(clear_block))
has_old_flush = bool(re_old_flush.search(txt))
has_new_flush = bool(re_new_flush.search(txt))
has_old_start = bool(re_old_start.search(txt))
has_new_start = bool(re_new_start.search(txt))

if has_new_purge and has_new_retract and has_new_temp and has_new_flush and has_new_start:
    print("[OK] Patch is already applied — nothing to do.")
    sys.exit(0)

missing = []
if not has_old_purge and not has_new_purge:
    missing.append("CLEAR_NOZZLE purge block (G1 E80 F300)")
if not has_old_retract and not has_new_retract:
    missing.append("CLEAR_NOZZLE retraction block")
if not has_old_temp and not has_new_temp:
    missing.append("CLEAR_NOZZLE wipe threshold (MAXIMUM={hotendtemp-30})")
if not has_old_flush and not has_new_flush:
    missing.append("EXTRUSION_AND_FLUSH retraction block")
if not has_old_start and not has_new_start:
    missing.append("PRINT_START final heating block")

if missing:
    print(f"[ERR] Expected stock Qidi Q2 macro block(s) not found: {', '.join(missing)}", file=sys.stderr)
    print("[ERR] File was not modified.", file=sys.stderr)
    sys.exit(2)

new_clear_block = clear_block
if has_old_purge:
    new_clear_block = re_old_purge.sub(
        lambda m: f"{m.group(1)}G92 E0\n{m.group(1)}G1 E30 F300",
        new_clear_block,
        count=1,
    )
if has_old_retract:
    new_clear_block = re_old_retract.sub(
        lambda m: f"{m.group(1)}G92 E0\n{m.group(1)}G1 E-4 F1800\n{m.group(1)}M400",
        new_clear_block,
        count=1,
    )
if has_old_temp:
    new_clear_block = re_old_temp.sub(
        lambda m: f"{m.group(1)}TEMPERATURE_WAIT SENSOR=extruder MAXIMUM={{hotendtemp-45}}",
        new_clear_block,
        count=1,
    )

updated = txt[:m_clear.start()] + new_clear_block + txt[m_clear.end():]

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

ts = datetime.now().strftime("%Y%m%d_%H%M%S")
bak = cfg.with_name(f"{cfg.name}.bak_ooze_{ts}")
patch_file = cfg.with_name(f"{cfg.name}.ooze_{ts}.patch")

shutil.copy2(cfg, bak)
patch_file.write_text(diff, encoding="utf-8")
cfg.write_text(updated, encoding="utf-8")

print(f"[OK] Full backup: {bak}")
print(f"[OK] Saved diff:  {patch_file}")
print(f"[OK] Patched:     {cfg}\n")
print(diff)
print("Run FIRMWARE_RESTART (or: curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart)")
PYEOF
