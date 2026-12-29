"""Build multi-object / multi-slot OrcaSlicer 3MF bundles and parse plate plans from G-code."""

from __future__ import annotations

import json
import os
import pathlib
import re
import struct
import zipfile
from xml.sax.saxutils import escape as xml_escape

from .model_utils import convert_3mf_to_stl_bytes

VALID_INFILL_PATTERNS = {
    "gyroid",
    "grid",
    "cubic",
    "adaptivecubic",
    "crosshatch",
    "rectilinear",
    "alignedrectilinear",
    "triangles",
    "3dhoneycomb",
    "lightning",
}
SOLID_COMPATIBLE_PATTERNS = {"rectilinear", "alignedrectilinear", "monotonic", "monotonicline"}


def _parse_stl_bytes(data: bytes) -> tuple[list[tuple[float, float, float]], list[tuple[int, int, int]], tuple[float, float, float]]:
    """Parse binary or ASCII STL bytes into deduplicated vertices, triangles, and (sx, sy, sz) size.

    Centers the mesh in XY around (0, 0) and places min Z at 0.0.
    """
    raw_tris: list[tuple[tuple[float, float, float], tuple[float, float, float], tuple[float, float, float]]] = []

    is_binary = False
    if len(data) >= 84:
        tri_count = struct.unpack_from("<I", data, 80)[0]
        if 84 + tri_count * 50 == len(data) and tri_count > 0:
            is_binary = True
            off = 84
            unpack_tri = struct.Struct("<12fH").unpack_from
            for _ in range(tri_count):
                vals = unpack_tri(data, off)
                off += 50
                raw_tris.append((
                    (vals[3], vals[4], vals[5]),
                    (vals[6], vals[7], vals[8]),
                    (vals[9], vals[10], vals[11]),
                ))

    if not is_binary:
        text = data.decode("utf-8", errors="ignore")
        cur: list[tuple[float, float, float]] = []
        for ln in text.splitlines():
            s = ln.strip()
            if s.lower().startswith("vertex "):
                parts = s.split()
                if len(parts) >= 4:
                    try:
                        cur.append((float(parts[1]), float(parts[2]), float(parts[3])))
                        if len(cur) == 3:
                            raw_tris.append((cur[0], cur[1], cur[2]))
                            cur = []
                    except ValueError:
                        pass

    if not raw_tris:
        raise ValueError("Empty or invalid STL mesh")

    min_x = min_y = min_z = float("inf")
    max_x = max_y = max_z = float("-inf")
    for a, b, c in raw_tris:
        for x, y, z in (a, b, c):
            if x < min_x:
                min_x = x
            if x > max_x:
                max_x = x
            if y < min_y:
                min_y = y
            if y > max_y:
                max_y = y
            if z < min_z:
                min_z = z
            if z > max_z:
                max_z = z

    cx = (min_x + max_x) * 0.5
    cy = (min_y + max_y) * 0.5
    z0 = min_z
    size = (max(0.0, max_x - min_x), max(0.0, max_y - min_y), max(0.0, max_z - min_z))

    vert_map: dict[tuple[float, float, float], int] = {}
    vertices: list[tuple[float, float, float]] = []
    triangles: list[tuple[int, int, int]] = []

    for a, b, c in raw_tris:
        idxs = []
        for x, y, z in (a, b, c):
            nx = round(x - cx, 5)
            ny = round(y - cy, 5)
            nz = round(z - z0, 5)
            key = (nx, ny, nz)
            vi = vert_map.get(key)
            if vi is None:
                vi = len(vertices)
                vert_map[key] = vi
                vertices.append(key)
            idxs.append(vi)
        if idxs[0] != idxs[1] and idxs[1] != idxs[2] and idxs[2] != idxs[0]:
            triangles.append((idxs[0], idxs[1], idxs[2]))

    if not triangles:
        raise ValueError("No valid triangles after mesh cleanup")

    return vertices, triangles, size


def load_mesh_from_path(path: str) -> tuple[list[tuple[float, float, float]], list[tuple[int, int, int]], tuple[float, float, float]]:
    """Load mesh from .stl or .3mf path."""
    p = pathlib.Path(path)
    if p.suffix.lower() == ".3mf":
        stl_bytes = convert_3mf_to_stl_bytes(p.read_bytes())
        if not stl_bytes:
            raise ValueError(f"Could not extract mesh from 3MF: {p.name}")
        return _parse_stl_bytes(stl_bytes)
    return _parse_stl_bytes(p.read_bytes())


def sanitize_object_name(name: str, fallback: str) -> str:
    stem = pathlib.Path(str(name or "")).stem or str(name or "")
    clean = re.sub(r"[^a-zA-Z0-9._-]+", "_", stem).strip("._")
    return clean or fallback


