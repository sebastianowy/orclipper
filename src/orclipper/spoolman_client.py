import json
import os
from typing import Any, Optional
import requests

SPOOLMAN_URL = os.getenv("SPOOLMAN_URL", "").rstrip("/")
MOONRAKER_URL = os.getenv("MOONRAKER_URL", "http://127.0.0.1:7125").rstrip("/")
SLOTS_COUNT = int(os.getenv("SLOTS_COUNT", "4"))


def _parse_extra(extra: Optional[dict[str, Any]], key: str) -> Optional[str]:
    """Odkodowuje wartość pola extra ze Spoolmana (JSON-encoded string)."""
    if not extra or key not in extra or extra[key] is None:
        return None
    raw = extra[key]
    try:
        val = json.loads(raw)
        return str(val).strip() if val not in (None, "") else None
    except (json.JSONDecodeError, TypeError):
        return str(raw).strip() or None


def fetch_spools() -> list[dict[str, Any]]:
    if not SPOOLMAN_URL:
        return []
    resp = requests.get(
        f"{SPOOLMAN_URL}/api/v1/spool",
        params={"allow_archived": "false"},
        timeout=5,
    )
    resp.raise_for_status()
    return resp.json()


def get_slots_state(available_profiles: set[str]) -> list[dict[str, Any]]:
    """Zwraca listę slotów 0..N-1 ze spiętą szpulą, profilem Orca i temperaturą."""
    spools = fetch_spools()
    by_slot: dict[int, dict[str, Any]] = {}

    for sp in spools:
        slot_str = _parse_extra(sp.get("extra"), "slot")
        if slot_str is None or not slot_str.isdigit():
            continue
        slot_idx = int(slot_str)
        if not (0 <= slot_idx < SLOTS_COUNT):
            continue

        fil = sp.get("filament") or {}
        orca_profile = _parse_extra(fil.get("extra"), "orca_profile")

        by_slot[slot_idx] = {
            "slot": slot_idx,
            "spool_id": sp["id"],
            "name": fil.get("name") or f"Spool #{sp['id']}",
            "vendor": (fil.get("vendor") or {}).get("name", ""),
            "material": fil.get("material", ""),
            "color_hex": fil.get("color_hex", ""),
            "remaining_weight": round(sp.get("remaining_weight") or 0),
            "extruder_temp": fil.get("settings_extruder_temp"),
            "orca_profile": orca_profile,
            "profile_valid": bool(orca_profile and orca_profile in available_profiles),
            "initial_weight": round(float(sp.get("initial_weight") or (sp.get("filament") or {}).get("weight") or 1000)),
            "price": (round(float(sp.get("price")), 2) if sp.get("price") is not None else (round(float((sp.get("filament") or {}).get("price")), 2) if (sp.get("filament") or {}).get("price") is not None else None))
        }

    return [by_slot.get(i, {"slot": i, "spool_id": None}) for i in range(SLOTS_COUNT)]


def fetch_filaments() -> list[dict[str, Any]]:
    if not SPOOLMAN_URL:
        return []
    resp = requests.get(f"{SPOOLMAN_URL}/api/v1/filament", timeout=5)
    resp.raise_for_status()
    raw = resp.json()
    return raw.get("items") if isinstance(raw, dict) else (raw or [])


def _clear_spool_slot(spool_id: int) -> None:
    url = f"{SPOOLMAN_URL}/api/v1/spool/{spool_id}"
    last_resp = None
    # W Spoolmanie pusty string "" usuwa klucz extra; dla pola choice z "0" fallback na json.dumps("0")
    for val in ("", json.dumps("0")):
        last_resp = requests.patch(url, json={"extra": {"slot": val}}, timeout=5)
        if last_resp.ok:
            return
    if last_resp is not None:
        last_resp.raise_for_status()


def _clear_slot_spools(slot_num: int, keep_spool_id: Optional[int] = None) -> None:
    for sp in fetch_spools():
        if _parse_extra(sp.get("extra"), "slot") == str(slot_num) and sp["id"] != keep_spool_id:
            _clear_spool_slot(sp["id"])


