import html
import json
import os
import pathlib
import re

import requests

from .config import FILAMENT_DIR, MACHINE_PROFILE, MOONRAKER_URL, SPOOLMAN_URL

def get_bed_size():
    try:
        cfg = json.loads(pathlib.Path(MACHINE_PROFILE).read_text(encoding="utf-8"))
        area = cfg.get("printable_area") or []
        if isinstance(area, str):
            area = [pt.strip() for pt in area.split(",") if pt.strip()]
        xs, ys = [], []
        for pt in area:
            if isinstance(pt, str) and "x" in pt.lower():
                x, y = pt.lower().split("x", 1)
                xs.append(float(x))
                ys.append(float(y))
        if xs and ys:
            w = round(max(xs) - min(xs), 1)
            d = round(max(ys) - min(ys), 1)
            if w > 0 and d > 0:
                return w, d
    except Exception:
        pass
    return 250.0, 250.0

def _extract_float(val):
    if isinstance(val, list):
        val = val[0] if val else None
    if val is None:
        return None
    try:
        return float(str(val).strip())
    except Exception:
        return None

def list_profiles(directory: pathlib.Path, sort_mode: str = "name"):
    rows = []
    for p in sorted(directory.glob("*.json")):
        cfg = {}
        try:
            cfg = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            pass
        name = cfg.get("name") or p.stem
        if sort_mode == "filament":
            cost = _extract_float(cfg.get("filament_cost"))
            key = (cost if (cost is not None and cost > 0) else float("inf"), name.lower())
        elif sort_mode == "process":
            lh = _extract_float(cfg.get("layer_height"))
            if lh is None:
                m = re.search(r"(\d+\.\d+)\s*mm", name)
                lh = float(m.group(1)) if m else 0.0
            key = (-lh, name.lower())
        else:
            key = (name.lower(),)
        rows.append((key, p.name, name))
    rows.sort(key=lambda x: x[0])
    return [(fname, label) for _, fname, label in rows]

def render_options(items):
    return "\n".join(
        f'<option value="{html.escape(key)}">{html.escape(label)}</option>'
        for key, label in items
    )

def normalize_hex(val: str) -> str:
    if not val:
        return ""
    first = val.split(",")[0].strip().lstrip("#")
    return f"#{first}" if re.fullmatch(r"[0-9a-fA-F]{6}", first) else ""

def _parse_spoolman_extra(extra, key: str):
    if not extra or key not in extra or extra[key] is None:
        return None
    raw = extra[key]
    try:
        val = json.loads(raw)
        return str(val).strip() if val not in (None, "") else None
    except Exception:
        return str(raw).strip() or None

def _match_filament_by_material(material: str) -> str:
    mat = (material or "").strip().upper()
    if not mat or not FILAMENT_DIR.is_dir():
        return ""
    files = sorted(FILAMENT_DIR.glob("*.json"), key=lambda x: x.name.lower())
    pattern = re.compile(rf"(?<![A-Z0-9+]){re.escape(mat)}(?![A-Z0-9+])")
    for f in files:
        if pattern.search(f.stem.upper()):
            return f.name
    for f in files:
        if mat in f.stem.upper():
            return f.name
    return ""

def _resolve_filament_path(name: str):
    if not name:
        return None
    base = os.path.basename(name.strip())
    for cand in (FILAMENT_DIR / base, FILAMENT_DIR / f"{base}.json"):
        if cand.is_file():
            return cand
    return None

