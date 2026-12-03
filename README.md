# orclipper

Lightweight, printer-agnostic, self-hosted web UI for slicing `.stl`, `.3mf`, and OpenSCAD (`.scad`) models with headless **OrcaSlicer CLI** and controlling any **Klipper / Moonraker** 3D printer — without needing to open Fluidd, Mainsail, or Spoolman for everyday prints.

## Features

- **3-Step Guided Print Workflow:**
  - **Step 1 — Prepare & Slice:** Upload `.stl` / `.3mf` / `.scad` files or write OpenSCAD code in the browser with live 3D preview, local code history (with project names), XYZ rulers, overhang detection, per-axis/uniform scaling, multi-copy build plate queue, Tree supports, Auto/Manual brim, and `.3mf` variable layer height preservation.
  - **Step 2 — Preview & Slot:** Unified Three.js G-code viewer with a layer-by-layer slider, multi-plate tabs, print metadata (time, weight, temperatures, material, thumbnail), and slot assignment with material mismatch warnings — shared between fresh slices and existing on-printer G-code files.
  - **Step 3 — Bed Check & Print:** Live camera snapshot check, complete print summary with color swatch, and one-tap upload or start.
- **Robust `.3mf` Handling:** Server-side `.3mf` to binary STL preview conversion and automatic `Metadata/` cleanup fallback on OrcaSlicer `rc=232` errors.
- **Built-in Printer Control (Fluidd / Mainsail replacement):**
  - Live status bar with color-coded Klipper states, progress bar, and real-time nozzle, bed, and auto-detected chamber temperatures.
  - Interactive temperature modal with presets, quick Preheat/Cooldown (`PLA`, `PETG`, `ABS/ASA`, `Cooldown`), Pause/Resume/Cancel, Emergency Stop, and Firmware Restart.
  - Printer tools modal: Home All (`G28`), live Z-offset micro-stepping (`±0.02 mm`), and MMU/Box slot Load & Unload.
  - Live camera modal proxied through Moonraker and an on-printer G-code file browser with automatic slot remapping.
- **Standalone Spoolman & MMU Integration:**
  - Active slot selector with color swatch, auto-matched filament profile, and live loaded-slot indicator.
  - Add new spools directly from **SpoolmanDB** or assign existing unassigned spools with automatic unassignment of previous spools and Qidi Box sync.
  - Built-in spool inventory modal for editing remaining weight, reassigning/unassigning slots, and archiving empty spools. Leave `SPOOLMAN_URL` empty to hide this section.
- **Dynamic Profiles, i18n & CI Smoke Tests:** Drop flattened OrcaSlicer JSON profiles into `profiles/process/` or `profiles/filament/`, customize translations in `locales/*.json` (mounted as a Docker volume without rebuilds), and verify changes with `tests/smoke_test.py` and GitHub Actions CI.

## Screenshots

| | |
| --- | --- |
| ![orclipper 1](docs/assets/readme/orclipper1.png) | ![orclipper 2](docs/assets/readme/orclipper2.png) |
| ![orclipper 3](docs/assets/readme/orclipper3.png) | ![orclipper 4](docs/assets/readme/orclipper4.png) |

---

## 1) Script installation

> **Note on `aarch64` / older Linux hosts (e.g. Klipper boards):** Official OrcaSlicer Linux AppImage builds target `x86_64`. On `aarch64` or older `glibc` systems, provide a compatible local `orca-slicer` binary path when prompted or run Orclipper on an `x86_64` host/container.

One interactive script handles installation, updates, `.3mf` profile import, and clean uninstallation (tracking only newly installed APT packages in `/opt/orclipper/.install-manifest` and running with `systemd` resource limits when available).

### macOS / Linux / WSL



#### 1a) Remote mode (from your computer to a printer or remote Linux host over SSH)

Run on your local machine (Linux, macOS, or WSL):

```bash
curl -fsSL https://raw.githubusercontent.com/sebastianowy/orclipper/refs/heads/main/run.sh | bash
```

1. Choose **Install / Update Orclipper** (or **Import profiles from .3mf** / **Uninstall Orclipper**).
2. Choose **Remote host via SSH**, then enter the target host IP/hostname, SSH user, and SSH port.
3. The script installs and configures Orclipper on the remote host.

#### 1b) Local mode (directly on the machine or printer)

Run directly on the target machine/printer:

```bash
curl -fsSL https://raw.githubusercontent.com/sebastianowy/orclipper/refs/heads/main/run.sh | bash
```

1. Choose **Install / Update Orclipper** (or **Import profiles from .3mf** / **Uninstall Orclipper**).
2. Choose **This machine (local)** and confirm port, profiles directory, and detected/entered URLs.

### Windows

**Windows (PowerShell, remote mode only — requires built-in OpenSSH Client):**

```powershell
irm https://raw.githubusercontent.com/sebastianowy/orclipper/refs/heads/main/run.ps1 | iex
```

1. Choose **Install / Update Orclipper** (or **Import profiles from .3mf** / **Uninstall Orclipper**).
2. Choose **Remote host via SSH** (on Linux/macOS/WSL; Windows runs in remote mode directly), then enter the target host IP/hostname, SSH user, and SSH port.
3. The script installs and configures Orclipper on the remote host

### Profiles in script mode

* **Import from `.3mf`:** Run the script, choose **Import profiles from .3mf**, and provide the path to a `.3mf` file (in `remote` mode the file is streamed from your computer over SSH; in `local` mode it is extracted directly on the host).
* **Existing `.json` profiles:** Place flattened `.json` profiles directly in the configured profiles directory (default: `/opt/orclipper/profiles`).

---

## 2) Docker installation (and `.env` configuration)

Use Docker when running Orclipper in containers or on a separate server/homelab host. Unlike the host script, Docker deployments use a `.env` file to configure runtime environment variables.

### Setup with `.env`

1. Create a `.env` file next to `docker-compose.yml`:

```bash
cp .env.dist .env
```

2. Build and start the service:

```bash
docker compose up -d --build
```

### Profiles in Docker mode

* **Extract profiles from `.3mf` via Compose (`tools` profile):** Put your `.3mf` file(s) inside `./profiles/` and run:

```bash
docker compose run --rm extract-profiles
```

* **Alternative — stream `.3mf` over `stdin` without placing the file in `./profiles/`:**

```bash
docker exec -i orclipper python3 /app/src/orclipper/extract_profiles.py - < project.3mf
```

* **Manual `.json` profiles:** Drop flattened profile `.json` files directly into `./profiles/` (mounted to `/profiles`).

### Python source layout

Application code is organized as the `orclipper` package under `src/orclipper/` (with modular frontend scripts in `src/orclipper/static/js/`, styles in `src/orclipper/static/css/`, translations in `locales/`, and smoke tests in `tests/smoke_test.py` with GitHub Actions CI in `.github/workflows/ci.yml`). The web entry point is `orclipper.main:app`; Docker and the host installer configure the package path automatically.

## Notes

- `.gcode.3mf` files contain pre-sliced G-code without 3D mesh geometry and are rejected by `/slice` — use raw `.3mf` or `.stl` files instead.

---

## How to get a `.3mf` file with profiles

1. Open **OrcaSlicer** on your computer.
2. Select the **Printer**, **Filament**, and **Process** profiles you want to use in Orclipper.
3. Place any model on the build plate (even a simple test shape) so the project has a complete profile snapshot.
4. Save the project via **File -> Save Project as...** (`Ctrl+S` / `Cmd+S`) as a `.3mf` file (e.g. `profiles.3mf`).
5. Pass that `.3mf` file to the run script (import option) or the Docker `extract-profiles` tool.