def assign_spool_to_slot(slot: int, new_spool_id: Optional[int]) -> None:
    """Czyści poprzednią szpulę w danym slocie (0-based -> 1..4 w Spoolmanie) i przypisuje nową."""
    if not SPOOLMAN_URL:
        raise RuntimeError("SPOOLMAN_URL is not configured")
    slot_num = int(slot) + 1
    _clear_slot_spools(slot_num, keep_spool_id=new_spool_id)
    if new_spool_id is not None:
        requests.patch(
            f"{SPOOLMAN_URL}/api/v1/spool/{new_spool_id}",
            json={"extra": {"slot": json.dumps(str(slot_num))}},
            timeout=5,
        ).raise_for_status()


def create_spool_and_assign(
    filament_id: int,
    slot: int,
    remaining_weight: Optional[float] = None,
    price: Optional[float] = None,
) -> dict[str, Any]:
    """Tworzy nową szpulę w Spoolmanie, zwalnia poprzednią ze slotu (0-based) i przypisuje nową."""
    if not SPOOLMAN_URL:
        raise RuntimeError("SPOOLMAN_URL is not configured")
    slot_num = int(slot) + 1
    _clear_slot_spools(slot_num)
    payload: dict[str, Any] = {
        "filament_id": int(filament_id),
        "extra": {"slot": json.dumps(str(slot_num))},
    }
    if remaining_weight is not None and remaining_weight > 0:
        payload["remaining_weight"] = float(remaining_weight)
        payload["initial_weight"] = float(remaining_weight)
    if price is not None and price >= 0:
        payload["price"] = float(price)
    resp = requests.post(f"{SPOOLMAN_URL}/api/v1/spool", json=payload, timeout=5)
    resp.raise_for_status()
    return resp.json()


def set_moonraker_active_spool(spool_id: int) -> None:
    """Synchronizuje aktywną szpulę z Moonrakerem / Fluiddem."""
    requests.post(
        f"{MOONRAKER_URL}/server/spoolman/spool_id",
        json={"spool_id": spool_id},
        timeout=5,
    ).raise_for_status()


def fetch_external_filaments() -> list[dict[str, Any]]:
    if not SPOOLMAN_URL:
        return []
    resp = requests.get(f"{SPOOLMAN_URL}/api/v1/external/filament", timeout=10)
    resp.raise_for_status()
    raw = resp.json()
    return raw.get("items") if isinstance(raw, dict) else (raw or [])


def fetch_unassigned_spools() -> list[dict[str, Any]]:
    assigned_slots = {str(i) for i in range(1, SLOTS_COUNT + 1)}
    out = []
    for sp in fetch_spools():
        slot_val = _parse_extra(sp.get("extra"), "slot")
        if slot_val in assigned_slots:
            continue
        fil = sp.get("filament") or {}
        vendor = (fil.get("vendor") or {}).get("name") or ""
        out.append({
            "id": sp.get("id"),
            "vendor": vendor,
            "name": fil.get("name") or f"Spool #{sp.get('id')}",
            "material": (fil.get("material") or "").upper(),
            "remaining_weight": round(sp.get("remaining_weight") or 0),
        })
    out.sort(key=lambda x: (x["vendor"].lower(), x["material"].lower(), x["name"].lower()))
    return out


def _ensure_vendor(name: str) -> Optional[int]:
    name = (name or "").strip()
    if not name:
        return None
    resp = requests.get(f"{SPOOLMAN_URL}/api/v1/vendor", timeout=5)
    resp.raise_for_status()
    raw = resp.json()
    vendors = raw.get("items") if isinstance(raw, dict) else (raw or [])
    for v in vendors:
        if (v.get("name") or "").strip().lower() == name.lower():
            return v.get("id")
    cr = requests.post(f"{SPOOLMAN_URL}/api/v1/vendor", json={"name": name}, timeout=5)
    cr.raise_for_status()
    return cr.json().get("id")