def fetch_slots_info():
    slots = {
        i: {
            "label": f"Slot {i + 1} (T{i})",
            "material": "",
            "color": "",
            "spool": None,
            "spool_id": None,
            "orca_profile": "",
            "extruder_temp": None,
            "unit_price": None,
            "remaining_weight": None,
            "loaded": False,
            "box_state": None,
        }
        for i in range(4)
    }
    variables = {}
    if MOONRAKER_URL:
        try:
            r = requests.get(f"{MOONRAKER_URL}/printer/objects/query?save_variables", timeout=3)
            r.raise_for_status()
            variables = r.json().get("result", {}).get("status", {}).get("save_variables", {}).get("variables", {})
        except Exception:
            variables = {}

    has_qidi_slots = any(f"slot{k}" in variables for k in range(4))
    if has_qidi_slots:
        for i in range(4):
            raw_st = variables.get(f"slot{i}")
            st_int = int(raw_st) if raw_st is not None else 0
            slots[i]["box_state"] = st_int
            slots[i]["loaded"] = (st_int == 2)

    spool_map = {}
    extra_slot_map = {}
    extra_slot_dups = {}
    if SPOOLMAN_URL:
        try:
            rs = requests.get(f"{SPOOLMAN_URL}/api/v1/spool", params={"allow_archived": "false"}, timeout=3)
            rs.raise_for_status()
            raw = rs.json()
            items = raw.get("items") if isinstance(raw, dict) else raw
            for s in items or []:
                spool_map[s.get("id")] = s
                slot_extra = _parse_spoolman_extra(s.get("extra"), "slot")
                if slot_extra is not None and slot_extra.isdigit():
                    val = int(slot_extra)
                    if 1 <= val <= 4:
                        idx = val - 1
                        extra_slot_map[idx] = s
                        fil = s.get("filament") or {}
                        sname = " ".join(x for x in [(fil.get("vendor") or {}).get("name") or "", fil.get("name") or ""] if x).strip()
                        extra_slot_dups.setdefault(idx, []).append(f"#{s.get('id')} {sname}".strip())
        except Exception:
            return slots

    for i in range(4):
        spool = extra_slot_map.get(i)
        if not spool:
            sid = variables.get(f"box1_slot{i + 1}__spool_id")
            spool = spool_map.get(sid)
        if not spool:
            continue
        sid = spool.get("id")
        fil = spool.get("filament") or {}
        vendor = (fil.get("vendor") or {}).get("name") or ""
        fname = fil.get("name") or ""
        mat = (fil.get("material") or "").strip()
        color = normalize_hex(fil.get("color_hex") or fil.get("multi_color_hexes") or "")
        _raw_rem = spool.get("remaining_weight")
        rem_weight = round(float(_raw_rem), 1) if _raw_rem is not None else None
        rem = round(_raw_rem or 0)
        orca_profile = _parse_spoolman_extra(fil.get("extra"), "orca_profile") or _match_filament_by_material(mat)
        price = spool.get("price") if spool.get("price") is not None else fil.get("price")
        init_w = spool.get("initial_weight") or fil.get("weight") or 0
        unit_price = (float(price) / float(init_w)) if (price is not None and float(price) > 0 and float(init_w) > 0) else None
        full_name = " ".join(x for x in [vendor, fname] if x).strip() or f"Szpula #{sid}"
        meta = ", ".join(x for x in [mat, f"{rem} g"] if x)
        slots[i] = {
            "label": f"Slot {i + 1} (T{i}) — {full_name} ({meta})",
            "material": mat.upper(),
            "color": color,
            "spool": full_name,
            "spool_id": sid,
            "orca_profile": orca_profile,
            "profile_matched": bool(orca_profile),
            "conflict": (
                f"Slot {i + 1} ma przypisane {len(extra_slot_dups[i])} szpule w Spoolmanie: "
                + ", ".join(extra_slot_dups[i])
            ) if len(extra_slot_dups.get(i, [])) > 1 else "",
            "extruder_temp": fil.get("settings_extruder_temp"),
            "unit_price": unit_price,
            "remaining_weight": rem_weight,
            "loaded": slots[i].get("loaded", False),
            "box_state": slots[i].get("box_state"),
        }

    if not has_qidi_slots and MOONRAKER_URL:
        try:
            ra = requests.get(f"{MOONRAKER_URL}/server/spoolman/spool_id", timeout=2)
            active_sid = ra.json().get("result", {}).get("spool_id") if ra.ok else None
            if active_sid is not None:
                for i in range(4):
                    if slots[i].get("spool_id") == active_sid:
                        slots[i]["loaded"] = True
        except Exception:
            pass
    return slots

def render_slot_options(slots):
    def _slot_is_loaded(inf: dict) -> bool:
        v = inf.get("loaded")
        return v is True or v == 1 or str(v or "").strip().lower() in ("1", "true", "yes")

    loaded_slots = [i for i, info in sorted(slots.items()) if _slot_is_loaded(info)]
    priced = [
        (float(info["unit_price"]), i)
        for i, info in sorted(slots.items())
        if info.get("unit_price") is not None and float(info["unit_price"]) > 0
    ]
    if loaded_slots:
        best_idx = min(
            loaded_slots,
            key=lambda idx: (
                slots[idx].get("unit_price") is None,
                float(slots[idx].get("unit_price") or 0.0),
                idx,
            ),
        )
    elif priced:
        best_idx = min(priced)[1]
    else:
        non_empty = [
            i for i, info in sorted(slots.items())
            if info.get("spool_id") or info.get("material") or info.get("name")
        ]
        best_idx = non_empty[0] if non_empty else 0
    out = []
    for i in range(4):
        info = slots[i]
        _up = info.get("unit_price")
        _up_attr = "" if _up is None else str(_up)
        _rem_val = info.get("remaining_weight")
        _rem_attr = "" if _rem_val is None else str(_rem_val)
        _price_tag = ""
        if _up is not None and float(_up) > 0:
            _kg = float(_up) * 1000.0
            _kg_fmt = f"{_kg:.0f}" if abs(_kg - round(_kg)) < 0.05 else f"{_kg:.2f}"
            _price_tag = f" · {_kg_fmt} zł/kg"
        sel = " selected" if i == best_idx else ""
        prof = html.escape(info.get("orca_profile") or "")
        sid = "" if info.get("spool_id") is None else str(info["spool_id"])
        loaded = "1" if _slot_is_loaded(info) else "0"
        out.append(
            f'<option value="{i}"{sel} data-material="{html.escape(info["material"])}" '
            f'data-color="{html.escape(info["color"])}" data-profile="{prof}" data-spool-id="{sid}" data-loaded="{loaded}" data-unit-price="{_up_attr}" data-remaining="{_rem_attr}" data-conflict="{html.escape(info.get("conflict") or "")}" data-spoolman="{"1" if SPOOLMAN_URL else "0"}">'
            f'{html.escape(info["label"])}{_price_tag}</option>'
        )
    return "\n".join(out)
