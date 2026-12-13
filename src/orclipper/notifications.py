import base64
import fcntl
import hashlib
import re
import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

import requests
from fastapi import APIRouter, Body, Request
from fastapi.responses import JSONResponse, Response

from . import config as _cfg
from .projects_queue import resolve_data_dir

try:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from pywebpush import WebPushException, webpush
    _PUSH_DEPS_OK = True
except Exception:
    WebPushException = Exception  # type: ignore
    webpush = None  # type: ignore
    _PUSH_DEPS_OK = False

router = APIRouter()

_SW_JS = """self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (err) {
    payload = { body: event.data ? event.data.text() : '' };
  }
  const title = payload.title || 'Orclipper';
  const tag = payload.tag || 'orclipper-event';
  const options = {
    body: payload.body || '',
    icon: payload.icon || '/static/img/icon-192.png',
    badge: payload.badge || '/static/img/icon-192.png',
    tag,
    renotify: Boolean(payload.renotify),
    silent: Boolean(payload.silent),
    data: { url: payload.url || '/' },
  };
  const show = async () => {
    if (payload.replace !== false && self.registration.getNotifications) {
      try {
        const active = await self.registration.getNotifications();
        for (const n of active) {
          if (n.tag === tag) {
            try { n.close(); } catch (_) {}
          }
        }
      } catch (_) {}
    }
    await self.registration.showNotification(title, options);
  };
  event.waitUntil(show());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification && event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return null;
    })
  );
});
"""

