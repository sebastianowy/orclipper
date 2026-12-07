import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import time
import uuid
import zipfile

from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import FileResponse, JSONResponse

from .config import JOBS_DIR, MACHINE_PROFILE, ORCA_CONFIG_DIR, ORCA_SLICER_BIN, PROCESS_DIR
from .jobs import cleanup_old_jobs, _nat_key, parse_gcode_stats
from .model_utils import compile_scad_to_stl, convert_3mf_to_stl_bytes, transform_stl_file
from .profiles import _resolve_filament_path, fetch_slots_info
from .projects_queue import link_gcode_project, save_project_recipe, store_blob

router = APIRouter()

import threading as _slice_threading

def _slice_status_path(task_id: str) -> pathlib.Path:
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    return JOBS_DIR / f"slice_task_{task_id}.json"


def _extract_orca_stage(line: str) -> str:
    s = (line or "").strip()
    if not s:
        return ""
    if s.startswith("orientation:") or s.startswith("best:"):
        return "Auto-orientacja…"
    s = re.sub(r"^\[[^\]]+\]\s*(?:\[[^\]]+\]\s*)?", "", s).strip()
    if not s or len(s) < 3:
        return ""
    return s[:72] + ("…" if len(s) > 72 else "")


def _exec_orca_streaming(full_cmd: list[str], *args, task_id: str | None = None, cwd=None, env=None, **kwargs) -> subprocess.CompletedProcess:
    lines: list[str] = []
    last_emit = 0.0
    with subprocess.Popen(
        full_cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        errors="replace",
        bufsize=1,
        cwd=cwd,
        env=env,
    ) as proc:
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            ln = raw_line.rstrip("\r\n")
            lines.append(ln)
            if ln.strip():
                print(f"[ORCA] {ln}", flush=True)
                if task_id:
                    now = time.monotonic()
                    if now - last_emit >= 0.8:
                        stage = _extract_orca_stage(ln)
                        if stage:
                            last_emit = now
                            _write_slice_status(task_id, {
                                "task_id": task_id,
                                "running": True,
                                "done": False,
                                "status_code": 200,
                                "stage": stage,
                                "result": None,
                            })
        rc = proc.wait()
    return subprocess.CompletedProcess(full_cmd, rc, stdout="\n".join(lines), stderr="")

def _write_slice_status(task_id: str, data: dict) -> None:
    p = _slice_status_path(task_id)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)

@router.get("/api/slice/status/{task_id}")
def api_slice_status(task_id: str):
    if not re.fullmatch(r"[0-9a-f]{12}", task_id):
        return JSONResponse({"status": "invalid_task"}, status_code=400)
    p = _slice_status_path(task_id)
    if not p.is_file():
        return JSONResponse({"status": "not_found"}, status_code=404)
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        return JSONResponse({"status": "error", "detail": str(e)}, status_code=500)


def _build_slice_hints(
    rc: int,
    full_out: str,
    auto_orient: bool,
    enable_support: bool,
    has_3mf: bool,
) -> str:
    low = (full_out or "").lower()
    hints: list[str] = []

    if rc == 137:
        hints.append("Brak pamięci RAM (OOM Killer, kod 137) — wyłącz 'Auto-orientację', zmniejsz liczbę kopii lub zwiększ RAM/Swap.")
    elif rc in (134, 139, -6, -11):
        hints.append(f"OrcaSlicer niespodziewanie się wyłączył (kod {rc}) — wyłącz 'Auto-orientację' i ustaw model ręcznie obrotem 90°.")
    elif rc == 232 and has_3mf:
        hints.append("Plik .3mf zawiera nieobsługiwaną strukturę — wyeksportuj model jako .stl.")

    if any(k in low for k in ("outside", "out of", "exceed", "too large", "doesn't fit", "does not fit")):
        hints.append("Model prawdopodobnie nie mieści się na stole — zmniejsz skalę, obróć o 90° lub wyłącz Rondo (Brim).")
    if any(k in low for k in ("non-manifold", "manifold", "empty", "no geometry", "0 triangles", "corrupt")):
        hints.append("Uszkodzona lub pusta siatka modelu — napraw plik STL przed cięciem.")
    if auto_orient and ("orient" in low or not hints):
        hints.append("Spróbuj wyłączyć 'Auto-orientację' i obrócić model ręcznie w Kroku 1.")
    if enable_support and "support" in low:
        hints.append("Problem z generowaniem podpór (Tree) — zmień orientację modelu lub wyłącz podpory.")

    if not hints:
        return ""
    # Deduplikacja z zachowaniem kolejności
    uniq = list(dict.fromkeys(hints))
    return "\n\n[Sugestie]\n• " + "\n• ".join(uniq)


