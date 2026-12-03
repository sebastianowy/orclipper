import io
import pathlib
import re
import struct
import subprocess
import xml.etree.ElementTree as ET
import zipfile

def scale_stl_file(in_path: str, out_path: str, sx: float, sy: float, sz: float):
    raw = pathlib.Path(in_path).read_bytes()
    is_bin = False
    if len(raw) >= 84:
        tri_count = struct.unpack_from('<I', raw, 80)[0]
        if len(raw) == 84 + tri_count * 50:
            is_bin = True
            buf = bytearray(raw[:84])
            unpack_tri = struct.Struct('<12fH').unpack_from
            pack_tri = struct.Struct('<12fH').pack
            for i in range(tri_count):
                vals = unpack_tri(raw, 84 + i * 50)
                buf.extend(pack_tri(
                    0.0, 0.0, 0.0,
                    vals[3] * sx, vals[4] * sy, vals[5] * sz,
                    vals[6] * sx, vals[7] * sy, vals[8] * sz,
                    vals[9] * sx, vals[10] * sy, vals[11] * sz,
                    vals[12],
                ))
            pathlib.Path(out_path).write_bytes(bytes(buf))
    if not is_bin:
        text = raw.decode('utf-8', errors='ignore')
        def _repl(m):
            x, y, z = float(m.group(1)) * sx, float(m.group(2)) * sy, float(m.group(3)) * sz
            return f'vertex {x:.6g} {y:.6g} {z:.6g}'
        scaled = re.sub(r'vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)', _repl, text)
        pathlib.Path(out_path).write_text(scaled, encoding='utf-8')

def compile_scad_to_stl(scad_path: str, stl_path: str):
    return subprocess.run(
        ["openscad", "-o", stl_path, scad_path],
        capture_output=True,
        text=True,
        timeout=120,
    )

IDENT_MAT = (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0)

def _parse_mat(attr: str):
    if not attr:
        return IDENT_MAT
    vals = [float(x) for x in attr.split()]
    return tuple(vals) if len(vals) == 12 else IDENT_MAT

def _mul_mat(a, b):
    return (
        a[0]*b[0] + a[1]*b[3] + a[2]*b[6],
        a[0]*b[1] + a[1]*b[4] + a[2]*b[7],
        a[0]*b[2] + a[1]*b[5] + a[2]*b[8],
        a[3]*b[0] + a[4]*b[3] + a[5]*b[6],
        a[3]*b[1] + a[4]*b[4] + a[5]*b[7],
        a[3]*b[2] + a[4]*b[5] + a[5]*b[8],
        a[6]*b[0] + a[7]*b[3] + a[8]*b[6],
        a[6]*b[1] + a[7]*b[4] + a[8]*b[7],
        a[6]*b[2] + a[7]*b[5] + a[8]*b[8],
        a[9]*b[0] + a[10]*b[3] + a[11]*b[6] + b[9],
        a[9]*b[1] + a[10]*b[4] + a[11]*b[7] + b[10],
        a[9]*b[2] + a[10]*b[5] + a[11]*b[8] + b[11],
    )

def _apply_mat(v, m):
    x, y, z = v
    return (
        x*m[0] + y*m[3] + z*m[6] + m[9],
        x*m[1] + y*m[4] + z*m[7] + m[10],
        x*m[2] + y*m[5] + z*m[8] + m[11],
    )

def _tag(el):
    return el.tag.rsplit("}", 1)[-1]

def convert_3mf_to_stl_bytes(raw_bytes: bytes) -> bytes:
    models = {}
    build_items = []
    with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
        model_names = [n for n in zf.namelist() if n.lower().endswith(".model")]
        for name in model_names:
            norm = "/" + name.lstrip("/")
            root = ET.fromstring(zf.read(name))
            objs = {}
            for el in root.iter():
                if _tag(el) == "object":
                    oid = el.attrib.get("id")
                    if not oid:
                        continue
                    verts, tris, comps = [], [], []
                    for child in el:
                        t = _tag(child)
                        if t == "mesh":
                            for sub in child:
                                st = _tag(sub)
                                if st == "vertices":
                                    verts = [(float(v.attrib["x"]), float(v.attrib["y"]), float(v.attrib["z"])) for v in sub if _tag(v) == "vertex"]
                                elif st == "triangles":
                                    tris = [(int(tr.attrib["v1"]), int(tr.attrib["v2"]), int(tr.attrib["v3"])) for tr in sub if _tag(tr) == "triangle"]
                        elif t == "components":
                            for c in child:
                                if _tag(c) == "component":
                                    cpath = None
                                    for k, v in c.attrib.items():
                                        if k.endswith("}path") or k == "path":
                                            cpath = "/" + v.lstrip("/")
                                    comps.append((cpath or norm, c.attrib.get("objectid"), _parse_mat(c.attrib.get("transform", ""))))
                    objs[oid] = (verts, tris, comps)
                elif _tag(el) == "build" and norm.lower().endswith("/3dmodel.model"):
                    for item in el:
                        if _tag(item) == "item":
                            ipath = None
                            for k, v in item.attrib.items():
                                if k.endswith("}path") or k == "path":
                                    ipath = "/" + v.lstrip("/")
                            build_items.append((ipath or norm, item.attrib.get("objectid"), _parse_mat(item.attrib.get("transform", ""))))
            models[norm] = objs

    out_tris = []
    def emit(mpath, oid, mat, depth=0):
        if depth > 16:
            return
        obj = models.get(mpath, {}).get(oid)
        if not obj:
            return
        verts, tris, comps = obj
        if verts and tris:
            tverts = [_apply_mat(v, mat) for v in verts]
            for i1, i2, i3 in tris:
                out_tris.append((tverts[i1], tverts[i2], tverts[i3]))
        for cpath, coid, cmat in comps:
            emit(cpath, coid, _mul_mat(cmat, mat), depth + 1)

    for mpath, oid, mat in build_items:
        emit(mpath, oid, mat)

    if not out_tris:
        for mpath, objs in models.items():
            for oid, (verts, tris, _) in objs.items():
                if verts and tris:
                    for i1, i2, i3 in tris:
                        out_tris.append((verts[i1], verts[i2], verts[i3]))

    buf = bytearray(struct.pack("<80sI", b"orclipper 3MF Preview", len(out_tris)))
    pack_tri = struct.Struct("<12fH").pack
    for v1, v2, v3 in out_tris:
        buf.extend(pack_tri(0.0, 0.0, 0.0, v1[0], v1[1], v1[2], v2[0], v2[1], v2[2], v3[0], v3[1], v3[2], 0))
    return bytes(buf)
