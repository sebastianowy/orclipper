# 🚀 Orclipper

**Twój kompletny mostek między OrcaSlicer, Klipperem i Spoolmanem.**

> **Język:** [English](README.md) · **Polski**

Orclipper to szybki, samodzielnie hostowany interfejs webowy do przygotowywania, kontrolowania i drukowania modeli 3D. Wprowadza codzienne cięcie i sterowanie drukarką do jednego miejsca: wczytaj model, pokrój go, sprawdź warstwy, wybierz szpulę i drukuj.

[![Docker](https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white)](docker-compose.yml)
[![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![OrcaSlicer](https://img.shields.io/badge/OrcaSlicer-CLI-4CAF50)](https://github.com/OrcaSlicer/OrcaSlicer)
[![Klipper](https://img.shields.io/badge/Klipper-Moonraker-ED1C24)](https://www.klipper3d.org/)
[![License](https://img.shields.io/badge/license-Apache_2.0-blue.svg)](LICENSE)

---

## ✨ Co potrafi Orclipper

### 🧭 Jeden przepływ wydruku — 3 kroki

#### 1. Przygotuj i pokrój

- Obsługa plików **STL**, **3MF** i **OpenSCAD (.scad)**.
- Interaktywny podgląd 3D z siatką, linijkami X/Y/Z i wykrywaniem przewisów.
- Edytor OpenSCAD z podświetlaniem i uzupełnianiem kodu, podglądem 3D oraz nazwana historią ostatnich 200 skryptów.
- Obrót o 90° wokół osi X/Y/Z oraz skalowanie jednorodne lub osobno po każdej osi.
- Wiele kopii, kolejki obiektów na płycie i edycja obiektów już dodanych do płytki.
- Dynamiczne profile OrcaSlicer: maszyny, procesu i filamentu.
- Nadpisanie wysokości warstwy, liczby obwodów, górnych i dolnych warstw oraz gęstości i wzoru wypełnienia.
- Presety jakości, wytrzymałości i szybkości oraz podgląd wzoru infilla jako SVG.
- Drzewiaste podpory, automatyczna lub ręczna kryta i zachowanie zmiennej wysokości warstw z `.3mf`.
- Cache'owanie cięć i monitorowanie postępu zadania.

#### 2. Podejrzyj i przypisz slot

- Interaktywny podgląd G-code w Three.js z suwakiem warstw i zakładkami płyt.
- Miniatura, szacunki czasu i masy filamentu, temperatury, proces i szacowany koszt.
- Automatyczne wykrywanie slotu zapisanego w G-code.
- Ostrzeżenia o niezgodności materiału i masy szpuli.
- Przypisanie slotu MMU/Qidi Box bezpośrednio przed wydrukiem.
- Działa dla świeżo pokrojonych modeli i G-code już znajdującego się na drukarce.

#### 3. Sprawdź i drukuj

- Zdjęcie z kamery na żywo przed startem.
- Pełne podsumowanie pliku, procesu, filamentu, szpuli, slotu i kosztu.
- Jeden przycisk do uploadu G-code i startu wydruku.
- Pliki G-code z drukarki można ponownie otworzyć i edytować jako projekt.

### 💰 Koszt wydruku

- Koszt filamentu z ceny i masy szpuli pobieranych ze Spoolman.
- Koszt energii z przewidywanego czasu wydruku i średniej mocności drukarki.
- Waluta pobierana ze Spoolman, z nadpisaniem zmienną `CURRENCY`.
- Przeliczanie kosztu na żywo po zmianie slotu.
- Rozpis kosztów filamentu i energii w podglądzie i kroku potwierdzenia.
- `ELECTRICITY_PRICE_KWH=0` ukrywa koszt energii.

### 🖨️ Sterowanie drukarką

- Pasek statusu Klipper/Moonraker z czytelnymi stanami.
- E-Stop i Firmware Restart.
- Żywe temperatury dyszy, stołu i komory.
- Presety PLA, PETG, ABS/ASA i schładzanie.
- Aktywny wydruk z paskiem postępu oraz Pause/Resume/Cancel.
- Home All, regulacja Z-offsetu co 0,02 mm i sterowanie MMU/Box.
- Podgląd kamery przez Moonraker.
- Przeglądarka plików G-code z metadanymi, miniaturami, remapowaniem slotów, usuwaniem i startem wydruku.
- Zamknięcie okien klawiszem `Esc`.

### 🧵 Spoolman i MMU/Box

- Samodzielny ekran magazynu szpul dostępny z paska u góry.
- Synchronizacja slotów między Moonrakerem i Spoolmanem.
- Edycja pozostałej masy, pełnej masy i ceny szpuli.
- Natychmiastowa aktualizacja kosztu wydruku po edycji.
- Dodawanie szpul ręcznie lub z SpoolmanDB.
- Przypisywanie, zmiana i odłączanie slotów.
- Archiwizacja pustych szpul.
- Moduł szpul działa nawet bez Moonraker.
- Asynchroniczne Load, Unload i Uninstall dla Qidi Box.

### 📦 Kolejka wydruków i receptury projektów

- Trwała kolejka G-code w `/data/print_queue.json`.
- Zmiana kolejności i usuwanie pozycji.
- Start następnego wydruku po zwolnieniu stołu.
- Zapis ustawień kroku 1, kodu OpenSCAD i źródłowych STL/3MF z deduplikacją SHA-256.
- Ponowne otwarcie projektów z kolejki lub przeglądarki drukarki.
- Automatyczne sprzątanie starych zadań i danych projektu.
- Stan dysku i czyszczenie starych wyników.

### 🌐 PWA, powiadomienia i języki

- Interfejs po polsku i angielsku z plikami w `locales/`.
- Zmiana języka bez przebudowywania kontenera.
- Instalacja jako aplikacja PWA.
- Opcjonalne Web Push przez HTTPS dla zakończenia wydruku, postępu, błędów i mało miejsca na dysku.
- Preferencje powiadomień i zarządzanie zarejestrowanymi urządzeniami.
- Przycisk testowego powiadomienia.

### 🧰 Profile i integracje

- Dynamiczne profile machine/process/filament.
- Import profili z projektów `.3mf`.
- Obsługa błędu OrcaSlicer `rc=232` i czyszczenie folderu `Metadata/`.
- Konwersja `.3mf` do STL po stronie serwera.
- Cache cięć, streamowanie postępu i tryb offline.
- Testy dymne i GitHub Actions CI.

---

## 📸 Zobacz Orclippera w akcji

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

## ⚡ Instalacja Docker

Wymagania:

- Docker Engine lub Docker Desktop,
- obraz Docker zawierający środowisko OrcaSlicer,
- opcjonalnie Moonraker i/lub Spoolman.

```bash
cp .env.dist .env
docker compose up -d --build
```

Otwórz `http://localhost:8085`.

Docker Compose mapuje port `8085 → 8000` i utrzymuje dane w:

```text
./data                -> /data
./profiles            -> /profiles
./orcaslicer-config   -> /root/.config/OrcaSlicer
./locales             -> /app/locales
./src                 -> /app/src
```

---

## 🛠️ Instalacja przez skrypt

### macOS / Linux / WSL

Tryb zdalny przez SSH:

```bash
curl -fsSL https://github.com/sebastianowy/orclipper/releases/latest/download/run.sh | bash
```

Wybierz **Install / Update Orclipper**, następnie **Remote host via SSH** i podaj host, użytkownika oraz port SSH.

Tryb lokalny bezpośrednio na drukarce lub hostowej maszynie:

```bash
curl -fsSL https://github.com/sebastianowy/orclipper/releases/latest/download/run.sh | bash
```

Wybierz **This machine (local)** i potwierdź port, folder profili oraz adresy integracji, w tym opcjonalne adresy API i publiczny Spoolmana.

Instalator zapisuje te ustawienia w `/opt/orclipper/.env`, a usługa systemd wczytuje ten plik. Przy pierwszej instalacji domyślny katalog profili to `/opt/orclipper/profiles`, a danych aplikacji — `/data`. Pozostałe opcje aplikacji otrzymują wartości domyślne z `.env.dist`. Aby je później zmienić, edytuj `/opt/orclipper/.env` i zrestartuj `orclipper.service`.

### Windows (PowerShell)

```powershell
irm https://github.com/sebastianowy/orclipper/releases/latest/download/run.ps1 | iex
```

> Oficjalne linuksowe wydania OrcaSlicer targetują x86_64. Na starszym Linuxie, ARM/aarch64 lub innym środowisku podaj kompatybilny `ORCA_SLICER_BIN` albo uruchom Orclipper na 64-bitowym x86_64.

---

## ⚙️ Konfiguracja

W Dockerze podstawowa konfiguracja znajduje się w `.env`:

| Zmienna | Domyślnie | Opis |
|---|---:|---|
| `MOONRAKER_URL` | `http://localhost:7125` | API Moonraker/Fluidd/Mainsail. |
| `SPOOLMAN_URL` | puste | Wewnętrzny adres API Spoolman. Puste wyłącza integrację szpul. |
| `SPOOLMAN_PUBLIC_URL` | puste | Publiczny link do interfejsu Spoolman. |
| `FLUIDD_PUBLIC_URL` | puste | Publiczny link do Fluidd/Mainsail. |
| `SLOTS_COUNT` | `4` | Liczba slotów MMU/Box. |
| `CURRENCY` | Spoolman, potem `zł` | Symbol lub kod waluty. |
| `ELECTRICITY_PRICE_KWH` | `1.15` | Cena kWh; `0` ukrywa koszt prądu. |
| `PRINTER_AVG_WATTS` | `150` | Średnia moc drukarki do estymacji kosztu. |
| `DATA_DIR` | `/data` | Zapis projektów, kolejki, historii i zadań. |
| `ENABLE_PUSH` | `0` | Włącza Web Push. |
| `PUSH_SLICE_MIN_SEC` | `20` | Minimalny czas cięcia uruchamiający powiadomienie o wyniku. |
| `VAPID_SUBJECT` | adres projektu | Subject kontaktowy dla kluczy Web Push. |

Ustawienia zaawansowane:

| Zmienna | Domyślnie | Opis |
|---|---:|---|
| `PROFILES_DIR` | `/profiles` | Katalog profili maszyny, procesu i filamentu. |
| `ORCA_SLICER_BIN` | `/opt/orcaslicer/bin/orca-slicer` | Ścieżka do binarki OrcaSlicer. |
| `ORCA_CONFIG_DIR` | `/root/.config/OrcaSlicer` | Katalog konfiguracji OrcaSlicer. |
| `JOBS_DIR` | `/data/jobs` | Cache cięć i wygenerowane G-code. |
| `JOBS_MAX_AGE_SEC` | `604800` | Maksymalny wiek zadania. |
| `JOBS_MAX_MB` | `500` | Maksymalny rozmiar jobów. |
| `JOBS_MAX_COUNT` | `25` | Maksymalna liczba jobów. |
| `SCAD_HISTORY_FILE` | `/data/scad_history.json` | Plik historii OpenSCAD. |
| `DISK_WARN_FREE_MB` | `1024` | Próba ostrzegawcza wolnego miejsca. |
| `DISK_CRIT_FREE_MB` | `300` | Krytyczny próg wolnego miejsca. |
| `DISK_WARN_FREE_PCT` | `10` | Procentowy próg ostrzeżenia. |

### Powiadomienia Push

1. Uruchom Orclipper przez HTTPS.
2. Ustaw `ENABLE_PUSH=1`.
3. Opcjonalnie ustaw `VAPID_SUBJECT=mailto:...`.
4. Otwórz Narzędzia i włącz powiadomienia na tym urządzeniu.

Na iOS dodaj Orclipper do ekranu głównego i otwórz aplikację z tego skrótu.

---

## 🎛️ Profile OrcaSlicer

```text
profiles/
├── machine.json
├── filament/
│   └── sunlu_petg.json
└── process/
    └── 0_20mm_standard.json
```

Profile mogą pochodzić ze spłaszczonych JSON-ów, ręcznych konfiguracji lub projektu `.3mf`.

### Import projektu 3MF

```bash
cp moj-projekt.3mf profiles/
docker compose run --rm extract-profiles
docker compose up -d --build
```

Do jednorazowego strumieniowania pliku bez kopiowania go do `./profiles/`:

```bash
docker exec -i orclipper \
  python3 /app/src/orclipper/extract_profiles.py - < moj-projekt.3mf
```

> Pliki `gcode.3mf` zawierają gotowy G-code i nie mają wymaganej geometrii dla `/slice`. Użyj surowego `.3mf` lub `.stl`.

---

## 🧑‍💻 Uruchomienie ze źródeł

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

Aplikacja działa pod `http://localhost:8085`.

### Testy i CI

```bash
python3 tests/smoke_test.py
```

Testy dymne sprawdzają składnię, identyfikatory DOM/JS, tłumaczenia, skalowanie STL, rotacje, endpointy, tryb offline i pipeline cięcia z atrapą OrcaSlicer. GitHub Actions uruchamia je dla commitów i Pull Requestów.