def _build_override_metadata_lines(overrides: dict | None) -> list[str]:
    if not isinstance(overrides, dict):
        return []
    meta: list[tuple[str, str]] = []

    wl = str(overrides.get("wall_loops") or "").strip()
    if wl.isdigit():
        meta.append(("wall_loops", str(max(1, min(20, int(wl))))))

    idens = str(overrides.get("infill_density") or "").strip().rstrip("%").strip()
    ipat = str(overrides.get("infill_pattern") or "").strip().lower()
    if idens.isdigit():
        idi = max(0, min(100, int(idens)))
        meta.append(("sparse_infill_density", f"{idi}%"))
        if idi == 100 and ipat and ipat not in SOLID_COMPATIBLE_PATTERNS:
            ipat = "rectilinear"
        elif idi == 100 and not ipat:
            ipat = "rectilinear"
    if ipat in VALID_INFILL_PATTERNS:
        meta.append(("sparse_infill_pattern", ipat))

    sup = str(overrides.get("support") or "").strip().lower()
    if sup == "off":
        meta.append(("enable_support", "0"))
    elif sup == "auto":
        meta.append(("enable_support", "1"))
        meta.append(("support_type", "tree(auto)"))
        meta.append(("support_on_build_plate_only", "0"))
    elif sup == "build_plate":
        meta.append(("enable_support", "1"))
        meta.append(("support_type", "tree(auto)"))
        meta.append(("support_on_build_plate_only", "1"))
    elif sup == "normal_snug_plate":
        meta.append(("enable_support", "1"))
        meta.append(("support_type", "normal(auto)"))
        meta.append(("support_style", "snug"))
        meta.append(("support_on_build_plate_only", "1"))
    elif sup == "normal_snug":
        meta.append(("enable_support", "1"))
        meta.append(("support_type", "normal(auto)"))
        meta.append(("support_style", "snug"))
        meta.append(("support_on_build_plate_only", "0"))

    seam = str(overrides.get("seam_position") or "").strip().lower()
    if seam in {"aligned", "back", "nearest", "random"}:
        meta.append(("seam_position", seam))

    brim = str(overrides.get("brim") or "").strip().lower()
    if brim == "off":
        meta.append(("brim_type", "no_brim"))
    elif brim == "auto":
        meta.append(("brim_type", "auto_brim"))
    elif brim == "on":
        meta.append(("brim_type", "outer_only"))
        bw_raw = str(overrides.get("brim_width") or "").strip().replace(",", ".")
        if bw_raw:
            try:
                bw = max(1.0, min(30.0, float(bw_raw)))
                meta.append(("brim_width", f"{bw:.1f}".rstrip("0").rstrip(".")))
            except ValueError:
                pass
        bg_raw = str(overrides.get("brim_object_gap") or "").strip().replace(",", ".")
        if bg_raw:
            try:
                bg = max(0.0, min(2.0, float(bg_raw)))
                meta.append(("brim_object_gap", f"{bg:.2f}".rstrip("0").rstrip(".")))
            except ValueError:
                pass

    return [f'    <metadata key="{xml_escape(k)}" value="{xml_escape(v)}"/>' for k, v in meta]


