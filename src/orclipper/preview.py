import os
import pathlib
import shutil
import tempfile
from urllib.parse import urlparse

import requests
from fastapi import APIRouter, File, Form, UploadFile
from fastapi.responses import JSONResponse, Response

from .config import MOONRAKER_URL
from .model_utils import compile_scad_to_stl, convert_3mf_to_stl_bytes

router = APIRouter()

@router.get("/camera-snapshot")
def camera_snapshot():
    from urllib.parse import urlparse
    u = urlparse(MOONRAKER_URL)
    base_host = f"{u.scheme}://{u.hostname}"
    candidates = []
    try:
        r = requests.get(f"{MOONRAKER_URL}/server/webcams/list", timeout=3)
        if r.ok:
            for cam in r.json().get("result", {}).get("webcams", []):
                snap = (cam.get("snapshot_url") or "").strip()
                if not snap:
                    continue
                if snap.startswith("http"):
                    candidates.append(snap)
                elif snap.startswith("/"):
                    candidates.extend([f"{base_host}{snap}", f"{base_host}:10088{snap}", f"{base_host}:8080{snap}"])
    except Exception:
        pass
    candidates.extend([
        f"{base_host}/webcam/?action=snapshot",
        f"{base_host}:10088/webcam/?action=snapshot",
        f"{base_host}:8080/?action=snapshot",
    ])
    for url in dict.fromkeys(candidates):
        try:
            img = requests.get(url, timeout=4)
            ctype = img.headers.get("Content-Type", "")
            if img.ok and ("image/" in ctype or img.content.startswith(b"\xff\xd8")):
                return Response(
                    content=img.content,
                    media_type=ctype or "image/jpeg",
                    headers={"Cache-Control": "no-store"},
                )
        except Exception:
            continue
    return JSONResponse({"status": "camera_unavailable"}, status_code=502)

@router.post("/3mf-preview")
async def threemf_preview(file: UploadFile = File(...)):
    try:
        stl_bytes = convert_3mf_to_stl_bytes(await file.read())
        if len(stl_bytes) <= 84:
            return JSONResponse({"status": "empty_3mf"}, status_code=400)
        return Response(content=stl_bytes, media_type="application/octet-stream")
    except Exception as e:
        return JSONResponse({"status": "3mf_error", "detail": str(e)}, status_code=400)

@router.post("/scad-preview")
async def scad_preview(scad_code: str = Form(...)):
    workdir = tempfile.mkdtemp()
    try:
        scad_path = os.path.join(workdir, "model.scad")
        stl_path = os.path.join(workdir, "model.stl")
        pathlib.Path(scad_path).write_text(scad_code, encoding="utf-8")
        res = compile_scad_to_stl(scad_path, stl_path, preview=True)
        if res.returncode != 0 or not os.path.isfile(stl_path):
            return JSONResponse({"status": "scad_error", "stderr": (res.stderr or res.stdout)[-1500:]}, status_code=400)
        return Response(content=pathlib.Path(stl_path).read_bytes(), media_type="application/octet-stream")
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


@router.get("/camera-stream")
def camera_stream():
    from urllib.parse import urlparse
    from fastapi.responses import Response, StreamingResponse

    if not MOONRAKER_URL:
        return Response(status_code=503)

    u = urlparse(MOONRAKER_URL)
    base_host = f"{u.scheme}://{u.hostname}"
    candidates = []
    try:
        r = requests.get(f"{MOONRAKER_URL}/server/webcams/list", timeout=3)
        if r.ok:
            for cam in r.json().get("result", {}).get("webcams", []):
                raw_urls = [
                    (cam.get("stream_url") or "").strip(),
                    (cam.get("snapshot_url") or "").strip().replace("action=snapshot", "action=stream"),
                ]
                for surl in raw_urls:
                    if not surl:
                        continue
                    if surl.startswith("http"):
                        candidates.append(surl)
                    elif surl.startswith("/"):
                        candidates.extend([
                            f"{base_host}{surl}",
                            f"{base_host}:10088{surl}",
                            f"{base_host}:8080{surl}",
                        ])
    except Exception:
        pass

    candidates.extend([
        f"{base_host}/webcam/?action=stream",
        f"{base_host}:10088/webcam/?action=stream",
        f"{base_host}:8080/?action=stream",
    ])

    for url in dict.fromkeys(candidates):
        try:
            upstream = requests.get(url, stream=True, timeout=(3, 15))
            ctype = upstream.headers.get("Content-Type", "")
            if upstream.ok and ("multipart" in ctype.lower() or "mjpeg" in ctype.lower() or "image/" in ctype.lower()):
                def _iter_mjpeg(resp):
                    try:
                        for chunk in resp.iter_content(chunk_size=16384):
                            if chunk:
                                yield chunk
                    except Exception:
                        pass
                    finally:
                        try:
                            resp.close()
                        except Exception:
                            pass

                return StreamingResponse(
                    _iter_mjpeg(upstream),
                    media_type=ctype or "multipart/x-mixed-replace; boundary=frame",
                    headers={
                        "Cache-Control": "no-store, no-cache, must-revalidate",
                        "X-Accel-Buffering": "no",
                    },
                )
            upstream.close()
        except Exception:
            continue

    return Response(status_code=502)