@router.post("/slice")
async def slice_model(
    file: UploadFile = File(None),
    scad_code: str = Form(""),
    scad_name: str = Form("openscad_model"),
    process: str = Form(...),
    filament: str = Form(""),
    slot: int = Form(0),
    auto_orient: bool = Form(False),
    auto_arrange: bool = Form(False),
    copies: int = Form(1),
    scale_x: float = Form(1.0),
    scale_y: float = Form(1.0),
    scale_z: float = Form(1.0),
    rot_x: int = Form(0),
    rot_y: int = Form(0),
    rot_z: int = Form(0),
    enable_support: bool = Form(False),
    variable_layer_height: bool = Form(False),
    wall_loops: str = Form(""),
    infill_density: str = Form(""),
    infill_pattern: str = Form(""),
    layer_height: str = Form(""),
    top_shell_layers: str = Form(""),
    bottom_shell_layers: str = Form(""),
    brim_mode: str = Form("auto"),
    brim_width: float = Form(5.0),
    files: list[UploadFile] = File(default=[]),
    items_meta: str = Form(""),
    async_mode: bool = Form(False),
):
    cleanup_old_jobs()
    proc_path = PROCESS_DIR / os.path.basename(process)
    if not filament.strip():
        slot_info = fetch_slots_info().get(slot, {})
        filament = slot_info.get("orca_profile") or ""
    fil_path = _resolve_filament_path(filament)
    if not proc_path.is_file() or not fil_path:
        return JSONResponse({"status": "invalid_profile", "filament": filament}, status_code=400)

    workdir = tempfile.mkdtemp()
    bg_started = False
    try:
        out_dir = os.path.join(workdir, "out")
        os.makedirs(out_dir, exist_ok=True)
        all_inputs = []
        input_groups = []
        recipe_items = []

        def _maybe_transform(in_path, sx, sy, sz, rx=0, ry=0, rz=0):
            sx = max(0.01, min(float(sx), 20.0))
            sy = max(0.01, min(float(sy), 20.0))
            sz = max(0.01, min(float(sz), 20.0))
            rx = (int(round(float(rx or 0) / 90)) % 4) * 90
            ry = (int(round(float(ry or 0) / 90)) % 4) * 90
            rz = (int(round(float(rz or 0) / 90)) % 4) * 90
            has_scale = abs(sx - 1.0) > 1e-4 or abs(sy - 1.0) > 1e-4 or abs(sz - 1.0) > 1e-4
            has_rot = bool(rx or ry or rz)
            if has_scale or has_rot:
                if in_path.lower().endswith('.3mf'):
                    tmp_stl = os.path.join(workdir, pathlib.Path(in_path).stem + '_conv.stl')
                    pathlib.Path(tmp_stl).write_bytes(convert_3mf_to_stl_bytes(pathlib.Path(in_path).read_bytes()))
                    in_path = tmp_stl
                out_stl = os.path.join(workdir, pathlib.Path(in_path).stem + '_xform.stl')
                transform_stl_file(in_path, out_stl, sx, sy, sz, rx, ry, rz)
                return out_stl
            return in_path

        if items_meta.strip():
            meta_list = json.loads(items_meta)
            if not meta_list:
                return JSONResponse({"status": "missing_input"}, status_code=400)
            first_stem = "multi_plate"
            for idx, item in enumerate(meta_list):
                itype = item.get("type")
                icopies = max(1, min(int(item.get("copies", 1)), 100))
                if itype == "file":
                    fobj = files[int(item["file_index"])]
                    orig_name = os.path.basename(fobj.filename or f"model_{idx}.stl")
                    if orig_name.lower().endswith(".gcode.3mf"):
                        return JSONResponse({"status": "gcode_3mf_not_supported", "stderr": "Plik .gcode.3mf zawiera już gotowy G-code bez modelu 3D. Pobierz czysty .3mf lub .stl."}, status_code=400)
                    if idx == 0:
                        first_stem = pathlib.Path(orig_name).stem
                    in_path = os.path.join(workdir, f"p{idx}_{orig_name}")
                    with open(in_path, "wb") as f:
                        shutil.copyfileobj(fobj.file, f)
                    if orig_name.lower().endswith(".scad"):
                        stl_path = os.path.join(workdir, f"p{idx}_{pathlib.Path(orig_name).stem}.stl")
                        scad_res = compile_scad_to_stl(in_path, stl_path)
                        if scad_res.returncode != 0 or not os.path.isfile(stl_path):
                            return JSONResponse({"status": "scad_error", "stderr": (scad_res.stderr or scad_res.stdout)[-1500:]}, status_code=400)
                        in_path = stl_path
                elif itype == "scad":
                    base = re.sub(r"[^a-zA-Z0-9._-]+", "_", str(item.get("name") or f"scad_{idx}")).strip("._") or f"scad_{idx}"
                    if idx == 0:
                        first_stem = base
                    scad_path = os.path.join(workdir, f"p{idx}_{base}.scad")
                    in_path = os.path.join(workdir, f"p{idx}_{base}.stl")
                    pathlib.Path(scad_path).write_text(str(item.get("scad_code", "")), encoding="utf-8")
                    scad_res = compile_scad_to_stl(scad_path, in_path)
                    if scad_res.returncode != 0 or not os.path.isfile(in_path):
                        return JSONResponse({"status": "scad_error", "stderr": (scad_res.stderr or scad_res.stdout)[-1500:]}, status_code=400)
                else:
                    continue
                if itype == "file":
                    _orig_raw = pathlib.Path(os.path.join(workdir, f"p{idx}_{orig_name}")).read_bytes()
                    recipe_items.append({
                        "type": "file",
                        "name": orig_name,
                        "blob_sha": store_blob(_orig_raw),
                        "copies": icopies,
                        "scale_x": float(item.get("scale_x", 1.0)),
                        "scale_y": float(item.get("scale_y", 1.0)),
                        "scale_z": float(item.get("scale_z", 1.0)),
                        "rot_x": int(item.get("rot_x", 0) or 0),
                        "rot_y": int(item.get("rot_y", 0) or 0),
                        "rot_z": int(item.get("rot_z", 0) or 0),
                    })
                elif itype == "scad":
                    recipe_items.append({
                        "type": "scad",
                        "name": str(item.get("name") or base),
                        "scad_code": str(item.get("scad_code", "")),
                        "copies": icopies,
                        "scale_x": float(item.get("scale_x", 1.0)),
                        "scale_y": float(item.get("scale_y", 1.0)),
                        "scale_z": float(item.get("scale_z", 1.0)),
                        "rot_x": int(item.get("rot_x", 0) or 0),
                        "rot_y": int(item.get("rot_y", 0) or 0),
                        "rot_z": int(item.get("rot_z", 0) or 0),
                    })
                in_path = _maybe_transform(in_path, item.get("scale_x", 1.0), item.get("scale_y", 1.0), item.get("scale_z", 1.0), item.get("rot_x", 0), item.get("rot_y", 0), item.get("rot_z", 0))
                all_inputs.extend([in_path] * icopies)
                input_groups.append([in_path] * icopies)
            if not all_inputs:
                return JSONResponse({"status": "missing_input"}, status_code=400)
            safe_name = f"{first_stem}_multi{len(meta_list)}.stl" if len(meta_list) > 1 else f"{first_stem}.stl"
            copies = len(all_inputs)
        else:
            has_file = file is not None and bool(file.filename)
            if has_file:
                safe_name = os.path.basename(file.filename)
                if safe_name.lower().endswith(".gcode.3mf"):
                    return JSONResponse({"status": "gcode_3mf_not_supported", "stderr": "Plik .gcode.3mf zawiera już gotowy G-code bez modelu 3D. Pobierz czysty .3mf lub .stl."}, status_code=400)
                input_path = os.path.join(workdir, safe_name)
                with open(input_path, "wb") as f:
                    shutil.copyfileobj(file.file, f)
                if safe_name.lower().endswith(".scad"):
                    stl_path = os.path.join(workdir, pathlib.Path(safe_name).stem + ".stl")
                    scad_res = compile_scad_to_stl(input_path, stl_path)
                    if scad_res.returncode != 0 or not os.path.isfile(stl_path):
                        return JSONResponse({"status": "scad_error", "stderr": (scad_res.stderr or scad_res.stdout)[-1500:]}, status_code=400)
                    input_path = stl_path
            elif scad_code.strip():
                base = re.sub(r"[^a-zA-Z0-9._-]+", "_", scad_name.strip() or "openscad_model").strip("._") or "openscad_model"
                safe_name = base + ".stl"
                scad_path = os.path.join(workdir, base + ".scad")
                input_path = os.path.join(workdir, safe_name)
                pathlib.Path(scad_path).write_text(scad_code, encoding="utf-8")
                scad_res = compile_scad_to_stl(scad_path, input_path)
                if scad_res.returncode != 0 or not os.path.isfile(input_path):
                    return JSONResponse({"status": "scad_error", "stderr": (scad_res.stderr or scad_res.stdout)[-1500:]}, status_code=400)
            else:
                return JSONResponse({"status": "missing_input"}, status_code=400)

            if has_file:
                _orig_single = pathlib.Path(os.path.join(workdir, safe_name)).read_bytes()
                recipe_items.append({
                    "type": "file",
                    "name": safe_name,
                    "blob_sha": store_blob(_orig_single),
                    "copies": max(1, min(copies, 100)),
                    "scale_x": float(scale_x),
                    "scale_y": float(scale_y),
                    "scale_z": float(scale_z),
                    "rot_x": int(rot_x or 0),
                    "rot_y": int(rot_y or 0),
                    "rot_z": int(rot_z or 0),
                })
            else:
                recipe_items.append({
                    "type": "scad",
                    "name": scad_name.strip() or "openscad_model",
                    "scad_code": scad_code,
                    "copies": max(1, min(copies, 100)),
                    "scale_x": float(scale_x),
                    "scale_y": float(scale_y),
                    "scale_z": float(scale_z),
                    "rot_x": int(rot_x or 0),
                    "rot_y": int(rot_y or 0),
                    "rot_z": int(rot_z or 0),
                })
            input_path = _maybe_transform(input_path, scale_x, scale_y, scale_z, rot_x, rot_y, rot_z)
            copies = max(1, min(copies, 100))
            all_inputs = [input_path] * copies
            input_groups = [all_inputs]

        def _run_slice_pipeline(task_id: str | None = None):
            try:
                cmd = ["nice", "-n", "15", "xvfb-run", "-a", ORCA_SLICER_BIN, "--debug", os.getenv("ORCA_DEBUG_LEVEL", "2")]
                if auto_orient:
                    cmd += ["--orient", "1"]
                if auto_arrange or len(all_inputs) > 1:
                    cmd += ["--arrange", "1"]
                proc_cfg = json.loads(pathlib.Path(proc_path).read_text(encoding="utf-8"))
                proc_cfg["exclude_object"] = "1"
                proc_cfg["enable_support"] = "1" if enable_support else "0"
                if enable_support:
                    proc_cfg["support_type"] = "tree(auto)"
                if brim_mode == "on":
                    proc_cfg["brim_type"] = "outer_only"
                    proc_cfg["brim_width"] = str(max(1.0, min(float(brim_width), 30.0)))
                elif brim_mode == "off":
                    proc_cfg["brim_type"] = "no_brim"
                else:
                    proc_cfg["brim_type"] = "auto_brim"
                m_cfg = json.loads(pathlib.Path(MACHINE_PROFILE).read_text(encoding="utf-8"))
                bed_type = (
                    os.environ.get("BED_TYPE", "").strip()
                    or (m_cfg.get("curr_bed_type") or m_cfg.get("default_bed_type") or "").strip()
                    or "Textured PEI Plate"
                )
                m_cfg["support_multi_bed_types"] = "1"
                eff_machine_path = os.path.join(workdir, "machine_override.json")
                pathlib.Path(eff_machine_path).write_text(json.dumps(m_cfg), encoding="utf-8")

                _wl = (wall_loops or "").strip()
                if _wl.isdigit():
                    proc_cfg["wall_loops"] = str(max(1, min(20, int(_wl))))
                _ipat = (infill_pattern or "").strip().lower()
                if _ipat in {"gyroid", "grid", "cubic", "adaptivecubic", "crosshatch", "rectilinear", "alignedrectilinear", "triangles", "3dhoneycomb", "lightning"}:
                    proc_cfg["sparse_infill_pattern"] = _ipat
                _idens = (infill_density or "").strip().rstrip("%").strip()
                if _idens.isdigit():
                    _id_i = max(0, min(100, int(_idens)))
                    proc_cfg["sparse_infill_density"] = f"{_id_i}%"
                    if _id_i == 100 and str(proc_cfg.get("sparse_infill_pattern") or "").lower() not in {"rectilinear", "alignedrectilinear", "monotonic", "monotonicline"}:
                        proc_cfg["sparse_infill_pattern"] = "rectilinear"
                _lh_raw = (layer_height or "").strip().replace(",", ".")
                _lh_set = False
                if _lh_raw:
                    try:
                        _lh_val = float(_lh_raw)
                        if 0.04 <= _lh_val <= 0.60:
                            proc_cfg["layer_height"] = f"{_lh_val:.2f}".rstrip("0").rstrip(".")
                            _lh_set = True
                    except ValueError:
                        pass
                _tl = (top_shell_layers or "").strip()
                if _tl.isdigit():
                    proc_cfg["top_shell_layers"] = str(max(0, min(50, int(_tl))))
                    proc_cfg["top_shell_thickness"] = "0"
                _bl = (bottom_shell_layers or "").strip()
                if _bl.isdigit():
                    proc_cfg["bottom_shell_layers"] = str(max(0, min(50, int(_bl))))
                    proc_cfg["bottom_shell_thickness"] = "0"
                if variable_layer_height and not _lh_set and "layer_height" in proc_cfg:
                    proc_cfg.setdefault("adaptive_layer_height", "1")
                proc_cfg.setdefault("curr_bed_type", bed_type)
                eff_proc_path = os.path.join(workdir, "process_override.json")
                pathlib.Path(eff_proc_path).write_text(json.dumps(proc_cfg), encoding="utf-8")
                base_cmd = cmd + [
                    "--slice", "0",
                    "--load-settings", f"{eff_machine_path};{eff_proc_path}",
                    "--load-filaments", str(fil_path),
                ]

                def _run_orca(inp_list, target_dir):
                    os.makedirs(target_dir, exist_ok=True)
                    run_cmd = base_cmd + ["--outputdir", target_dir] + inp_list
                    return _exec_orca_streaming(run_cmd, task_id=task_id, capture_output=True, text=True, cwd=(ORCA_CONFIG_DIR if (os.path.isdir(ORCA_CONFIG_DIR) and os.access(ORCA_CONFIG_DIR, os.R_OK | os.X_OK)) else workdir)), run_cmd

                res, last_cmd = _run_orca(all_inputs, out_dir)
                gcode_paths = []
                if res.returncode == 0:
                    gcode_paths = [
                        pathlib.Path(out_dir) / f
                        for f in sorted([f for f in os.listdir(out_dir) if f.endswith(".gcode")], key=_nat_key)
                    ]
                elif len(all_inputs) > 1:
                    print(f"[SLICE_FALLBACK] rc={res.returncode} — dzielenie na osobne stoły ({len(input_groups)} grup)", flush=True)
                    batches = input_groups if len(input_groups) > 1 else [[x] for x in all_inputs]
                    for b_idx, batch in enumerate(batches, 1):
                        sub_dir = os.path.join(out_dir, f"batch_{b_idx}")
                        sub_res, last_cmd = _run_orca(batch, sub_dir)
                        if sub_res.returncode != 0 and len(batch) > 1:
                            for s_idx, single in enumerate(batch, 1):
                                s_dir = os.path.join(out_dir, f"batch_{b_idx}_{s_idx}")
                                s_res, last_cmd = _run_orca([single], s_dir)
                                if s_res.returncode != 0:
                                    full_out = ((s_res.stderr or "") + "\n" + (s_res.stdout or "")).strip()
                                    print(f"[SLICE_ERROR] rc={s_res.returncode} cmd={last_cmd}\n{full_out[-2000:]}", flush=True)
                                    return JSONResponse({"status": "slice_error", "stderr": full_out[-1500:]}, status_code=500)
                                gcode_paths.extend([
                                    pathlib.Path(s_dir) / f
                                    for f in sorted([f for f in os.listdir(s_dir) if f.endswith(".gcode")], key=_nat_key)
                                ])
                        elif sub_res.returncode != 0:
                            full_out = ((sub_res.stderr or "") + "\n" + (sub_res.stdout or "")).strip()
                            print(f"[SLICE_ERROR] rc={sub_res.returncode} cmd={last_cmd}\n{full_out[-2000:]}", flush=True)
                            return JSONResponse({"status": "slice_error", "stderr": full_out[-1500:]}, status_code=500)
                        else:
                            gcode_paths.extend([
                                pathlib.Path(sub_dir) / f
                                for f in sorted([f for f in os.listdir(sub_dir) if f.endswith(".gcode")], key=_nat_key)
                            ])
                else:
                    if res.returncode == 232 and len(all_inputs) == 1 and str(all_inputs[0]).lower().endswith(".3mf"):
                        clean_3mf = str(all_inputs[0])[:-4] + "_clean.3mf"
                        print("[SLICE_FALLBACK] rc=232 — usuwanie Metadata/ z 3MF i ponawianie cięcia", flush=True)
                        try:
                            with zipfile.ZipFile(all_inputs[0], "r") as zin, zipfile.ZipFile(clean_3mf, "w", zipfile.ZIP_DEFLATED) as zout:
                                for item in zin.infolist():
                                    if item.filename.startswith("Metadata/"):
                                        continue
                                    zout.writestr(item, zin.read(item.filename))
                            res, last_cmd = _run_orca([clean_3mf], out_dir)
                        except Exception as e:
                            print(f"[SLICE_FALLBACK_ERR] {e}", flush=True)
                    if res.returncode == 0:
                        gcode_paths = [
                            pathlib.Path(out_dir) / f
                            for f in sorted([f for f in os.listdir(out_dir) if f.endswith(".gcode")], key=_nat_key)
                        ]
                    else:
                        full_out = ((res.stderr or "") + "\n" + (res.stdout or "")).strip()
                        print(f"[SLICE_ERROR] rc={res.returncode} cmd={last_cmd}\n{full_out[-2000:]}", flush=True)
                        hint = _build_slice_hints(
                            res.returncode,
                            full_out,
                            auto_orient=auto_orient,
                            enable_support=enable_support,
                            has_3mf=any(str(x).lower().endswith(".3mf") for x in all_inputs),
                        )
                        return JSONResponse({"status": "slice_error", "stderr": (full_out[-1500:] + hint).strip()}, status_code=500)

                if not gcode_paths:
                    return JSONResponse({"status": "no_gcode_generated"}, status_code=500)

                job_id = uuid.uuid4().hex[:12]
                ts = time.strftime("%Y%m%d_%H%M%S")
                job_dir = JOBS_DIR / job_id
                job_dir.mkdir(parents=True, exist_ok=True)
                suffix = f"_x{copies}" if copies > 1 else ""
                plates = []
                gcodes = gcode_paths
                for idx, src_gcode in enumerate(gcode_paths, 1):
                    plate_suffix = f"_plate{idx}" if len(gcodes) > 1 else ""
                    upload_name = f"{pathlib.Path(safe_name).stem}{suffix}{plate_suffix}_{ts}_{job_id[:4]}.gcode"
                    gcode = src_gcode.read_text(encoding="utf-8", errors="ignore")
                    gcode = re.sub(r"EXTRUDER=\d+\b", f"EXTRUDER={slot}", gcode)
                    gcode = re.sub(r"(?m)^T\d+(?=\s*(?:;.*)?$)", f"T{slot}", gcode)
                    src_gcode.write_text(gcode, encoding="utf-8")
                    saved_gcode = job_dir / upload_name
                    shutil.move(str(src_gcode), str(saved_gcode))
                    est_time, est_weight = parse_gcode_stats(saved_gcode)
                    plates.append({
                        "index": idx,
                        "file": upload_name,
                        "est_time": est_time,
                        "est_weight": est_weight,
                        "size_mb": round(saved_gcode.stat().st_size / (1024 * 1024), 1),
                        "gcode_url": f"/gcode/{job_id}?plate={idx}",
                    })

                project_id = None
                try:
                    project_id = save_project_recipe(
                        name=pathlib.Path(safe_name).stem,
                        settings={
                            "process": os.path.basename(process),
                            "filament": filament,
                            "slot": slot,
                            "auto_orient": bool(auto_orient),
                            "auto_arrange": bool(auto_arrange),
                            "enable_support": bool(enable_support),
                            "variable_layer_height": bool(variable_layer_height),
                            "wall_loops": wall_loops,
                            "infill_density": infill_density,
                            "infill_pattern": infill_pattern,
                            "layer_height": layer_height,
                            "top_shell_layers": top_shell_layers,
                            "bottom_shell_layers": bottom_shell_layers,
                            "brim_mode": brim_mode,
                            "brim_width": float(brim_width),
                        },
                        items=recipe_items,
                    )
                    if project_id:
                        for _pl in plates:
                            if _pl.get("file"):
                                link_gcode_project(_pl["file"], project_id)
                except Exception as _pe:
                    print(f"[PROJECT_SAVE_WARN] {_pe}", flush=True)

                return {
                    "status": "ok",
                    "job_id": job_id,
                    "project_id": project_id,
                    "file": plates[0]["file"],
                    "slot": slot + 1,
                    "est_time": plates[0]["est_time"],
                    "est_weight": plates[0]["est_weight"],
                    "gcode_url": plates[0]["gcode_url"],
                    "plates": plates,
                }
            finally:
                shutil.rmtree(workdir, ignore_errors=True)

        if not async_mode:
            bg_started = True
            return _run_slice_pipeline()

        task_id = uuid.uuid4().hex[:12]
        _write_slice_status(task_id, {"task_id": task_id, "running": True, "done": False, "status_code": 200, "result": None})

        def _bg_worker():
            try:
                out = _run_slice_pipeline(task_id)
                if isinstance(out, JSONResponse):
                    sc = out.status_code
                    payload = json.loads(out.body.decode("utf-8"))
                else:
                    sc = 200
                    payload = out
                _write_slice_status(task_id, {"task_id": task_id, "running": False, "done": True, "status_code": sc, "result": payload})
            except Exception as exc:
                _write_slice_status(task_id, {"task_id": task_id, "running": False, "done": True, "status_code": 500, "result": {"status": "slice_error", "stderr": str(exc)}})

        bg_started = True
        _slice_threading.Thread(target=_bg_worker, daemon=True).start()
        return {"status": "started", "task_id": task_id}
    finally:
        if not bg_started:
            shutil.rmtree(workdir, ignore_errors=True)

@router.get("/gcode/{job_id}")
def get_gcode(job_id: str, plate: int = 1):
    if not re.fullmatch(r"[0-9a-f]{12}", job_id):
        return JSONResponse({"status": "invalid_job"}, status_code=400)
    job_dir = JOBS_DIR / job_id
    files = sorted(job_dir.glob("*.gcode"), key=lambda x: _nat_key(x.name)) if job_dir.is_dir() else []
    if not files:
        return JSONResponse({"status": "not_found"}, status_code=404)
    idx = max(0, min(plate - 1, len(files) - 1))
    return FileResponse(files[idx], media_type="text/plain; charset=utf-8")
