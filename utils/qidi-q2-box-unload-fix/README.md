# Qidi Q2 (+ Qidi Box + Spoolman AIO) — `UNLOAD_T0..T3` Fix

Fixes `QDE_004_006: Extruder loading failure` during multi-color tool changes (e.g. `T0 -> T1`) after installing the Spoolman AIO Qidi Box integration.

## Root Cause

The Spoolman AIO installer comments out `[gcode_macro T0]`–`[gcode_macro T3]` in `box1.cfg` with `## AIO_DISABLED:` and replaces them in `spoolman_qidi_box1.cfg`. Due to an overly broad match, it also comments out `[gcode_macro UNLOAD_T0]`–`[gcode_macro UNLOAD_T3]` without redefining them. During a tool change, Klipper silently ignores `UNLOAD_T0`, leaves the previous filament in the extruder, and immediately fails with `QDE_004_006` when `T1` tries to load into an occupied hotend.

## What This Script Changes

| Target | Change | Purpose |
| :--- | :--- | :--- |
| `box1.cfg` (`UNLOAD_T0`–`UNLOAD_T3`) | Removes `## AIO_DISABLED:` prefix | Restores filament unloading before loading the next slot |
| `box1.cfg` (`T0`–`T3`) | Left untouched (`## AIO_DISABLED:`) | Keeps Spoolman active-spool tracking in `spoolman_qidi_box1.cfg` working |

## Usage

> **IMPORTANT:** Run directly **on the Qidi Q2 printer via SSH** (not on the Orclipper host), when no print is active.

```bash
# Preview changes without modifying box1.cfg
bash fix_box_unload.sh --dry-run

# Apply patch (creates timestamped .bak_box_unload_* backup and .box_unload_*.patch diff)
bash fix_box_unload.sh

# Restart Klipper firmware to load the restored macros
curl -s -X POST http://127.0.0.1:7125/printer/firmware_restart
```

## Restoring

```bash
# Reverse-apply only the saved .patch (preserves unrelated edits in box1.cfg)
bash fix_box_unload.sh --restore

# Or overwrite box1.cfg from the latest full backup
bash fix_box_unload.sh --restore-full
```

Set `CFG_PATH=/path/to/box1.cfg` if your Klipper config is stored in a non-default location.
