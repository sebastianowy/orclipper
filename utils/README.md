# Utilities

Optional, standalone helper scripts for specific printers and workflows. Each utility lives in its own subdirectory with a dedicated `README.md`.

| Utility | Run on | Target | Description |
| :--- | :--- | :--- | :--- |
| [`qidi-q2-nozzle-ooze-fix`](./qidi-q2-nozzle-ooze-fix/) | **Printer (SSH)** | Qidi Q2 (+ Qidi Box) | Fixes filament oozing onto the print bed after color changes by moving `M109` over the trash chute and improving `CLEAR_NOZZLE` retraction. |