def build_orca_3mf_bundle(
    entries: list[dict],
    out_path: str,
    *,
    by_object: bool = False,
    bed_x: float = 270.0,
    bed_y: float = 270.0,
    clearance_height: float = 47.0,
) -> dict:
    """Build an OrcaSlicer-compatible .3mf file with per-object extruder & print overrides.

    Each entry in `entries` is:
        {
            "path": str,           # STL or 3MF path (already scaled/rotated)
            "name": str,
            "copies": int,
            "slot": int,           # 0..3
            "overrides": dict,     # optional per-object overrides
        }
    """
    loaded: list[dict] = []
    for idx, ent in enumerate(entries):
        verts, tris, size = load_mesh_from_path(ent["path"])
        copies = max(1, min(100, int(ent.get("copies") or 1)))
        slot = max(0, min(3, int(ent.get("slot") or 0)))
        base_name = sanitize_object_name(ent.get("name") or f"part_{idx + 1}", f"part_{idx + 1}")
        loaded.append({
            "idx": idx,
            "name": base_name,
            "copies": copies,
            "slot": slot,
            "overrides": ent.get("overrides") or {},
            "verts": verts,
            "tris": tris,
            "size": size,
        })

    if not loaded:
        raise ValueError("No entries to pack into 3MF")

    # Flatten copies into individual objects so by_object ordering and per-object names are deterministic
    expanded: list[dict] = []
    for item in loaded:
        for c_idx in range(item["copies"]):
            obj_name = f"{item['name']}_{c_idx + 1}" if item["copies"] > 1 else item["name"]
            expanded.append({
                "src_idx": item["idx"],
                "copy_idx": c_idx,
                "name": obj_name,
                "slot": item["slot"],
                "overrides": item["overrides"],
                "verts": item["verts"],
                "tris": item["tris"],
                "size": item["size"],
            })

    if by_object:
        # Lowest objects MUST be printed first to avoid gantry/rod collision
        expanded.sort(key=lambda o: (round(o["size"][2], 2), max(o["size"][0], o["size"][1]), o["src_idx"], o["copy_idx"]))

    # Ensure unique object names
    seen_names: dict[str, int] = {}
    for o in expanded:
        n = o["name"]
        if n in seen_names:
            seen_names[n] += 1
            o["name"] = f"{n}_{seen_names[n]}"
        else:
            seen_names[n] = 1

    # Initial placement (spread across bed; --arrange 1 will optimize further)
    n_objs = len(expanded)
    obj_xml_parts: list[str] = []
    build_items: list[str] = []
    settings_parts: list[str] = ['<?xml version="1.0" encoding="UTF-8"?>', "<config>"]
    summary_objects: list[dict] = []

    for oid, o in enumerate(expanded, 1):
        vs = "".join(f'<vertex x="{x}" y="{y}" z="{z}"/>' for x, y, z in o["verts"])
        ts = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in o["tris"])
        obj_xml_parts.append(
            f'<object id="{oid}" type="model"><mesh><vertices>{vs}</vertices><triangles>{ts}</triangles></mesh></object>'
        )

        if n_objs == 1:
            px, py = bed_x * 0.5, bed_y * 0.5
        elif n_objs == 2 and by_object:
            # Spread diagonally across bed (back-right & front-left)
            px, py = (bed_x * 0.72, bed_y * 0.72) if oid == 1 else (bed_x * 0.28, bed_y * 0.28)
        else:
            cols = max(1, int(n_objs ** 0.5 + 0.999))
            rows = max(1, (n_objs + cols - 1) // cols)
            col = (oid - 1) % cols
            row = (oid - 1) // cols
            px = bed_x * (col + 1) / (cols + 1)
            py = bed_y * (row + 1) / (rows + 1)

        build_items.append(
            f'<item objectid="{oid}" transform="1 0 0 0 1 0 0 0 1 {px:.2f} {py:.2f} 0"/>'
        )

        settings_parts.append(f'  <object id="{oid}">')
        settings_parts.append(f'    <metadata key="name" value="{xml_escape(o["name"])}"/>')
        settings_parts.append(f'    <metadata key="extruder" value="{o["slot"] + 1}"/>')
        settings_parts.extend(_build_override_metadata_lines(o["overrides"]))
        settings_parts.append("  </object>")

        summary_objects.append({
            "order": oid,
            "name": o["name"],
            "slot": o["slot"],
            "size_mm": [round(o["size"][0], 1), round(o["size"][1], 1), round(o["size"][2], 1)],
        })

    settings_parts.append("</config>")

    clearance_warnings: list[str] = []
    if by_object and len(expanded) > 1:
        for o in expanded[:-1]:
            if o["size"][2] > clearance_height:
                clearance_warnings.append(
                    f"{o['name']} ({o['size'][2]:.1f} mm > {clearance_height:.0f} mm)"
                )

    model_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
        "<resources>"
        + "".join(obj_xml_parts)
        + "</resources><build>"
        + "".join(build_items)
        + "</build></model>"
    )
    content_types_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
        '<Default Extension="config" ContentType="text/xml"/>'
        "</Types>"
    )
    rels_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Target="/3D/3dmodel.model" Id="rel-1" '
        'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>'
        "</Relationships>"
    )

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    def _write_det_zip(zf: zipfile.ZipFile, arcname: str, data: str | bytes) -> None:
        zi = zipfile.ZipInfo(filename=arcname, date_time=(2025, 1, 1, 0, 0, 0))
        zi.compress_type = zipfile.ZIP_DEFLATED
        zi.external_attr = 0o644 << 16
        zf.writestr(zi, data)

    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zf:
        _write_det_zip(zf, "[Content_Types].xml", content_types_xml)
        _write_det_zip(zf, "_rels/.rels", rels_xml)
        _write_det_zip(zf, "3D/3dmodel.model", model_xml)
        _write_det_zip(zf, "Metadata/model_settings.config", "\n".join(settings_parts))

    used_slots = sorted({o["slot"] for o in expanded})
    return {
        "objects": summary_objects,
        "used_slots": used_slots,
        "multi_slot": len(used_slots) > 1,
        "clearance_warnings": clearance_warnings,
    }


