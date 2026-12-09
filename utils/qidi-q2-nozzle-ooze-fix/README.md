# Qidi Q2 — Nozzle Ooze & Color-Change Debris Fix

> **Where to run:** Execute this script **directly on the Qidi Q2 printer via SSH** (not on the Orclipper Docker host), while no print is active.

## Problem
On stock Qidi Q2 firmware (especially when using **Qidi Box** filament changes), two things in `~/printer_data/config/gcode_macro.cfg` often cause stray filament blobs or streaks of the previous color to drop onto the build plate:

1. **`PRINT_START` heats the nozzle to full printing temperature (`M109`) while parked over the bed** (`X260 Y5 Z50`), letting filament ooze and drop during the first travel move.
2. **`CLEAR_NOZZLE` uses a slow, shallow retraction** (`G1 E-2 F200`) after purging 85 mm of filament, leaving pressure in the nozzle.

## What `fix_ooze.sh` does
- Creates a timestamped backup (`gcode_macro.cfg.bak_ooze_YYYYMMDD_HHMMSS`).
- Updates `CLEAR_NOZZLE` retraction from `G1 E-2 F200` to `G1 E-4 F1800`.
- Updates `EXTRUSION_AND_FLUSH` retraction before the 5 s cool dwell from `G1 E-1 F1800` to `G1 E-3 F1800`.
- Moves final `M109` heating in `PRINT_START` over the trash chute (`MOVE_TO_TRASH`) and adds a short retract + wipe before moving to the bed.
- Prints a `diff` of the applied changes.

> Safe to re-run: if the patch is already applied, the script exits cleanly without modifying anything.

## Usage (SSH into the printer)

```bash
# Optional: preview changes without modifying files
bash fix_ooze.sh --dry-run

# Apply patch (creates automatic backup)
bash fix_ooze.sh
```

Afterwards, run `FIRMWARE_RESTART` from Fluidd/Mainsail or:

```bash
curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart
```

## Rollback

Restore the latest backup directly with `--restore` (use `--restore --dry-run` to preview first) and restart Klipper:

```bash
bash fix_ooze.sh --restore
curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart
```
