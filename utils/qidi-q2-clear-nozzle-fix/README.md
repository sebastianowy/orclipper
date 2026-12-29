# Qidi Q2 — `CLEAR_NOZZLE` Fix (Reduced Startup Stringing / PLA+ Ooze)

Reduces excessive purge volume in `[gcode_macro CLEAR_NOZZLE]` and lowers the temperature threshold for the first nozzle wipe pass so PLA+ strings do not get dragged across the wiper onto the build plate at print start.

## Changes in `gcode_macro.cfg`

The script modifies only two lines inside `[gcode_macro CLEAR_NOZZLE]`:

| Parameter | Stock | Patched | Effect |
| :--- | :--- | :--- | :--- |
| Purge chute extrusion | `G1 E80 F300` | `G1 E30 F300` | Prevents overfilling the purge chute after `EXTRUSION_AND_FLUSH` |
| 1st wipe temperature | `MAXIMUM={hotendtemp-30}` | `MAXIMUM={hotendtemp-45}` | Starts wiping at ~170°C instead of 185°C (for 215°C), when PLA+ no longer stretches into a long tail |

## Usage on the Printer (SSH)

```bash
chmod +x fix_clear_nozzle.sh
./fix_clear_nozzle.sh apply     # creates original backup, applies patch, and triggers FIRMWARE_RESTART
./fix_clear_nozzle.sh status    # checks current macro and backup status
./fix_clear_nozzle.sh diff      # shows unified diff against the original backup
./fix_clear_nozzle.sh restore   # restores original config from backup and triggers FIRMWARE_RESTART
```

### Additional Options

* `--no-restart` — skips automatic `FIRMWARE_RESTART` via the Moonraker API (restart manually in Fluidd instead).
* `CONFIG_FILE` — overrides the default configuration path (`~/printer_data/config/gcode_macro.cfg`).
* `MOONRAKER_URL` — overrides the local Moonraker endpoint (`http://127.0.0.1:7125`).