_MANIFEST = {
    "name": "Orclipper",
    "short_name": "Orclipper",
    "description": "OrcaSlicer & Klipper remote print workflow",
    "start_url": "/",
    "scope": "/",
    "display": "standalone",
    "background_color": "#141417",
    "theme_color": "#141417",
    "icons": [
        {"src": "/static/img/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable"},
        {"src": "/static/img/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
    ],
}

_MESSAGES: dict[str, dict[str, tuple[str, str]]] = {
    "pl": {
        "test": ("Orclipper — test powiadomień", "Powiadomienia Web Push działają poprawnie!"),
        "complete": ("Wydruk zakończony", "{file}{dur}"),
        "progress": ("Drukowanie — {pct}%", "{file}\n{bar} {pct}%{eta}"),
        "paused": ("Wydruk wstrzymany", "{file}{detail}"),
        "error": ("Błąd drukarki", "{file}{detail}"),
        "disk_orclipper": ("Krytycznie mało miejsca (Orclipper)", "Wolne tylko {free} ({pct}%). Usuń stare projekty."),
        "disk_printer": ("Krytycznie mało miejsca (drukarka)", "Wolne tylko {free} ({pct}%). Usuń stare pliki G-code."),
        "slice_done": ("Cięcie zakończone", "{file}{dur}"),
        "slice_error": ("Błąd cięcia", "{file}{detail}"),
        "print_start_error": ("Błąd uruchamiania wydruku", "{file}{detail}"),
    },
    "en": {
        "test": ("Orclipper — test notification", "Web Push notifications are working!"),
        "complete": ("Print finished", "{file}{dur}"),
        "progress": ("Printing — {pct}%", "{file}\n{bar} {pct}%{eta}"),
        "paused": ("Print paused", "{file}{detail}"),
        "error": ("Printer error", "{file}{detail}"),
        "disk_orclipper": ("Critically low disk space (Orclipper)", "Only {free} free ({pct}%). Delete old projects."),
        "disk_printer": ("Critically low storage (printer)", "Only {free} free ({pct}%). Delete old G-code files."),
        "slice_done": ("Slicing finished", "{file}{dur}"),
        "slice_error": ("Slicing failed", "{file}{detail}"),
        "print_start_error": ("Failed to start print", "{file}{detail}"),
    },
}


_DEFAULT_PUSH_PREFS: dict[str, bool] = {
    "print_status": True,
    "print_progress": True,
    "print_errors": True,
    "slicing": True,
    "disk": True,
}

_EVENT_TO_PREF: dict[str, str] = {
    "complete": "print_status",
    "paused": "print_status",
    "progress": "print_progress",
    "error": "print_errors",
    "print_start_error": "print_errors",
    "slice_done": "slicing",
    "slice_error": "slicing",
    "disk_orclipper": "disk",
    "disk_printer": "disk",
}


def _normalize_prefs(raw: Any, base: dict[str, Any] | None = None) -> dict[str, bool]:
    out = dict(_DEFAULT_PUSH_PREFS)
    if isinstance(base, dict):
        for k in _DEFAULT_PUSH_PREFS:
            if k in base:
                out[k] = bool(base[k])
    if isinstance(raw, dict):
        for k in _DEFAULT_PUSH_PREFS:
            if k in raw:
                out[k] = bool(raw[k])
    return out


def _sub_accepts_event(sub: dict[str, Any], event_key: str) -> bool:
    pref_key = _EVENT_TO_PREF.get(event_key)
    if not pref_key:
        return True
    return _normalize_prefs(sub.get("prefs")).get(pref_key, True)


def _sub_id(endpoint: str) -> str:
    return hashlib.sha256(str(endpoint or "").encode("utf-8")).hexdigest()[:12]


def _parse_ua_label(ua: str) -> str:
    s = str(ua or "")
    if not s:
        return "Unknown device"
    if "iPhone" in s:
        m = re.search(r"iPhone OS (\d+)[_.](\d+)", s)
        ver = f" · iOS {m.group(1)}.{m.group(2)}" if m else " · iOS"
        return f"iPhone{ver}"
    if "iPad" in s:
        return "iPad · iPadOS"
    if "Android" in s:
        m = re.search(r"Android (\d+(?:\.\d+)?)", s)
        return f"Android {m.group(1)}" if m else "Android"
    if "Macintosh" in s or "Mac OS X" in s:
        browser = "Chrome" if "Chrome" in s else ("Firefox" if "Firefox" in s else "Safari")
        return f"macOS · {browser}"
    if "Windows" in s:
        browser = "Edge" if "Edg/" in s else ("Chrome" if "Chrome" in s else ("Firefox" if "Firefox" in s else "Browser"))
        return f"Windows · {browser}"
    if "Linux" in s:
        browser = "Chrome" if "Chrome" in s else ("Firefox" if "Firefox" in s else "Browser")
        return f"Linux · {browser}"
    return s[:36]


def _is_push_enabled() -> bool:
    return bool(getattr(_cfg, "PUSH_ENABLED", False))


def _with_lock(lock_path: Path, fn):
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with open(lock_path, "a+", encoding="utf-8") as lf:
        fcntl.flock(lf.fileno(), fcntl.LOCK_EX)
        try:
            return fn()
        finally:
            fcntl.flock(lf.fileno(), fcntl.LOCK_UN)


def _subs_path() -> Path:
    return resolve_data_dir() / "push_subscriptions.json"


def _load_subscriptions() -> list[dict[str, Any]]:
    p = _subs_path()
    if not p.is_file():
        return []
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        return [s for s in raw if isinstance(s, dict) and s.get("endpoint")] if isinstance(raw, list) else []
    except Exception:
        return []


def _save_subscriptions(subs: list[dict[str, Any]]) -> None:
    p = _subs_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(subs, indent=2, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, p)


_DEFAULT_VAPID_SUBJECT = "https://github.com/sebastianowy/orclipper"


def _is_valid_vapid_subject(val: str) -> bool:
    low = (val or "").strip().lower()
    if not (low.startswith("mailto:") or low.startswith("https://")):
        return False
    for bad in ("@localhost", "//localhost", ".localhost", ".invalid", ".test"):
        if bad in low:
            return False
    if low.startswith("mailto:"):
        domain = low.split("@", 1)[1] if "@" in low else ""
        return "." in domain and len(domain) >= 4
    host = low[8:].split("/", 1)[0].split(":", 1)[0]
    return "." in host and len(host) >= 4


def _resolve_vapid_subject(configured: str, sub: dict[str, Any]) -> str:
    if _is_valid_vapid_subject(configured):
        return configured.strip()
    origin = str(sub.get("origin") or "").strip()
    if _is_valid_vapid_subject(origin):
        return origin
    return _DEFAULT_VAPID_SUBJECT


def _ensure_vapid_keys() -> tuple[str | None, str | None, str]:
    raw_subject = os.getenv("VAPID_SUBJECT", "").strip()
    subject = raw_subject if _is_valid_vapid_subject(raw_subject) else ""
    env_priv = os.getenv("VAPID_PRIVATE_KEY_FILE", "").strip()
    env_pub = os.getenv("VAPID_PUBLIC_KEY", "").strip()
    if env_priv and env_pub and os.path.isfile(env_priv):
        return env_priv, env_pub, subject

    if not _PUSH_DEPS_OK:
        return None, None, subject

    data_dir = resolve_data_dir()
    pem_path = data_dir / "vapid_private.pem"
    pub_path = data_dir / "vapid_public.txt"

    def _init():
        if pem_path.is_file() and pub_path.is_file():
            pub_val = pub_path.read_text(encoding="utf-8").strip()
            if pub_val:
                return str(pem_path), pub_val
        private_key = ec.generate_private_key(ec.SECP256R1())
        pem_bytes = private_key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.TraditionalOpenSSL,
            encryption_algorithm=serialization.NoEncryption(),
        )
        pub_raw = private_key.public_key().public_bytes(
            encoding=serialization.Encoding.X962,
            format=serialization.PublicFormat.UncompressedPoint,
        )
        pub_b64 = base64.urlsafe_b64encode(pub_raw).rstrip(b"=").decode("ascii")

        pem_tmp = pem_path.with_suffix(".tmp")
        pem_tmp.write_bytes(pem_bytes)
        try:
            os.chmod(pem_tmp, 0o600)
        except OSError:
            pass
        os.replace(pem_tmp, pem_path)

        pub_tmp = pub_path.with_suffix(".tmp")
        pub_tmp.write_text(pub_b64, encoding="utf-8")
        os.replace(pub_tmp, pub_path)
        return str(pem_path), pub_b64

    try:
        priv_str, pub_str = _with_lock(data_dir / "vapid.lock", _init)
        return priv_str, pub_str, subject
    except Exception as exc:
        print(f"[PUSH_VAPID_ERR] {exc}", flush=True)
        return None, None, subject


