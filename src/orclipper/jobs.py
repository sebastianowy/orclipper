import pathlib
import re
import shutil
import threading
import time

from .config import JOBS_DIR

JOBS_DIR.mkdir(parents=True, exist_ok=True)

def cleanup_old_jobs(max_age_sec: int = 86400):
    now = time.time()
    for p in JOBS_DIR.iterdir():
        try:
            if p.is_dir() and (now - p.stat().st_mtime) > max_age_sec:
                shutil.rmtree(p, ignore_errors=True)
        except Exception:
            pass

def _nat_key(name: str):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', name)]

def _cleanup_loop():
    while True:
        cleanup_old_jobs(86400)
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
