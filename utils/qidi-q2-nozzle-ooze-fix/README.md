# Qidi Q2 (+ Qidi Box) — Nozzle Ooze & `CLEAR_NOZZLE` Fix

Standalone Klipper macro patch for `gcode_macro.cfg` that reduces filament oozing and startup PLA+ blobs dragged onto the build plate.

It is safe to run on both **stock Qidi Q2 configs** and configs **already patched by an earlier version** of `fix_ooze.sh` — the script checks each macro block independently and applies only the missing changes.

## What It Changes in `gcode_macro.cfg`

| Macro | Stock | Patched | Effect |
| :--- | :--- | :--- | :--- |
| `CLEAR_NOZZLE` | `G1 E80 F300` | `G1 E30 F300` | Trims redundant purge volume after `EXTRUSION_AND_FLUSH` so the trash chute does not overfill |
| `CLEAR_NOZZLE` | `G1 E-2 F200` | `G1 E-4 F1800` | Faster, deeper retraction right after purge to relieve nozzle pressure |
| `CLEAR_NOZZLE` | `MAXIMUM={hotendtemp-30}` | `MAXIMUM={hotendtemp-45}` | Starts the first wipe at ~170°C instead of 185°C (for 215°C PLA+) so filament does not stretch into a blob |
| `EXTRUSION_AND_FLUSH` | `G1 E-1 F1800` | `G1 E-3 F1800` | Stronger retraction before the 5 s cooling dwell during tool changes |
| `PRINT_START` | Parks over bed before `M109` | Moves over trash chute (`MOVE_TO_TRASH`), heats, retracts & wipes | Prevents oozing onto the print bed during final hotend heating after `G29` |

## Usage on the Printer (SSH)

> **IMPORTANT:** Run this script directly **on the Qidi Q2 printer via SSH** (not on the Orclipper host), when no print is active.

```bash
# Preview planned changes without modifying files
bash fix_ooze.sh --dry-run

# Apply the patch (saves both a full backup and a unified .patch file)
bash fix_ooze.sh

# Reverse-apply only the latest .ooze_*.patch (preserves other manual edits)
bash fix_ooze.sh --restore

# Overwrite gcode_macro.cfg from the latest full .bak_ooze_* backup
bash fix_ooze.sh --restore-full
```

After applying or restoring, restart Klipper firmware in Fluidd (`FIRMWARE_RESTART`) or run:

```bash
curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart
```

### Environment Variables

* `CFG_PATH` — path to `gcode_macro.cfg` (default: `~/printer_data/config/gcode_macro.cfg`).