# Qidi Q2 — Nozzle Ooze & Color-Change Debris Fix

## Problem
On stock Qidi Q2 firmware (especially when using **Qidi Box** filament changes), two things in `~/printer_data/config/gcode_macro.cfg` often cause stray filament blobs or streaks of the previous color to drop onto the build plate:

1. **`PRINT_START` heats the nozzle to full printing temperature (`M109`) while parked over the bed** (`X260 Y5 Z50`), letting filament ooze and drop during the first travel move.
2. **`CLEAR_NOZZLE` uses a slow, shallow retraction** (`G1 E-2 F200`) after purging 85 mm of filament, leaving pressure in the nozzle.

## What `fix_ooze.sh` does
- Creates a timestamped backup (`gcode_macro.cfg.bak_ooze_YYYYMMDD_HHMMSS`).
- Updates `CLEAR_NOZZLE` retraction from `G1 E-2 F200` to `G1 E-4 F1800`.
- Moves final `M109` heating in `PRINT_START` over the trash chute (`MOVE_TO_TRASH`) and adds a short retract + wipe before moving to the bed.
- Prints a `diff` of the applied changes.

> Safe to re-run: if the patch is already applied, the script exits cleanly without modifying anything.

## Usage (via SSH on the printer)

Run when **no print is active**:

```bash
# Optional: preview without modifying files
bash fix_ooze.sh --dry-run

# Apply patch (creates automatic backup)
bash fix_ooze.sh
```

Afterwards, run `FIRMWARE_RESTART` from Fluidd/Mainsail or:

```bash
curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart
```

## Rollback

Restore the latest backup and restart Klipper:

```bash
cp "$(ls -t ~/printer_data/config/gcode_macro.cfg.bak_ooze_* | head -n1)" ~/printer_data/config/gcode_macro.cfg
curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart
```