def _format_event_message(lang: str, event_key: str, **kwargs: Any) -> tuple[str, str]:
    table = _MESSAGES["en"] if str(lang or "").lower().startswith("en") else _MESSAGES["pl"]
    title_tpl, body_tpl = table.get(event_key, ("Orclipper", "{detail}"))
    safe_vars = {k: ("" if v is None else str(v)) for k, v in kwargs.items()}
    try:
        return title_tpl.format(**safe_vars), body_tpl.format(**safe_vars).strip()
    except Exception:
        return title_tpl, body_tpl


def send_push_event(
    event_key: str,
    tag: str = "orclipper-event",
    target_endpoint: str | None = None,
    renotify: bool = True,
    silent: bool = False,
    **kwargs: Any,
) -> dict[str, int]:
    if not _is_push_enabled() or not _PUSH_DEPS_OK or webpush is None:
        return {"sent": 0, "failed": 0, "pruned": 0}

    priv_path, _, subject = _ensure_vapid_keys()
    if not priv_path:
        return {"sent": 0, "failed": 0, "pruned": 0}

    subs = _load_subscriptions()
    if target_endpoint:
        targets = [s for s in subs if s.get("endpoint") == target_endpoint]
    else:
        targets = subs
    targets = [s for s in targets if _sub_accepts_event(s, event_key)]

    if not targets:
        return {"sent": 0, "failed": 0, "pruned": 0}

    sent = 0
    failed = 0
    dead_endpoints: set[str] = set()

    for sub in targets:
        endpoint = str(sub.get("endpoint") or "")
        keys = sub.get("keys") if isinstance(sub.get("keys"), dict) else {}
        if not endpoint or not keys.get("p256dh") or not keys.get("auth"):
            dead_endpoints.add(endpoint)
            continue
        title, body = _format_event_message(str(sub.get("lang") or "pl"), event_key, **kwargs)
        payload = json.dumps(
            {
                "title": title,
                "body": body,
                "tag": tag,
                "replace": True,
                "renotify": bool(renotify),
                "silent": bool(silent),
                "url": "/",
            },
            ensure_ascii=False,
        )
        topic = "".join(ch for ch in str(tag or "") if ch.isalnum() or ch in "-_")[:32]
        wp_kwargs: dict[str, Any] = {
            "subscription_info": {"endpoint": endpoint, "keys": keys},
            "data": payload,
            "vapid_private_key": priv_path,
            "vapid_claims": {"sub": _resolve_vapid_subject(subject, sub)},
            "ttl": 300,
            "timeout": 10,
        }
        if topic:
            wp_kwargs["headers"] = {"Topic": topic}
        try:
            webpush(**wp_kwargs)
            sent += 1
        except WebPushException as exc:
            status_code = getattr(getattr(exc, "response", None), "status_code", None)
            if status_code in (404, 410):
                dead_endpoints.add(endpoint)
            else:
                failed += 1
                print(f"[PUSH_SEND_ERR] status={status_code} err={exc}", flush=True)
        except Exception as exc:
            failed += 1
            print(f"[PUSH_SEND_ERR] {exc}", flush=True)

    pruned = 0
    if dead_endpoints:
        data_dir = resolve_data_dir()

        def _prune():
            nonlocal pruned
            cur = _load_subscriptions()
            kept = [s for s in cur if s.get("endpoint") not in dead_endpoints]
            pruned = len(cur) - len(kept)
            if pruned > 0:
                _save_subscriptions(kept)

        _with_lock(data_dir / "push.lock", _prune)

    return {"sent": sent, "failed": failed, "pruned": pruned}


