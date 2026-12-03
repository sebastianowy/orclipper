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
        }

    return [by_slot.get(i, {"slot": i, "spool_id": None}) for i in range(SLOTS_COUNT)]


def fetch_filaments() -> list[dict[str, Any]]:
    if not SPOOLMAN_URL:
        return []
    resp = requests.get(f"{SPOOLMAN_URL}/api/v1/filament", timeout=5)
    resp.raise_for_status()
    raw = resp.json()
    return raw.get("items") if isinstance(raw, dict) else (raw or [])


def _clear_slot_spools(slot_num: int, keep_spool_id: Optional[int] = None) -> None:
    for sp in fetch_spools():
        if _parse_extra(sp.get("extra"), "slot") == str(slot_num) and sp["id"] != keep_spool_id:
            requests.patch(
                f"{SPOOLMAN_URL}/api/v1/spool/{sp['id']}",
                json={"extra": {"slot": json.dumps("")}},
                timeout=5,
            ).raise_for_status()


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
