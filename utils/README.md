# Utilities

Optional, standalone helper scripts for specific printers and workflows. Each utility lives in its own subdirectory with a dedicated `README.md`.

| Utility | Run on | Target | Description |
| :--- | :--- | :--- | :--- |
| [`qidi-q2-nozzle-ooze-fix`](./qidi-q2-nozzle-ooze-fix/) | **Printer (SSH)** | Qidi Q2 (+ Qidi Box) | Fixes filament oozing and startup blobs on the print bed by moving final `M109` heating over the trash chute, trimming `CLEAR_NOZZLE` purge (`E80` → `E30`), lowering the first wipe threshold (`hotendtemp-30` → `hotendtemp-45`), and improving retraction. |
| [`qidi-q2-box-unload-fix`](./qidi-q2-box-unload-fix/) | **Printer (SSH)** | Qidi Q2 (+ Qidi Box + Spoolman AIO) | Re-enables `UNLOAD_T0`–`UNLOAD_T3` in `box1.cfg` accidentally commented out by the Spoolman AIO installer (`## AIO_DISABLED:`), preventing `QDE_004_006` on tool changes. |