def send_push_event_async(
    event_key: str,
    tag: str = "orclipper-event",
    **kwargs: Any,
) -> None:
    if not _is_push_enabled() or not _PUSH_DEPS_OK or "unittest" in sys.modules:
        return
    threading.Thread(
        target=send_push_event,
        args=(event_key,),
        kwargs={"tag": tag, **kwargs},
        daemon=True,
    ).start()


@router.get("/manifest.json")
def pwa_manifest():
    return JSONResponse(
        _MANIFEST,
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/sw.js")
def service_worker():
    return Response(
        _SW_JS,
        media_type="application/javascript",
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Service-Worker-Allowed": "/",
        },
    )


@router.get("/api/push/status")
def api_push_status():
    if not _is_push_enabled():
        return {
            "enabled": False,
            "available": False,
            "reason": "disabled_by_config",
            "vapid_public_key": None,
            "subscriptions_count": 0,
        }
    priv_path, pub_key, _ = _ensure_vapid_keys()
    subs = _load_subscriptions()
    return {
        "enabled": True,
        "available": bool(_PUSH_DEPS_OK and priv_path and pub_key),
        "reason": None if _PUSH_DEPS_OK else "pywebpush_not_installed",
        "vapid_public_key": pub_key,
        "subscriptions_count": len(subs),
    }


