# 🚀 Orclipper

**Your complete bridge between OrcaSlicer, Klipper, and Spoolman.**

> **Languages:** **English** · [Polski](README.pl.md)

Orclipper is a fast, self-hosted web interface for preparing, monitoring, and printing 3D models. It brings everyday slicing and printer control into one streamlined workspace: load a model, slice it, inspect the layers, choose a spool, and print.

[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](docker-compose.yml)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![OrcaSlicer](https://img.shields.io/badge/OrcaSlicer-CLI-4CAF50)](https://github.com/OrcaSlicer/OrcaSlicer)
[![Klipper](https://img.shields.io/badge/Klipper-Moonraker-ED1C24)](https://www.klipper3d.org/)
[![License](https://img.shields.io/badge/license-Apache_2.0-blue.svg)](LICENSE)

---

## ✨ Features

### 🧭 One print workflow — 3 steps

#### 1. Prepare and slice

- Import **STL**, **3MF**, and **OpenSCAD (.scad)** files.
- Interactive 3D model preview with a grid, X/Y/Z rulers, and overhang detection.
- Browser-based OpenSCAD editor with syntax highlighting, autocomplete, live preview, named code history, and server-side storage for the latest 200 scripts.
- 90° rotation around X/Y/Z and uniform or per-axis scaling.
- Multiple copies, multi-object build plate queues, and editing of already-added objects.
- Dynamic OrcaSlicer machine, process, and filament profiles.
- Per-print overrides for layer height, wall count, top/bottom shell layers, infill density and pattern, plus standard, strength, and speed presets.
- SVG infill pattern preview.
- Tree supports and automatic or manual brim support.
- Variable layer-height preservation for `.3mf` projects.
- Slice caching and live slice status/progress reporting.

#### 2. Preview and assign a slot

- Interactive Three.js G-code viewer with a layer slider and multi-plate tabs.
- Thumbnail, estimated time, filament weight, temperature, process, and cost metadata.
- Automatic detection of the slot stored in G-code.
- Material and spool-weight mismatch warnings.
- MMU/Qidi Box slot assignment before printing.
- Works for newly sliced plates and G-code already stored on the printer.

#### 3. Check and print

- Live camera snapshot before starting.
- Complete summary of file, process, filament, spool, slot, and cost.
- One-tap G-code upload and print start.
- Printer G-code can be reopened and edited as a project.

### 💰 Print-cost estimation

- Filament cost from actual spool price and remaining/initial weight from Spoolman.
- Electricity cost from estimated print time and average printer wattage.
- Currency read from Spoolman, with `CURRENCY` overriding it.
- Live recalculation after slot changes.
- Itemized cost breakdown in preview and the final confirmation step.
- Hide electricity costs by setting `ELECTRICITY_PRICE_KWH=0`.

### 🖨️ Printer control

- Klipper/Moonraker status bar with clear state colors.
- Isolated E-Stop and Firmware Restart actions.
- Live nozzle, bed, and chamber temperatures.
- PLA, PETG, ABS/ASA, and cooldown presets.
- Active-print progress with Pause, Resume, and Cancel.
- Home All, 0.02 mm Z-offset adjustments, and MMU/Box controls.
- Live camera stream/snapshot through Moonraker.
- On-printer G-code browser with metadata, thumbnails, slot remapping, delete, print, and project reopen actions.
- Close modal dialogs with `Esc`.

### 🧵 Spoolman and MMU/Box

- Standalone spool inventory available from the top bar.
- Automatic slot synchronization between Moonraker and Spoolman.
- Inline editing of remaining weight, full spool weight, and price.
- Instant cost recalculation after inventory edits.
- Add spools manually or from SpoolmanDB.
- Assign, reassign, or unassign spool slots.
- Archive empty spools.
- Spool inventory remains available when Moonraker is disabled.
- Asynchronous Qidi Box Load, Unload, and Uninstall actions.

### 📦 Print queue and project recipes

- Persistent queue stored in `/data/print_queue.json`.
- Reorder or delete queue entries and start the next print with one action.
- Save complete project recipes with Step 1 settings, OpenSCAD source, and SHA-256-deduplicated STL/3MF blobs.
- Reopen projects from queue entries or printer G-code.
- Automatic cleanup of old slice jobs and project data.
- Disk usage inspection and cleanup actions.

### 🌐 PWA, push notifications, and languages

- English and Polish interface translations loaded from `locales/`.
- Change language without rebuilding the container.
- Installable PWA.
- Optional HTTPS Web Push notifications for print completion, progress, errors, slow slicing, and disk space.
- Push preferences and registered-device management.
- Test notification button.

### 🧰 Profiles and integrations

- Dynamic OrcaSlicer machine, process, and filament JSON profiles.
- Import profiles from `.3mf` projects.
- OrcaSlicer `rc=232` recovery and `.3mf` metadata cleanup fallback.
- Server-side `.3mf` to STL conversion for previews.
- Robust slice caching, progress streaming, process limits, and offline mode.
- Smoke tests and GitHub Actions CI.

---

## 📸 See Orclipper in action

<table>
  <tr>
    <td><img src="docs/assets/readme/orclipper1.png" alt="Orclipper — krok 1: przygotowanie i cięcie" width="100%"></td>
    <td><img src="docs/assets/readme/orclipper2.png" alt="Orclipper — krok 2: podgląd i slot" width="100%"></td>
  </tr>
  <tr>
    <td><img src="docs/assets/readme/orclipper3.png" alt="Orclipper — krok 3: sprawdzenie i druk" width="100%"></td>
    <td><img src="docs/assets/readme/orclipper4.png" alt="Orclipper — panel drukarki i szpul" width="100%"></td>
  </tr>
</table>

---

## ⚡ Docker installation — fastest option

Requirements:

- Docker Engine or Docker Desktop
- OrcaSlicer support included in the container image
- Optional: Moonraker and/or Spoolman

```bash
cp .env.dist .env
docker compose up -d --build
```

Open:

```text
http://localhost:8085
```

Docker Compose maps `8085 → 8000` and persists:

```text
./data                -> /data
./profiles            -> /profiles
./orcaslicer-config   -> /root/.config/OrcaSlicer
./locales             -> /app/locales
./src                 -> /app/src
```

---

## 🛠️ Script installation

The installer handles installation, updates, 3MF profile imports, and clean uninstallation.

### macOS / Linux / WSL

Remote mode — from a local computer to another host over SSH:

```bash
curl -fsSL https://github.com/sebastianowy/orclipper/releases/latest/download/run.sh | bash
```

Choose **Install / Update Orclipper**, then **Remote host via SSH**, and enter the host, SSH user, and port.

Local mode — directly on the printer or host machine:

```bash
curl -fsSL https://github.com/sebastianowy/orclipper/releases/latest/download/run.sh | bash
```

Choose **This machine (local)** and confirm the port, profiles directory, and integration URLs, including optional Spoolman API and public URLs.

The installer stores these settings in `/opt/orclipper/.env`; the systemd service loads that file. On a first install, profiles and application data default to `/opt/orclipper/profiles` and `/data`. Other application options start with the defaults from `.env.dist`. Edit `/opt/orclipper/.env` and restart `orclipper.service` to change them later.

### Windows (PowerShell)

Windows uses remote mode through the built-in OpenSSH client:

```powershell
irm https://github.com/sebastianowy/orclipper/releases/latest/download/run.ps1 | iex
```

> Official Linux OrcaSlicer builds target x86_64. For older Linux, ARM/aarch64, or an alternative binary environment, provide a compatible `ORCA_SLICER_BIN` or run Orclipper on 64-bit x86_64.

---

## ⚙️ Configuration

For Docker, the simplest configuration is stored in `.env`:

| Variable | Default | Description |
|---|---:|---|
| `MOONRAKER_URL` | `http://localhost:7125` | API Moonraker/Fluidd/Mainsail. |
| `SPOOLMAN_URL` | empty | Internal Spoolman API URL. Empty disables spool integration. |
| `SPOOLMAN_PUBLIC_URL` | empty | Public Spoolman interface URL. |
| `FLUIDD_PUBLIC_URL` | empty | Public Fluidd/Mainsail URL. |
| `SLOTS_COUNT` | `4` | Number of MMU/Box slots. |
| `CURRENCY` | Spoolman, then `zł` | Currency symbol or code. |
| `ELECTRICITY_PRICE_KWH` | `1.15` | kWh price; `0` hides electricity cost. |
| `PRINTER_AVG_WATTS` | `150` | Average printer power for cost estimation. |
| `DATA_DIR` | `/data` | Projects, queue, history, and jobs storage. |
| `ENABLE_PUSH` | `0` | Enables Web Push. |
| `PUSH_SLICE_MIN_SEC` | `20` | Minimum slicing time that triggers a result notification. |
| `VAPID_SUBJECT` | project URL | Contact subject for Web Push keys. |

Advanced settings:

| Variable | Default | Description |
|---|---:|---|
| `PROFILES_DIR` | `/profiles` | Machine, process, and filament profile directory. |
| `ORCA_SLICER_BIN` | `/opt/orcaslicer/bin/orca-slicer` | OrcaSlicer executable path. |
| `ORCA_CONFIG_DIR` | `/root/.config/OrcaSlicer` | OrcaSlicer configuration directory. |
| `JOBS_DIR` | `/data/jobs` | Slice cache and generated G-code. |
| `JOBS_MAX_AGE_SEC` | `604800` | Maximum job age. |
| `JOBS_MAX_MB` | `500` | Maximum job storage usage. |
| `JOBS_MAX_COUNT` | `25` | Maximum stored job count. |
| `SCAD_HISTORY_FILE` | `/data/scad_history.json` | OpenSCAD history file. |
| `DISK_WARN_FREE_MB` | `1024` | Low-space warning threshold. |
| `DISK_CRIT_FREE_MB` | `300` | Critical-space threshold. |
| `DISK_WARN_FREE_PCT` | `10` | Percentage warning threshold. |

### Push notifications

1. Serve Orclipper through HTTPS.
2. Set `ENABLE_PUSH=1`.
3. Optionally set `VAPID_SUBJECT=mailto:...`.
4. Open Tools and enable notifications on the device.

On iOS, add Orclipper to the Home Screen and open it from there.

---

## 🎛️ OrcaSlicer profiles

### Directory structure

```text
profiles/
├── machine.json
├── filament/
│   └── sunlu_petg.json
└── process/
    └── 0_20mm_standard.json
```

Files may be:

- flattened JSON profiles exported from a project,
- manually added process/filament profiles,
- profiles extracted from `.3mf`.

### Import from a 3MF project

Using the Docker profile directory:

```bash
cp my-project.3mf profiles/
docker compose run --rm extract-profiles
docker compose up -d --build
```

Or use the script and choose **Import profiles from .3mf**.

To stream one file without copying it into `./profiles/`:

```bash
docker exec -i orclipper \
  python3 /app/src/orclipper/extract_profiles.py - < my-project.3mf
```

### How to prepare a profile `.3mf`

1. Open OrcaSlicer.
2. Select the printer, filament, and process profiles.
3. Place any model on the build plate — a test shape is enough.
4. Save the project as `.3mf` via **File → Save Project as**.
5. Import it through the script, Compose, or Docker.

> `.gcode.3mf` files contain already-sliced G-code and no mesh geometry required by `/slice`. Use a raw `.3mf` or `.stl` instead.

---

## 🧑‍💻 Run from source

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

PROFILES_DIR=./profiles \
DATA_DIR=./data \
MOONRAKER_URL= \
SPOOLMAN_URL= \
uvicorn orclipper.main:app \
  --app-dir src \
  --host 0.0.0.0 \
  --port 8085
```

The application is available at `http://localhost:8085`.

### Tests and CI

```bash
python3 tests/smoke_test.py
```

Smoke tests cover syntax, DOM/JS IDs, translations, STL scaling and rotation, web endpoints, offline mode, and the slicing pipeline with a mock OrcaSlicer. GitHub Actions runs them for commits and pull requests.
