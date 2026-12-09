import io
import pathlib
import re
import struct
import subprocess
import xml.etree.ElementTree as ET
import zipfile

def _mul3(a, b):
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
    )


def _rot_matrix_90(rx: int = 0, ry: int = 0, rz: int = 0):
    def _pow(base, steps):
        m = (1, 0, 0, 0, 1, 0, 0, 0, 1)
        for _ in range(steps % 4):
            m = _mul3(base, m)
        return m
    mx = _pow((1, 0, 0, 0, 0, -1, 0, 1, 0), int(round(rx / 90)))
    my = _pow((0, 0, 1, 0, 1, 0, -1, 0, 0), int(round(ry / 90)))
    mz = _pow((0, -1, 0, 1, 0, 0, 0, 0, 1), int(round(rz / 90)))
    return _mul3(mz, _mul3(my, mx))


def transform_stl_file(
    in_path: str,
    out_path: str,
    sx: float = 1.0,
    sy: float = 1.0,
    sz: float = 1.0,
    rx: int = 0,
    ry: int = 0,
    rz: int = 0,
):
    rx = (int(round(rx / 90)) % 4) * 90
    ry = (int(round(ry / 90)) % 4) * 90
    rz = (int(round(rz / 90)) % 4) * 90
    has_rot = bool(rx or ry or rz)
    m = _rot_matrix_90(rx, ry, rz) if has_rot else (1, 0, 0, 0, 1, 0, 0, 0, 1)

    def _rot_pt(x: float, y: float, z: float):
        if not has_rot:
            return x, y, z
        return (
            m[0] * x + m[1] * y + m[2] * z,
            m[3] * x + m[4] * y + m[5] * z,
            m[6] * x + m[7] * y + m[8] * z,
        )

    raw = pathlib.Path(in_path).read_bytes()
    is_bin = False
    if len(raw) >= 84:
        tri_count = struct.unpack_from('<I', raw, 80)[0]
        if len(raw) == 84 + tri_count * 50:
            is_bin = True
            unpack_tri = struct.Struct('<12fH').unpack_from
            pack_tri = struct.Struct('<12fH').pack
            tris = []
            min_z = float('inf')
            for i in range(tri_count):
                vals = unpack_tri(raw, 84 + i * 50)
                v1 = _rot_pt(vals[3], vals[4], vals[5])
                v2 = _rot_pt(vals[6], vals[7], vals[8])
                v3 = _rot_pt(vals[9], vals[10], vals[11])
                if has_rot:
                    min_z = min(min_z, v1[2], v2[2], v3[2])
                tris.append((v1, v2, v3, vals[12]))
            z_off = min_z if (has_rot and min_z != float('inf')) else 0.0
            buf = bytearray(raw[:84])
            for v1, v2, v3, attr in tris:
                buf.extend(pack_tri(
                    0.0, 0.0, 0.0,
                    v1[0] * sx, v1[1] * sy, (v1[2] - z_off) * sz,
                    v2[0] * sx, v2[1] * sy, (v2[2] - z_off) * sz,
                    v3[0] * sx, v3[1] * sy, (v3[2] - z_off) * sz,
                    attr,
                ))
            pathlib.Path(out_path).write_bytes(bytes(buf))
    if not is_bin:
        text = raw.decode('utf-8', errors='ignore')
        v_pat = re.compile(r'vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)')
        rot_verts = [
            _rot_pt(float(match.group(1)), float(match.group(2)), float(match.group(3)))
            for match in v_pat.finditer(text)
        ]
        z_off = min((v[2] for v in rot_verts), default=0.0) if has_rot else 0.0
        it = iter(rot_verts)

        def _repl(_m):
            vx, vy, vz = next(it)
            return f'vertex {vx * sx:.6g} {vy * sy:.6g} {(vz - z_off) * sz:.6g}'

        out_text = v_pat.sub(_repl, text)
        if has_rot:
            out_text = re.sub(
                r'facet\s+normal\s+[-+0-9.eE]+\s+[-+0-9.eE]+\s+[-+0-9.eE]+',
                'facet normal 0 0 0',
                out_text,
            )
        pathlib.Path(out_path).write_text(out_text, encoding='utf-8')


def scale_stl_file(in_path: str, out_path: str, sx: float, sy: float, sz: float):
    transform_stl_file(in_path, out_path, sx, sy, sz, 0, 0, 0)


import functools as _scad_functools


@_scad_functools.lru_cache(maxsize=1)
def _detect_openscad_flags() -> tuple[str, ...]:
    flags: list[str] = []
    try:
        r = subprocess.run(
            ["openscad", "--help"],
            capture_output=True,
            text=True,
            timeout=5,
        )
        help_txt = f"{r.stdout or ''}\n{r.stderr or ''}"
        if "binstl" in help_txt:
            flags.extend(["--export-format", "binstl"])
        if "--backend" in help_txt and "manifold" in help_txt.lower():
            flags.append("--backend=Manifold")
    except Exception:
        pass
    return tuple(flags)


def compile_scad_to_stl(scad_path: str, stl_path: str, preview: bool = False):
    cmd = ["openscad", *_detect_openscad_flags()]
    if preview:
        cmd.extend(["-D", "$preview=true"])
    cmd.extend(["-o", stl_path, scad_path])
    return subprocess.run(
        cmd,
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