@router.post("/api/push/subscribe")
def api_push_subscribe(request: Request, payload: dict[str, Any] = Body(...)):
    if not _is_push_enabled():
        return JSONResponse({"status": "push_disabled"}, status_code=403)
    sub = payload.get("subscription") if isinstance(payload.get("subscription"), dict) else payload
    endpoint = str(sub.get("endpoint") or "").strip()
    keys = sub.get("keys") if isinstance(sub.get("keys"), dict) else {}
    p256dh = str(keys.get("p256dh") or "").strip()
    auth = str(keys.get("auth") or "").strip()
    if not endpoint.startswith("https://") or not p256dh or not auth:
        return JSONResponse({"status": "invalid_subscription"}, status_code=400)

    lang = str(payload.get("lang") or "pl").strip()[:10] or "pl"
    ua = str(payload.get("ua") or "").strip()[:160]
    device_id = str(payload.get("device_id") or "").strip()[:64]
    raw_origin = str(request.headers.get("origin") or "").strip()
    origin = raw_origin if _is_valid_vapid_subject(raw_origin) else ""
    raw_prefs = payload.get("prefs") if isinstance(payload.get("prefs"), dict) else None
    data_dir = resolve_data_dir()

    def _upsert():
        subs = _load_subscriptions()
        existing = next(
            (
                c for c in subs
                if c.get("endpoint") == endpoint
                or (device_id and c.get("device_id") == device_id)
            ),
            None,
        )
        merged_prefs = _normalize_prefs(raw_prefs, base=existing.get("prefs") if existing else None)
        entry = {
            "endpoint": endpoint,
            "keys": {"p256dh": p256dh, "auth": auth},
            "lang": lang,
            "ua": ua,
            "device_id": device_id or (existing.get("device_id") if existing else ""),
            "origin": origin,
            "prefs": merged_prefs,
            "updated_at": int(time.time()),
        }
        kept = [
            c for c in subs
            if c.get("endpoint") != endpoint
            and not (device_id and c.get("device_id") == device_id)
        ]
        kept.append(entry)
        if len(kept) > 25:
            kept = kept[-25:]
        _save_subscriptions(kept)
        return len(kept), merged_prefs

    count, saved_prefs = _with_lock(data_dir / "push.lock", _upsert)
    return {"status": "ok", "subscriptions_count": count, "prefs": saved_prefs}


@router.post("/api/push/unsubscribe")
def api_push_unsubscribe(payload: dict[str, Any] = Body(...)):
    if not _is_push_enabled():
        return JSONResponse({"status": "push_disabled"}, status_code=403)
    endpoint = str(payload.get("endpoint") or "").strip()
    if not endpoint:
        return JSONResponse({"status": "invalid_endpoint"}, status_code=400)

    data_dir = resolve_data_dir()

    def _remove():
        subs = _load_subscriptions()
        kept = [s for s in subs if s.get("endpoint") != endpoint]
        _save_subscriptions(kept)
        return len(kept)

    count = _with_lock(data_dir / "push.lock", _remove)
    return {"status": "ok", "subscriptions_count": count}


@router.post("/api/push/devices")
def api_push_devices(payload: dict[str, Any] = Body(default={})):
    if not _is_push_enabled():
        return JSONResponse({"status": "push_disabled"}, status_code=403)
    cur_ep = str((payload or {}).get("current_endpoint") or "").strip()
    subs = _load_subscriptions()
    devices = []
    for s in sorted(subs, key=lambda x: int(x.get("updated_at") or 0), reverse=True):
        ep = str(s.get("endpoint") or "")
        devices.append({
            "id": _sub_id(ep),
            "label": _parse_ua_label(str(s.get("ua") or "")),
            "updated_at": int(s.get("updated_at") or 0),
            "is_current": bool(cur_ep and ep == cur_ep),
            "lang": str(s.get("lang") or "pl"),
        })
    return {"status": "ok", "devices": devices, "subscriptions_count": len(devices)}


@router.post("/api/push/devices/delete")
def api_push_device_delete(payload: dict[str, Any] = Body(...)):
    if not _is_push_enabled():
        return JSONResponse({"status": "push_disabled"}, status_code=403)
    target_id = str((payload or {}).get("id") or "").strip()
    if not target_id:
        return JSONResponse({"status": "invalid_id"}, status_code=400)

    data_dir = resolve_data_dir()

    def _del():
        subs = _load_subscriptions()
        kept = [s for s in subs if _sub_id(str(s.get("endpoint") or "")) != target_id]
        removed = len(subs) - len(kept)
        if removed > 0:
            _save_subscriptions(kept)
        return removed, len(kept)

    removed, remaining = _with_lock(data_dir / "push.lock", _del)
    return {"status": "ok", "removed": removed, "subscriptions_count": remaining}