def _clean_eo_label(name: str) -> str:
    return re.sub(r"_id_\d+_copy_\d+$", "", name)


def parse_gcode_plate_plan(gcode: str, default_slot: int = 0) -> dict:
    """Extract object polygons, print order, used slots, and tool changes from G-code."""
    cur_tool = max(0, min(3, int(default_slot or 0)))
    m_ext = re.search(r"\bEXTRUDER=(\d+)\b", gcode[:25000])
    if m_ext:
        cur_tool = max(0, min(3, int(m_ext.group(1))))

    first_tool = cur_tool
    used_tools: set[int] = set()
    tool_changes = 0
    saw_tool_change_macro = False
    is_by_object_hdr = False

    defs: dict[str, dict] = {}
    order_list: list[str] = []
    obj_tools: dict[str, list[int]] = {}
    transitions = 0
    last_obj = None

    for raw_ln in gcode.splitlines():
        ln = raw_ln.strip()
        if not ln:
            continue
        if ln.startswith(";"):
            if "print_sequence" in ln and "by object" in ln.lower():
                is_by_object_hdr = True
            continue
        if ln.startswith("EXCLUDE_OBJECT_DEFINE "):
            m_name = re.search(r"\bNAME=(\S+)", ln)
            if not m_name:
                continue
            oname = m_name.group(1)
            center = None
            m_c = re.search(r"\bCENTER=([-\d.]+),([-\d.]+)", ln)
            if m_c:
                try:
                    center = [round(float(m_c.group(1)), 2), round(float(m_c.group(2)), 2)]
                except ValueError:
                    pass
            polygon = []
            m_p = re.search(r"\bPOLYGON=(\[\[.*?\]\])", ln)
            if m_p:
                try:
                    raw_poly = json.loads(m_p.group(1))
                    if isinstance(raw_poly, list):
                        polygon = [[round(float(p[0]), 2), round(float(p[1]), 2)] for p in raw_poly if len(p) >= 2]
                except Exception:
                    pass
            defs[oname] = {"name": oname, "label": _clean_eo_label(oname), "center": center, "polygon": polygon}
        elif ln.startswith("TOOL_CHANGE_START "):
            m_t = re.search(r"\bT=(\d+)\b", ln)
            m_f = re.search(r"\bF=(\d+)\b", ln)
            if m_f:
                used_tools.add(max(0, min(3, int(m_f.group(1)))))
            if m_t:
                nxt = max(0, min(3, int(m_t.group(1))))
                if nxt != cur_tool:
                    tool_changes += 1
                cur_tool = nxt
                used_tools.add(cur_tool)
                saw_tool_change_macro = True
        elif ln[0] == "T" and len(ln) <= 24:
            m_tcmd = re.match(r"^T(\d+)(?:\s*(?:;.*)?)$", ln)
            if m_tcmd:
                nxt = max(0, min(3, int(m_tcmd.group(1))))
                if nxt != cur_tool and not saw_tool_change_macro:
                    tool_changes += 1
                saw_tool_change_macro = False
                cur_tool = nxt
                used_tools.add(cur_tool)
        elif ln.startswith("EXCLUDE_OBJECT_START "):
            m_name = re.search(r"\bNAME=(\S+)", ln)
            if not m_name:
                continue
            oname = m_name.group(1)
            used_tools.add(cur_tool)
            if oname not in obj_tools:
                order_list.append(oname)
                obj_tools[oname] = []
            if cur_tool not in obj_tools[oname]:
                obj_tools[oname].append(cur_tool)
            if oname != last_obj:
                transitions += 1
                last_obj = oname

    if not used_tools:
        used_tools.add(first_tool)

    # Assemble ordered object list
    ordered_names = list(order_list) + [n for n in defs if n not in obj_tools]
    objects = []
    for idx, oname in enumerate(ordered_names, 1):
        d = defs.get(oname) or {"name": oname, "label": _clean_eo_label(oname), "center": None, "polygon": []}
        tools = obj_tools.get(oname) or [first_tool]
        objects.append({
            "order": idx,
            "name": oname,
            "label": d["label"],
            "tool": tools[0],
            "tools": tools,
            "center": d["center"],
            "polygon": d["polygon"],
        })

    used_slots = sorted(used_tools)
    is_by_object = is_by_object_hdr or (len(objects) > 1 and transitions == len(objects))
    return {
        "print_sequence": "by_object" if is_by_object else "by_layer",
        "first_tool": first_tool,
        "used_slots": used_slots,
        "multi_slot": len(used_slots) > 1,
        "tool_changes": tool_changes,
        "objects": objects,
    }
