import shutil
import unicodedata
import datetime
import fcntl
import hashlib
import json
import os
import re
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Form
from fastapi.responses import FileResponse, JSONResponse

from . import config as _cfg

router = APIRouter()


def resolve_data_dir() -> Path:
    p = _cfg.DATA_DIR
    try:
        p.mkdir(parents=True, exist_ok=True)
        probe = p / ".write_probe"
        probe.touch(exist_ok=True)
        probe.unlink(missing_ok=True)
        return p
    except Exception:
        fb = _cfg.JOBS_DIR / "data"
        fb.mkdir(parents=True, exist_ok=True)
        return fb


def _read_json(path: Path, default: Any) -> Any:
    if not path.is_file():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def _write_json_atomic(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _with_lock(lock_file: Path, fn):
    lock_file.parent.mkdir(parents=True, exist_ok=True)
    with open(lock_file, "a+", encoding="utf-8") as lf:
        fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
        try:
            return fn()
        finally:
            fcntl.flock(lf.fileno(), fcntl.LOCK_UN)


# --- Bloby i receptury projektów ---

def store_blob(raw_bytes: bytes) -> str:
    sha = hashlib.sha256(raw_bytes).hexdigest()
    blobs_dir = resolve_data_dir() / "blobs"
    blobs_dir.mkdir(parents=True, exist_ok=True)
    target = blobs_dir / sha
    if not target.is_file():
        tmp = blobs_dir / f"{sha}.{uuid.uuid4().hex[:6]}.tmp"
        tmp.write_bytes(raw_bytes)
        os.replace(tmp, target)
    return sha


def _extract_valid_job_ids(doc: Any) -> set[str]:
    if not isinstance(doc, dict):
        return set()
    out: set[str] = set()
    raw_list = doc.get("job_ids")
    if isinstance(raw_list, list):
        for jid in raw_list:
            if isinstance(jid, str) and re.fullmatch(r"[0-9a-f]{12}", jid):
                out.add(jid)
    single = doc.get("job_id")
    if isinstance(single, str) and re.fullmatch(r"[0-9a-f]{12}", single):
        out.add(single)
    return out


def _cleanup_jobs_and_links(
    data_dir: Path,
    deleted_pids: set[str],
    candidate_job_ids: set[str],
) -> None:
    proj_dir = data_dir / "projects"
    active_pids: set[str] = set()
    job_owners: dict[str, list[str]] = {}

    if proj_dir.is_dir():
        surviving = sorted(proj_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        for pf in surviving:
            doc = _read_json(pf, {})
            pid = str(doc.get("id") or pf.stem) if isinstance(doc, dict) else pf.stem
            active_pids.add(pid)
            for jid in _extract_valid_job_ids(doc):
                job_owners.setdefault(jid, []).append(pid)

    jobs_dir = _cfg.JOBS_DIR
    cache_path = jobs_dir / "slice_cache.json"
    cache_data = _read_json(cache_path, {}) if cache_path.is_file() else {}
    if not isinstance(cache_data, dict):
        cache_data = {}

    candidates = set(candidate_job_ids)
    for entry in cache_data.values():
        if not isinstance(entry, dict):
            continue
        jid = str(entry.get("job_id") or "")
        epid = str(entry.get("project_id") or "")
        if not re.fullmatch(r"[0-9a-f]{12}", jid):
            continue
        if epid in deleted_pids:
            candidates.add(jid)
        elif epid in active_pids:
            owners = job_owners.setdefault(jid, [])
            if epid not in owners:
                owners.append(epid)

    removed_jobs: set[str] = set()
    for jid in candidates:
        if not job_owners.get(jid):
            shutil.rmtree(jobs_dir / jid, ignore_errors=True)
            removed_jobs.add(jid)

    if cache_path.is_file() and (removed_jobs or deleted_pids):
        new_cache: dict[str, Any] = {}
        changed = False
        for ck, entry in cache_data.items():
            if not isinstance(entry, dict):
                changed = True
                continue
            jid = str(entry.get("job_id") or "")
            if jid in removed_jobs or (re.fullmatch(r"[0-9a-f]{12}", jid) and not (jobs_dir / jid).is_dir()):
                changed = True
                continue
            epid = str(entry.get("project_id") or "")
            if epid in deleted_pids:
                owners = job_owners.get(jid) or []
                if owners:
                    updated = dict(entry)
                    updated["project_id"] = owners[0]
                    new_cache[ck] = updated
                else:
                    updated = dict(entry)
                    updated["project_id"] = None
                    new_cache[ck] = updated
                changed = True
            else:
                new_cache[ck] = entry
        if changed:
            _write_json_atomic(cache_path, new_cache)

    if deleted_pids:
        links_path = data_dir / "gcode_links.json"
        if links_path.is_file():
            def _prune_links():
                links = _read_json(links_path, {})
                if not isinstance(links, dict):
                    return
                kept_links = {k: v for k, v in links.items() if v not in deleted_pids}
                if len(kept_links) != len(links):
                    _write_json_atomic(links_path, kept_links)

            _with_lock(data_dir / "gcode_links.lock", _prune_links)


def _gc_projects_and_blobs(
    data_dir: Path,
    deleted_pids: set[str] | None = None,
    candidate_job_ids: set[str] | None = None,
) -> None:
    proj_dir = data_dir / "projects"
    removed_pids: set[str] = set(deleted_pids or set())
    cand_jobs: set[str] = set(candidate_job_ids or set())

    if proj_dir.is_dir():
        files = sorted(proj_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
        max_p = getattr(_cfg, "PROJECTS_MAX", 100)
        queue_items = _read_json(data_dir / "print_queue.json", [])
        pinned = {it.get("project_id") for it in queue_items if isinstance(it, dict) and it.get("project_id")}

        kept = []
        for f in files:
            pid = f.stem
            if len(kept) < max_p or pid in pinned:
                kept.append(f)
            else:
                doc = _read_json(f, {})
                removed_pids.add(pid)
                cand_jobs.update(_extract_valid_job_ids(doc))
                f.unlink(missing_ok=True)

        used_blobs: set[str] = set()
        for f in kept:
            doc = _read_json(f, {})
            for it in doc.get("items") or []:
                if isinstance(it, dict) and it.get("blob_sha"):
                    used_blobs.add(it["blob_sha"])

        blobs_dir = data_dir / "blobs"
        if blobs_dir.is_dir():
            for bf in blobs_dir.iterdir():
                if bf.is_file() and re.fullmatch(r"[0-9a-f]{64}", bf.name) and bf.name not in used_blobs:
                    bf.unlink(missing_ok=True)

    if removed_pids or cand_jobs:
        _cleanup_jobs_and_links(data_dir, removed_pids, cand_jobs)


def save_project_recipe(
    name: str,
    settings: dict[str, Any],
    items: list[dict[str, Any]],
    job_id: str | None = None,
    slice_result: dict[str, Any] | None = None,
    slice_cache_key: str | None = None,
) -> str:
    data_dir = resolve_data_dir()
    proj_dir = data_dir / "projects"
    proj_dir.mkdir(parents=True, exist_ok=True)
    pid = uuid.uuid4().hex[:12]
    job_ids = [job_id] if (isinstance(job_id, str) and re.fullmatch(r"[0-9a-f]{12}", job_id)) else []
    doc: dict[str, Any] = {
        "id": pid,
        "name": name,
        "created_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
        "settings": settings,
        "items": items,
        "job_ids": job_ids,
    }
    if isinstance(slice_result, dict) and slice_result.get("plates"):
        stored_res = dict(slice_result)
        stored_res["project_id"] = pid
        stored_res.pop("cached", None)
        doc["slice_result"] = stored_res
    if isinstance(slice_cache_key, str) and slice_cache_key.strip():
        doc["slice_cache_key"] = slice_cache_key.strip()

    def _op():
        _write_json_atomic(proj_dir / f"{pid}.json", doc)
        _gc_projects_and_blobs(data_dir)

    _with_lock(data_dir / "projects.lock", _op)
    return pid


def _ascii_filename(name: str) -> str:
    norm = unicodedata.normalize("NFKD", name)
    return norm.encode("ascii", "ignore").decode("ascii")


def link_gcode_project(gcode_name: str, project_id: str) -> None:
    clean = os.path.basename((gcode_name or "").strip())
    pid = (project_id or "").strip()
    if not clean or not re.fullmatch(r"[0-9a-f]{12}", pid):
        return
    ascii_clean = _ascii_filename(clean)
    data_dir = resolve_data_dir()
    links_path = data_dir / "gcode_links.json"

    def _op():
        links = _read_json(links_path, {})
        if not isinstance(links, dict):
            links = {}
        links[clean] = pid
        if ascii_clean and ascii_clean != clean:
            links[ascii_clean] = pid
        if len(links) > 500:
            for k in list(links.keys())[:-500]:
                links.pop(k, None)
        _write_json_atomic(links_path, links)

    _with_lock(data_dir / "gcode_links.lock", _op)


def get_gcode_project_map() -> dict[str, str]:
    data_dir = resolve_data_dir()
    links = _read_json(data_dir / "gcode_links.json", {})
    if not isinstance(links, dict):
        return {}
    proj_dir = data_dir / "projects"
    return {k: v for k, v in links.items() if isinstance(v, str) and (proj_dir / f"{v}.json").is_file()}


def _path_size_bytes(path: Path) -> int:
    try:
        if path.is_file():
            return path.stat().st_size
        if path.is_dir():
            total = 0
            for root, _, fnames in os.walk(path):
                for fn in fnames:
                    try:
                        total += os.path.getsize(os.path.join(root, fn))
                    except OSError:
                        pass
            return total
    except OSError:
        pass
    return 0


@router.get("/api/projects")
def api_list_projects():
    data_dir = resolve_data_dir()
    proj_dir = data_dir / "projects"
    if not proj_dir.is_dir():
        return {"items": [], "total_bytes": 0}

    blobs_dir = data_dir / "blobs"
    jobs_dir = _cfg.JOBS_DIR
    cache_path = jobs_dir / "slice_cache.json"
    cache_jobs_by_pid: dict[str, set[str]] = {}
    if cache_path.is_file():
        cdata = _read_json(cache_path, {})
        if isinstance(cdata, dict):
            for entry in cdata.values():
                if not isinstance(entry, dict):
                    continue
                epid = str(entry.get("project_id") or "")
                jid = str(entry.get("job_id") or "")
                if re.fullmatch(r"[0-9a-f]{12}", epid) and re.fullmatch(r"[0-9a-f]{12}", jid):
                    cache_jobs_by_pid.setdefault(epid, set()).add(jid)

    blob_size_cache: dict[str, int] = {}
    job_size_cache: dict[str, int] = {}
    seen_blobs: set[str] = set()
    seen_jobs: set[str] = set()
    total_bytes = 0

    files = sorted(proj_dir.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    out = []
    for f in files[:100]:
        doc = _read_json(f, {})
        if not isinstance(doc, dict) or not doc.get("id"):
            continue
        pid = str(doc.get("id"))
        items = doc.get("items") or []
        types = sorted({str(it.get("type") or "") for it in items if isinstance(it, dict) and it.get("type")})

        proj_json_bytes = _path_size_bytes(f)
        item_bytes = proj_json_bytes
        total_bytes += proj_json_bytes

        proj_blobs: set[str] = set()
        for it in items:
            if isinstance(it, dict) and it.get("blob_sha"):
                sha = str(it["blob_sha"])
                if re.fullmatch(r"[0-9a-f]{64}", sha):
                    proj_blobs.add(sha)

        for sha in proj_blobs:
            if sha not in blob_size_cache:
                blob_size_cache[sha] = _path_size_bytes(blobs_dir / sha)
            item_bytes += blob_size_cache[sha]
            if sha not in seen_blobs:
                seen_blobs.add(sha)
                total_bytes += blob_size_cache[sha]

        proj_jobs = _extract_valid_job_ids(doc) | cache_jobs_by_pid.get(pid, set())
        for jid in proj_jobs:
            if jid not in job_size_cache:
                job_size_cache[jid] = _path_size_bytes(jobs_dir / jid)
            item_bytes += job_size_cache[jid]
            if jid not in seen_jobs:
                seen_jobs.add(jid)
                total_bytes += job_size_cache[jid]

        out.append({
            "id": pid,
            "name": doc.get("name") or pid,
            "created_at": doc.get("created_at") or "",
            "items_count": len(items),
            "types": types,
            "slot": (doc.get("settings") or {}).get("slot"),
            "size_bytes": item_bytes,
        })
    return {"items": out, "total_bytes": total_bytes}


@router.delete("/api/projects/{project_id}")
def api_delete_project(project_id: str):
    if not re.fullmatch(r"[0-9a-f]{12}", project_id):
        return JSONResponse({"status": "invalid_project_id"}, status_code=400)
    data_dir = resolve_data_dir()
    p = data_dir / "projects" / f"{project_id}.json"
    if not p.is_file():
        return JSONResponse({"status": "not_found"}, status_code=404)

    def _op():
        doc = _read_json(p, {})
        cand_jobs = _extract_valid_job_ids(doc)
        p.unlink(missing_ok=True)
        _gc_projects_and_blobs(data_dir, deleted_pids={project_id}, candidate_job_ids=cand_jobs)

    _with_lock(data_dir / "projects.lock", _op)
    return {"status": "ok"}


def _resolve_project_cached_slice(doc: dict[str, Any], project_id: str) -> dict[str, Any] | None:
    jobs_dir = _cfg.JOBS_DIR

    def _validate(entry: Any) -> dict[str, Any] | None:
        if not isinstance(entry, dict):
            return None
        jid = str(entry.get("job_id") or "")
        plates = entry.get("plates") or []
        if not re.fullmatch(r"[0-9a-f]{12}", jid) or not isinstance(plates, list) or not plates:
            return None
        job_dir = jobs_dir / jid
        if not job_dir.is_dir():
            return None
        for pl in plates:
            if not isinstance(pl, dict):
                return None
            fname = os.path.basename(str(pl.get("file") or ""))
            fpath = job_dir / fname
            if not fname or not fpath.is_file() or fpath.stat().st_size <= 0:
                return None
        try:
            os.utime(job_dir, None)
        except OSError:
            pass
        out = dict(entry)
        out["status"] = "ok"
        out["project_id"] = project_id
        out["cached"] = True
        return out

    # 1. Direct slice_result stored on project recipe
    res = _validate(doc.get("slice_result"))
    if res is not None:
        return res

    # 2. Fallback: look up matching entry in slice_cache.json
    valid_jids = _extract_valid_job_ids(doc)
    cache_path = jobs_dir / "slice_cache.json"
    if cache_path.is_file():
        cdata = _read_json(cache_path, {})
        if isinstance(cdata, dict):
            for entry in reversed(list(cdata.values())):
                if not isinstance(entry, dict):
                    continue
                if entry.get("project_id") == project_id or str(entry.get("job_id") or "") in valid_jids:
                    res = _validate(entry)
                    if res is not None:
                        return res

    # 3. Fallback: rebuild plate metadata directly from surviving JOBS_DIR/{job_id}/*.gcode
    if valid_jids:
        try:
            from .jobs import _nat_key, parse_gcode_stats
            from .slicing import _parse_gcode_temps
            from .threemf_builder import parse_gcode_plate_plan

            raw_jids = doc.get("job_ids") if isinstance(doc.get("job_ids"), list) else []
            ordered_jids = [j for j in reversed(raw_jids) if j in valid_jids]
            for j in valid_jids:
                if j not in ordered_jids:
                    ordered_jids.append(j)
            try:
                default_slot = max(0, min(3, int((doc.get("settings") or {}).get("slot") or 0)))
            except (ValueError, TypeError):
                default_slot = 0

            for jid in ordered_jids:
                job_dir = jobs_dir / jid
                if not job_dir.is_dir():
                    continue
                gfiles = [
                    gf for gf in sorted(job_dir.glob("*.gcode"), key=lambda x: _nat_key(x.name))
                    if gf.is_file() and gf.stat().st_size > 0
                ]
                if not gfiles:
                    continue
                plates = []
                for idx, gf in enumerate(gfiles, 1):
                    gcode = gf.read_text(encoding="utf-8", errors="ignore")
                    est_time, est_weight = parse_gcode_stats(gf)
                    plate_plan = parse_gcode_plate_plan(gcode, default_slot=default_slot)
                    plate_plan.setdefault("clearance_warnings", [])
                    temps = _parse_gcode_temps(gcode, slot=plate_plan.get("first_tool", default_slot))
                    plates.append({
                        "index": idx,
                        "file": gf.name,
                        "est_time": est_time,
                        "est_weight": est_weight,
                        "temps": temps,
                        "size_mb": round(gf.stat().st_size / (1024 * 1024), 1),
                        "gcode_url": f"/gcode/{jid}?plate={idx}",
                        "plate_plan": plate_plan,
                        "multi_slot": bool(plate_plan.get("multi_slot")),
                        "used_slots": plate_plan.get("used_slots") or [default_slot],
                        "tool_changes": int(plate_plan.get("tool_changes") or 0),
                        "print_sequence": plate_plan.get("print_sequence") or "by_layer",
                    })
                if plates:
                    return {
                        "status": "ok",
                        "job_id": jid,
                        "project_id": project_id,
                        "file": plates[0]["file"],
                        "slot": default_slot + 1,
                        "est_time": plates[0]["est_time"],
                        "est_weight": plates[0]["est_weight"],
                        "gcode_url": plates[0]["gcode_url"],
                        "plates": plates,
                        "cached": True,
                    }
        except Exception:
            pass
    return None


@router.get("/api/projects/{project_id}")
def api_get_project(project_id: str):
    if not re.fullmatch(r"[0-9a-f]{12}", project_id):
        return JSONResponse({"status": "invalid_project_id"}, status_code=400)
    p = resolve_data_dir() / "projects" / f"{project_id}.json"
    if not p.is_file():
        return JSONResponse({"status": "not_found"}, status_code=404)
    doc = _read_json(p, {})
    if isinstance(doc, dict):
        cached_slice = _resolve_project_cached_slice(doc, project_id)
        if cached_slice is not None:
            doc = dict(doc)
            doc["cached_slice"] = cached_slice
    return doc


@router.get("/api/projects/blob/{sha256}")
def api_get_blob(sha256: str):
    if not re.fullmatch(r"[0-9a-f]{64}", sha256):
        return JSONResponse({"status": "invalid_blob"}, status_code=400)
    p = resolve_data_dir() / "blobs" / sha256
    if not p.is_file():
        return JSONResponse({"status": "not_found"}, status_code=404)
    return FileResponse(p, media_type="application/octet-stream")


# --- Kolejka wydruków (/data/print_queue.json) ---

def _queue_path() -> Path:
    return resolve_data_dir() / "print_queue.json"


@router.get("/api/queue")
def api_queue_list():
    data_dir = resolve_data_dir()
    items = _read_json(data_dir / "print_queue.json", [])
    if not isinstance(items, list):
        items = []

    gcode_sizes: dict[str, int] = {}
    moonraker_url = getattr(_cfg, "MOONRAKER_URL", "")
    if items and moonraker_url:
        try:
            import requests as _req

            r = _req.get(f"{moonraker_url}/server/files/list?root=gcodes", timeout=3)
            if r.ok:
                for entry in r.json().get("result", []) or []:
                    if isinstance(entry, dict) and entry.get("path"):
                        gcode_sizes[os.path.basename(str(entry["path"]))] = int(entry.get("size") or 0)
        except Exception:
            pass

    proj_dir = data_dir / "projects"
    seen_files: set[str] = set()
    total_bytes = 0
    for it in items:
        if isinstance(it, dict):
            pid = it.get("project_id")
            it["editable"] = bool(pid and (proj_dir / f"{pid}.json").is_file())
            fname = os.path.basename(str(it.get("filename") or ""))
            sz = gcode_sizes.get(fname)
            it["size_bytes"] = sz
            if sz is not None and fname not in seen_files:
                seen_files.add(fname)
                total_bytes += sz
    return {"items": items, "total_bytes": total_bytes}


@router.post("/api/queue")
def api_queue_add(
    filename: str = Form(...),
    slot: int | None = Form(None),
    est_time: str = Form(""),
    est_weight: str = Form(""),
    cost_text: str = Form(""),
    project_id: str = Form(""),
    replace_item_id: str = Form(""),
):
    clean = os.path.basename((filename or "").strip())
    if not clean:
        return JSONResponse({"status": "invalid_filename"}, status_code=400)
    pid = project_id.strip() if re.fullmatch(r"[0-9a-f]{12}", (project_id or "").strip()) else None
    if pid:
        link_gcode_project(clean, pid)

    data_dir = resolve_data_dir()
    qpath = data_dir / "print_queue.json"
    entry = {
        "id": uuid.uuid4().hex[:10],
        "filename": clean,
        "slot": int(slot) if slot is not None and 0 <= int(slot) < 4 else None,
        "est_time": (est_time or "").strip(),
        "est_weight": (est_weight or "").strip(),
        "cost_text": (cost_text or "").strip(),
        "project_id": pid,
        "added_at": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"),
    }

    def _op():
        items = _read_json(qpath, [])
        if not isinstance(items, list):
            items = []
        rep_id = (replace_item_id or "").strip()
        replaced = False
        if rep_id:
            for idx, it in enumerate(items):
                if isinstance(it, dict) and it.get("id") == rep_id:
                    entry["id"] = rep_id
                    items[idx] = entry
                    replaced = True
                    break
        if not replaced:
            items.append(entry)
        _write_json_atomic(qpath, items)
        return items

    items = _with_lock(data_dir / "print_queue.lock", _op)
    return {"status": "ok", "item": entry, "items": items}


@router.patch("/api/queue/{item_id}")
def api_queue_update(item_id: str, slot: int | None = Form(None)):
    data_dir = resolve_data_dir()
    qpath = data_dir / "print_queue.json"

    def _op():
        items = _read_json(qpath, [])
        if not isinstance(items, list):
            return None
        for it in items:
            if isinstance(it, dict) and it.get("id") == item_id:
                it["slot"] = int(slot) if slot is not None and 0 <= int(slot) < 4 else None
                _write_json_atomic(qpath, items)
                return items
        return None

    items = _with_lock(data_dir / "print_queue.lock", _op)
    if items is None:
        return JSONResponse({"status": "not_found"}, status_code=404)
    return {"status": "ok", "items": items}


@router.delete("/api/queue/{item_id}")
def api_queue_delete(item_id: str):
    data_dir = resolve_data_dir()
    qpath = data_dir / "print_queue.json"

    def _op():
        items = _read_json(qpath, [])
        if not isinstance(items, list):
            return []
        new_items = [it for it in items if not (isinstance(it, dict) and it.get("id") == item_id)]
        _write_json_atomic(qpath, new_items)
        return new_items

    items = _with_lock(data_dir / "print_queue.lock", _op)
    return {"status": "ok", "items": items}


@router.post("/api/queue/reorder")
def api_queue_reorder(item_id: str = Form(...), direction: str = Form(...)):
    data_dir = resolve_data_dir()
    qpath = data_dir / "print_queue.json"

    def _op():
        items = _read_json(qpath, [])
        if not isinstance(items, list):
            return []
        idx = next((i for i, it in enumerate(items) if isinstance(it, dict) and it.get("id") == item_id), -1)
        if idx >= 0:
            if direction == "up" and idx > 0:
                items[idx - 1], items[idx] = items[idx], items[idx - 1]
            elif direction == "down" and idx < len(items) - 1:
                items[idx + 1], items[idx] = items[idx], items[idx + 1]
            _write_json_atomic(qpath, items)
        return items

    items = _with_lock(data_dir / "print_queue.lock", _op)
    return {"status": "ok", "items": items}


@router.post("/api/queue/start-next")
def api_queue_start_next(item_id: str = Form("")):
    from .printer import api_printer_gcodes_print

    data_dir = resolve_data_dir()
    qpath = data_dir / "print_queue.json"
    items = _read_json(qpath, [])
    if not isinstance(items, list) or not items:
        return JSONResponse({"status": "queue_empty", "detail": "Kolejka wydruków jest pusta."}, status_code=404)

    target = None
    if item_id.strip():
        target = next((it for it in items if isinstance(it, dict) and it.get("id") == item_id.strip()), None)
    if target is None:
        target = items[0]

    res = api_printer_gcodes_print(filename=target["filename"], slot=target.get("slot"))
    if isinstance(res, JSONResponse):
        return res

    # Usuń uruchomioną pozycję z kolejki
    tid = target.get("id")

    def _remove():
        cur = _read_json(qpath, [])
        if not isinstance(cur, list):
            return []
        nxt = [it for it in cur if not (isinstance(it, dict) and it.get("id") == tid)]
        _write_json_atomic(qpath, nxt)
        return nxt

    _with_lock(data_dir / "print_queue.lock", _remove)
    return res