@router.post("/api/push/prune")
def api_push_prune(payload: dict[str, Any] = Body(default={})):
    if not _is_push_enabled():
        return JSONResponse({"status": "push_disabled"}, status_code=403)
    keep_endpoint = str((payload or {}).get("keep_endpoint") or "").strip()
    if not keep_endpoint:
        return JSONResponse({"status": "invalid_endpoint"}, status_code=400)

    data_dir = resolve_data_dir()

    def _prune_others():
        subs = _load_subscriptions()
        kept = [s for s in subs if s.get("endpoint") == keep_endpoint]
        removed = len(subs) - len(kept)
        if removed > 0:
            _save_subscriptions(kept)
        return removed, len(kept)

    removed, remaining = _with_lock(data_dir / "push.lock", _prune_others)
    return {"status": "ok", "removed": removed, "subscriptions_count": remaining}


@router.post("/api/push/prefs")
def api_push_prefs(payload: dict[str, Any] = Body(...)):
    if not _is_push_enabled():
        return JSONResponse({"status": "push_disabled"}, status_code=403)
    endpoint = str((payload or {}).get("endpoint") or "").strip()
    if not endpoint:
        return JSONResponse({"status": "invalid_endpoint"}, status_code=400)

    raw_prefs = payload.get("prefs") if isinstance(payload, dict) else None
    if raw_prefs is None:
        subs = _load_subscriptions()
        found = next((s for s in subs if s.get("endpoint") == endpoint), None)
        return {
            "status": "ok",
            "found": bool(found),
            "prefs": _normalize_prefs(found.get("prefs") if found else None),
        }

    if not isinstance(raw_prefs, dict):
        return JSONResponse({"status": "invalid_prefs"}, status_code=400)

    data_dir = resolve_data_dir()

    def _update():
        subs = _load_subscriptions()
        for cur in subs:
            if cur.get("endpoint") == endpoint:
                updated = _normalize_prefs(raw_prefs, base=cur.get("prefs"))
                cur["prefs"] = updated
                cur["updated_at"] = int(time.time())
                _save_subscriptions(subs)
                return True, updated
        return False, _normalize_prefs(raw_prefs)

    found, updated_prefs = _with_lock(data_dir / "push.lock", _update)
    if not found:
        return JSONResponse({"status": "not_found", "found": False, "prefs": updated_prefs}, status_code=404)
    return {"status": "ok", "found": True, "prefs": updated_prefs}


@router.post("/api/push/test")
def api_push_test(payload: dict[str, Any] = Body(default={})):
    if not _is_push_enabled():
        return JSONResponse({"status": "push_disabled"}, status_code=403)
    if not _PUSH_DEPS_OK:
        return JSONResponse({"status": "unavailable", "detail": "pywebpush is not installed"}, status_code=503)
    endpoint = str((payload or {}).get("endpoint") or "").strip() or None
    res = send_push_event("test", tag="orclipper-test", target_endpoint=endpoint)
    if res["sent"] <= 0:
        return JSONResponse({"status": "no_delivery", **res}, status_code=502)
    return {"status": "ok", **res}


def _fmt_duration(sec: float) -> str:
    s = int(round(sec or 0))
    if s <= 0:
        return ""
    h = s // 3600
    m = (s % 3600) // 60
    if h > 0:
        return f" ({h}h {m}m)"
    if m > 0:
        return f" ({m}m)"
    return f" ({s}s)"


def _get_progress_step() -> int:
    raw = getattr(_cfg, "PUSH_PROGRESS_STEP", None)
    if raw is None:
        raw = os.getenv("PUSH_PROGRESS_STEP", "10")
    try:
        val = int(raw)
    except (TypeError, ValueError):
        val = 10
    return max(5, min(50, val))


def _get_progress_min_interval() -> int:
    raw = getattr(_cfg, "PUSH_PROGRESS_MIN_INTERVAL_SEC", None)
    if raw is None:
        raw = os.getenv("PUSH_PROGRESS_MIN_INTERVAL_SEC", "120")
    try:
        val = int(raw)
    except (TypeError, ValueError):
        val = 120
    return max(30, val)


