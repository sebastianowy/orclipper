import os
import json
import pathlib
import re
import shutil
import threading
import time

from .config import JOBS_DIR, JOBS_MAX_AGE_SEC, JOBS_MAX_COUNT, JOBS_MAX_MB

JOBS_DIR.mkdir(parents=True, exist_ok=True)

def _dir_size_bytes(path) -> int:
    total = 0
    try:
        for root, _, files in os.walk(path):
            for fn in files:
                try:
                    total += os.path.getsize(os.path.join(root, fn))
                except OSError:
                    pass
    except OSError:
        pass
    return total


def _prune_slice_cache() -> None:
    cache_path = JOBS_DIR / "slice_cache.json"
    if not cache_path.is_file():
        return
    try:
        data = json.loads(cache_path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return
        kept = {}
        for k, entry in data.items():
            if not isinstance(entry, dict):
                continue
            jid = str(entry.get("job_id") or "")
            if re.fullmatch(r"[0-9a-f]{12}", jid) and (JOBS_DIR / jid).is_dir():
                kept[k] = entry
        if len(kept) != len(data):
            tmp = cache_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(kept, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, cache_path)
    except Exception:
        pass


def cleanup_old_jobs(
    max_age_sec: int | None = None,
    max_mb: int | None = None,
    max_count: int | None = None,
):
    age_limit = JOBS_MAX_AGE_SEC if max_age_sec is None else max_age_sec
    size_limit = (JOBS_MAX_MB if max_mb is None else max_mb) * 1024 * 1024
    count_limit = JOBS_MAX_COUNT if max_count is None else max_count
    now = time.time()
    JOBS_DIR.mkdir(parents=True, exist_ok=True)

    pinned_jobs: set[str] = set()
    try:
        from .projects_queue import resolve_data_dir, _extract_valid_job_ids

        proj_dir = resolve_data_dir() / "projects"
        if proj_dir.is_dir():
            for pf in proj_dir.glob("*.json"):
                try:
                    doc = json.loads(pf.read_text(encoding="utf-8"))
                    pinned_jobs.update(_extract_valid_job_ids(doc))
                except Exception:
                    pass
    except Exception:
        pass

    job_dirs = []
    pinned_dirs = []
    removed_any = False

    for p in JOBS_DIR.iterdir():
        name = p.name
        if p.is_file() and name.startswith("slice_task_") and name.endswith(".json"):
            try:
                if now - p.stat().st_mtime > 3600:
                    p.unlink(missing_ok=True)
            except OSError:
                pass
            continue

        if not (p.is_dir() and re.fullmatch(r"[0-9a-f]{12}", name)):
            continue

        try:
            mtime = p.stat().st_mtime
        except OSError:
            continue

        is_pinned = name in pinned_jobs
        if not is_pinned and age_limit > 0 and (now - mtime > age_limit):
            shutil.rmtree(p, ignore_errors=True)
            removed_any = True
            continue

        entry = (mtime, _dir_size_bytes(p), p)
        if is_pinned:
            pinned_dirs.append(entry)
        else:
            job_dirs.append(entry)

    job_dirs.sort(key=lambda item: item[0])
    pinned_dirs.sort(key=lambda item: item[0])
    total_bytes = sum(item[1] for item in job_dirs) + sum(item[1] for item in pinned_dirs)

    while job_dirs and (
        (count_limit > 0 and len(job_dirs) > count_limit)
        or (size_limit > 0 and total_bytes > size_limit)
    ):
        _, sz, p = job_dirs.pop(0)
        shutil.rmtree(p, ignore_errors=True)
        total_bytes -= sz
        removed_any = True

    while pinned_dirs and size_limit > 0 and total_bytes > size_limit and len(pinned_dirs) > 1:
        _, sz, p = pinned_dirs.pop(0)
        shutil.rmtree(p, ignore_errors=True)
        total_bytes -= sz
        removed_any = True

    if removed_any:
        _prune_slice_cache()

def _nat_key(name: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', name)]

def _cleanup_loop():
    while True:
        cleanup_old_jobs()
        time.sleep(3600)


threading.Thread(target=_cleanup_loop, daemon=True).start()


def parse_gcode_stats(gcode_path: pathlib.Path):
    est_time = ""
    est_weight = ""
    try:
        size = gcode_path.stat().st_size
        with open(gcode_path, "rb") as f:
            head = f.read(65536).decode("utf-8", errors="ignore")
            tail = ""
            if size > 65536:
                f.seek(max(0, size - 65536))
                tail = f.read().decode("utf-8", errors="ignore")
        text = head + "\n" + tail
        m_time = re.search(r";\s*estimated printing time \(normal mode\)\s*=\s*(.+)", text)
        if m_time:
            est_time = m_time.group(1).strip()
        m_weight = re.search(r";\s*total filament used \[g\]\s*=\s*([0-9.]+)", text)
        if m_weight:
            est_weight = f"{float(m_weight.group(1)):.1f} g"
    except Exception:
        pass
    return est_time, est_weight