def create_spool_from_external(
    ext_id: str,
    slot: int,
    remaining_weight: Optional[float] = None,
    price: Optional[float] = None,
) -> dict[str, Any]:
    """Znajduje lub tworzy filament z zewnętrznej bazy SpoolmanDB, a następnie tworzy i przypisuje szpulę."""
    if not SPOOLMAN_URL:
        raise RuntimeError("SPOOLMAN_URL is not configured")
    ext_list = fetch_external_filaments()
    ext = next((x for x in ext_list if str(x.get("id")) == str(ext_id)), None)
    if not ext:
        raise ValueError(f"Nie znaleziono filamentu {ext_id} w bazie zewnętrznej")

    # Sprawdź, czy taki filament już istnieje lokalnie w Spoolmanie
    local_fils = fetch_filaments()
    fil_id = None
    for f in local_fils:
        if f.get("external_id") and str(f.get("external_id")) == str(ext_id):
            fil_id = f.get("id")
            break

    if fil_id is None:
        vendor_id = _ensure_vendor(ext.get("manufacturer") or "")
        fil_payload: dict[str, Any] = {
            "name": ext.get("name") or ext_id,
            "material": ext.get("material") or "PLA",
            "density": ext.get("density") or 1.24,
            "diameter": ext.get("diameter") or 1.75,
            "external_id": str(ext_id),
        }
        if vendor_id is not None:
            fil_payload["vendor_id"] = vendor_id
        if ext.get("color_hex"):
            fil_payload["color_hex"] = str(ext["color_hex"]).lstrip("#")
        if ext.get("weight"):
            fil_payload["weight"] = ext["weight"]
        if ext.get("spool_weight"):
            fil_payload["spool_weight"] = ext["spool_weight"]
        if ext.get("extruder_temp"):
            fil_payload["settings_extruder_temp"] = ext["extruder_temp"]
        if ext.get("bed_temp"):
            fil_payload["settings_bed_temp"] = ext["bed_temp"]
        cr = requests.post(f"{SPOOLMAN_URL}/api/v1/filament", json=fil_payload, timeout=5)
        cr.raise_for_status()
        fil_id = cr.json().get("id")

    weight = remaining_weight if (remaining_weight is not None and remaining_weight > 0) else ext.get("weight")
    return create_spool_and_assign(fil_id, slot, weight, price)


def list_all_spools_summary() -> list[dict[str, Any]]:
    assigned_slots = {str(i): i for i in range(1, SLOTS_COUNT + 1)}
    out = []
    for sp in fetch_spools():
        fil = sp.get("filament") or {}
        vendor = (fil.get("vendor") or {}).get("name") or ""
        slot_raw = _parse_extra(sp.get("extra"), "slot")
        slot_num = assigned_slots.get(slot_raw) if slot_raw else None
        out.append({
            "id": sp.get("id"),
            "vendor": vendor,
            "name": fil.get("name") or f"Spool #{sp.get('id')}",
            "material": (fil.get("material") or "").upper(),
            "color_hex": (fil.get("color_hex") or "").lstrip("#"),
            "remaining_weight": round(sp.get("remaining_weight") or 0),
            "initial_weight": round(sp.get("initial_weight") or fil.get("weight") or 0),
            "slot": slot_num,
        })
    out.sort(key=lambda x: (x["slot"] is None, x["slot"] or 99, x["vendor"].lower(), x["name"].lower()))
    return out


def update_spool(
    spool_id: int,
    remaining_weight: Optional[float] = None,
    archived: Optional[bool] = None,
) -> dict[str, Any]:
    if not SPOOLMAN_URL:
        raise RuntimeError("SPOOLMAN_URL is not configured")
    payload: dict[str, Any] = {}
    if remaining_weight is not None:
        payload["remaining_weight"] = max(0.0, float(remaining_weight))
    if archived is not None:
        payload["archived"] = bool(archived)
        if archived:
            payload["extra"] = {"slot": json.dumps("")}
    resp = requests.patch(f"{SPOOLMAN_URL}/api/v1/spool/{int(spool_id)}", json=payload, timeout=5)
    resp.raise_for_status()
    return resp.json()