def _render_progress_bar(pct: int, width: int = 10) -> str:
    clamped = max(0, min(100, int(pct)))
    filled = round(clamped * width / 100)
    return "[" + ("█" * filled) + ("░" * (width - filled)) + "]"


def _format_eta(progress_ratio: float, print_duration: float) -> str:
    if progress_ratio <= 0.02 or progress_ratio >= 0.995 or print_duration <= 0:
        return ""
    remaining = print_duration * (1.0 - progress_ratio) / progress_ratio
    dur = _fmt_duration(remaining).strip(" ()")
    return f" · ~{dur}" if dur else ""


def _extract_progress_ratio(st_obj: dict[str, Any]) -> float:
    ds = st_obj.get("display_status") or {}
    vsd = st_obj.get("virtual_sdcard") or {}
    raw_ds = ds.get("progress")
    if raw_ds is not None:
        try:
            ds_val = float(raw_ds)
            if ds_val > 0.0:
                return max(0.0, min(1.0, ds_val))
        except (TypeError, ValueError):
            pass
    raw_vsd = vsd.get("progress")
    if raw_vsd is not None:
        try:
            return max(0.0, min(1.0, float(raw_vsd)))
        except (TypeError, ValueError):
            pass
    return 0.0


def _next_progress_bucket(
    pct: int,
    last_bucket: int,
    last_sent_at: float,
    now: float,
    step: int,
    min_interval: int,
) -> tuple[bool, int]:
    clamped = max(0, min(100, int(pct)))
    if clamped >= 100:
        return False, last_bucket
    bucket = (clamped // step) * step
    # Send initial progress notification as soon as print crosses 1%
    if last_sent_at <= 0.0 and last_bucket == 0 and clamped >= 1:
        return True, max(1, bucket)
    if bucket <= 0 or bucket <= last_bucket:
        return False, last_bucket
    if last_sent_at > 0.0 and (now - last_sent_at) < min_interval:
        return False, last_bucket
    return True, bucket


def _acquire_watcher_lock():
    lock_path = resolve_data_dir() / "push_watcher.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    lf = open(lock_path, "a+", encoding="utf-8")
    try:
        fcntl.flock(lf.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        return lf
    except BlockingIOError:
        lf.close()
        return None


def _watcher_loop() -> None:
    watcher_lock = _acquire_watcher_lock()
    if watcher_lock is None:
        return
    last_state: str | None = None
    last_webhook_state: str | None = None
    last_file = ""
    last_progress_file = ""
    last_progress_bucket = 0
    last_progress_sent_at = 0.0
    last_disk_check = 0.0
    last_disk_alert: dict[str, float] = {}
    last_err_log = 0.0

    while True:
        time.sleep(10)
        if not _PUSH_DEPS_OK or "unittest" in sys.modules:
            continue
        subs = _load_subscriptions()
        if not subs:
            last_state = None
            last_webhook_state = None
            last_progress_file = ""
            last_progress_bucket = 0
            last_progress_sent_at = 0.0
            continue

        now = time.monotonic()
        moonraker = getattr(_cfg, "MOONRAKER_URL", "")
        if moonraker:
            try:
                r = requests.get(
                    f"{moonraker}/printer/objects/query?print_stats&webhooks&display_status&virtual_sdcard",
                    timeout=4,
                )
                if r.ok:
                    st_obj = (r.json().get("result") or {}).get("status") or {}
                    ps = st_obj.get("print_stats") or {}
                    wh = st_obj.get("webhooks") or {}
                    state = str(ps.get("state") or "").lower()
                    wh_state = str(wh.get("state") or "").lower()
                    fname = os.path.basename(str(ps.get("filename") or "")) or last_file
                    if fname:
                        last_file = fname
                    dur_sec = float(ps.get("print_duration") or 0)
                    dur = _fmt_duration(dur_sec)
                    msg = str(ps.get("message") or wh.get("state_message") or "").strip()
                    detail = f" — {msg}" if msg else ""
                    progress_ratio = _extract_progress_ratio(st_obj)
                    pct = int(round(progress_ratio * 100))

                    if last_state is not None and state and state != last_state:
                        print(f"[PUSH_STATE] {last_state} -> {state} file={fname or '-'}", flush=True)
                    if last_state is not None:
                        if state == "complete" and last_state in ("printing", "paused"):
                            res_ev = send_push_event("complete", tag="orclipper-print", file=fname or "G-code", dur=dur)
                            print(f"[PUSH_EVENT] complete file={fname or 'G-code'} res={res_ev}", flush=True)
                        elif state == "paused" and last_state == "printing":
                            res_ev = send_push_event("paused", tag="orclipper-print", file=fname or "G-code", detail=detail)
                            print(f"[PUSH_EVENT] paused file={fname or 'G-code'} res={res_ev}", flush=True)
                        elif state == "error" and last_state != "error":
                            res_ev = send_push_event("error", tag="orclipper-error", file=fname or "Printer", detail=detail)
                            print(f"[PUSH_EVENT] error file={fname or 'Printer'} res={res_ev}", flush=True)

                    if state == "printing":
                        step = _get_progress_step()
                        cur_bucket = (pct // step) * step
                        if last_state is None:
                            # Startup mid-print: record baseline without firing a stale notification
                            last_progress_file = fname
                            last_progress_bucket = cur_bucket
                            last_progress_sent_at = now
                        else:
                            if (
                                last_state not in ("printing", "paused")
                                or (fname and last_progress_file and fname != last_progress_file)
                                or (last_progress_bucket >= 20 and pct <= 5)
                            ):
                                last_progress_file = fname
                                last_progress_bucket = 0
                                last_progress_sent_at = 0.0
                            should_send, next_bucket = _next_progress_bucket(
                                pct,
                                last_progress_bucket,
                                last_progress_sent_at,
                                now,
                                step,
                                _get_progress_min_interval(),
                            )
                            if should_send:
                                is_initial = last_progress_sent_at <= 0.0
                                res_prog = send_push_event(
                                    "progress",
                                    tag="orclipper-print",
                                    renotify=is_initial,
                                    silent=not is_initial,
                                    file=fname or "G-code",
                                    pct=pct,
                                    bar=_render_progress_bar(pct),
                                    eta=_format_eta(progress_ratio, dur_sec),
                                )
                                print(
                                    f"[PUSH_PROGRESS] file={fname or 'G-code'} pct={pct}% bucket={next_bucket} res={res_prog}",
                                    flush=True,
                                )
                                last_progress_bucket = next_bucket
                                last_progress_sent_at = now
                    elif state != "paused":
                        last_progress_file = ""
                        last_progress_bucket = 0
                        last_progress_sent_at = 0.0

                    if last_webhook_state is not None and wh_state == "shutdown" and last_webhook_state != "shutdown":
                        send_push_event("error", tag="orclipper-error", file="Klipper shutdown", detail=detail)

                    last_state = state or last_state
                    last_webhook_state = wh_state or last_webhook_state
            except Exception as exc:
                if now - last_err_log >= 300:
                    last_err_log = now
                    print(f"[PUSH_WATCHER_ERR] {exc}", flush=True)
        if now - last_disk_check >= 600:
            last_disk_check = now
            try:
                from .printer import api_system_storage

                st_data = api_system_storage(force=1)
                for key in ("orclipper", "printer"):
                    info = st_data.get(key) if isinstance(st_data, dict) else None
                    if not isinstance(info, dict) or info.get("level") != "crit":
                        continue
                    if now - last_disk_alert.get(key, 0.0) < 6 * 3600:
                        continue
                    last_disk_alert[key] = now
                    mb = float(info.get("free_mb") or 0)
                    free_str = f"{round(mb)} MB" if mb < 1024 else f"{float(info.get('free_gb') or 0):.2f} GB"
                    send_push_event(
                        f"disk_{key}",
                        tag=f"orclipper-disk-{key}",
                        free=free_str,
                        pct=info.get("free_pct", 0),
                    )
            except Exception:
                pass


if "unittest" not in sys.modules and _is_push_enabled():
    threading.Thread(target=_watcher_loop, daemon=True).start()
