"""Hermes status rail — backend half.

Mounted at /api/plugins/hermes-status-rail/:
  GET /state               status snapshot (frontend polling fallback; also
                           carries the `ui` block when the agent half is newer)
  GET /config              resolved presentation settings (debug / debugging UI)
  GET /assets/<rel path>   avatar media (mp4/jpg/png/svg); plugins cannot import
                           media, so it is served from here
  GET /health              self-check: where the state file and media dir are

Settings come from plugin.yaml `config_schema` via config.yaml
(`plugins.entries.hermes-status-rail.settings`), with defaults from config.defaults.json
and environment overrides. No personal path is baked into the code.
"""
from __future__ import annotations

import json
import os
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, JSONResponse

router = APIRouter()

PLUGIN_ID = "hermes-status-rail"
_ROOT = Path(__file__).resolve().parents[1]

_FALLBACK = {
    "display_name": "Hermes",
    "tagline": "Hermes",
    "language": "auto",
    "avatar": "builtin",
    "media_dir": "",
    "media_map": {},
    "state_file": "",
}

_cache: dict = {"at": 0.0, "cfg": None}


def _defaults() -> dict:
    cfg = dict(_FALLBACK)
    try:
        data = json.loads((_ROOT / "config.defaults.json").read_text(encoding="utf-8"))
        if isinstance(data, dict):
            cfg.update({k: v for k, v in data.items() if v is not None})
    except Exception:
        pass
    return cfg


def _settings() -> dict:
    """Defaults ← config.yaml plugin settings ← env. Cached for a second."""
    now = time.monotonic()
    cached = _cache.get("cfg")
    if cached is not None and now - float(_cache.get("at") or 0) < 1.0:
        return cached
    cfg = _defaults()
    try:
        from hermes_cli.config import load_config_readonly

        entries = ((load_config_readonly() or {}).get("plugins") or {}).get("entries") or {}
        entry = entries.get(PLUGIN_ID) if isinstance(entries, dict) else None
        settings = (entry or {}).get("settings") if isinstance(entry, dict) else None
        if isinstance(settings, dict):
            for key, value in settings.items():
                if key in cfg and value is not None:
                    cfg[key] = value
    except Exception:
        pass
    for key, env in {
        "display_name": "EMMA_RAIL_DISPLAY_NAME",
        "language": "EMMA_RAIL_LANGUAGE",
        "avatar": "EMMA_RAIL_AVATAR",
        "media_dir": "EMMA_RAIL_ASSETS_DIR",
        "state_file": "EMMA_RAIL_STATE_FILE",
    }.items():
        value = os.environ.get(env)
        if value:
            cfg[key] = value
    _cache.update(at=now, cfg=cfg)
    return cfg


def _state_file() -> Path:
    env = os.environ.get("EMMA_RAIL_STATE_FILE")
    if env:
        return Path(env)
    cfg = _settings().get("state_file")
    if isinstance(cfg, str) and cfg.strip():
        return Path(cfg).expanduser()
    home = Path(os.environ.get("HERMES_HOME") or (Path.home() / ".hermes"))
    return home / "plugin-data" / PLUGIN_ID / "state.json"


def _assets_dir() -> Path:
    # 1) The agent half resolved it (state.ui.assets_dir) — no config access
    #    needed here, which matters inside the plugin host.
    try:
        data = json.loads(_state_file().read_text(encoding="utf-8"))
        ui = data.get("ui") if isinstance(data, dict) else None
        resolved = ui.get("assets_dir") if isinstance(ui, dict) else None
        if isinstance(resolved, str) and resolved.strip():
            path = Path(resolved).expanduser()
            if path.is_absolute():
                return path
    except Exception:
        pass
    cfg = _settings().get("media_dir")
    if isinstance(cfg, str) and cfg.strip():
        path = Path(cfg).expanduser()
        return path if path.is_absolute() else (_ROOT / path)
    return _ROOT / "assets"


def _language() -> str:
    value = str(_settings().get("language") or "auto").strip().lower()
    if value in ("zh", "en"):
        return value
    try:
        from hermes_cli.config import load_config_readonly

        app_lang = str(((load_config_readonly() or {}).get("display") or {}).get("language") or "").lower()
        if app_lang.startswith("zh") or app_lang.startswith("en"):
            return "zh" if app_lang.startswith("zh") else "en"
    except Exception:
        pass
    env = str(os.environ.get("LC_ALL") or os.environ.get("LANG") or "").lower()
    return "zh" if env.startswith("zh") else "en"


def _media_map(cfg: dict) -> dict:
    override = cfg.get("media_map") if isinstance(cfg.get("media_map"), dict) else {}
    out = {}
    for state in ("idle", "thinking", "working", "creating", "milestone"):
        item = override.get(state) if isinstance(override.get(state), dict) else {}
        out[state] = {
            "video": str(item.get("video") or f"videos/{state}.mp4"),
            "poster": str(item.get("poster") or f"posters/{state}.jpg"),
        }
    out["done"] = dict(out["idle"])
    out["error"] = dict(out["idle"])
    return out


def _ui(cfg: dict) -> dict:
    name = str(cfg.get("display_name") or _FALLBACK["display_name"]).strip() or _FALLBACK["display_name"]
    avatar = "media" if str(cfg.get("avatar") or "").strip().lower() == "media" else "builtin"
    return {
        "name": name,
        "tagline": str(cfg.get("tagline") or ""),
        "language": _language(),
        "avatar": avatar,
        "media": _media_map(cfg),
    }


@router.get("/health")
async def health():
    cfg = _settings()
    state = _state_file()
    assets = _assets_dir()
    return {
        "ok": True,
        "state_file": str(state),
        "state_exists": state.is_file(),
        "assets_dir": str(assets),
        "assets_exists": assets.is_dir(),
        "display_name": _ui(cfg)["name"],
        "avatar": _ui(cfg)["avatar"],
        "language": _language(),
    }


@router.get("/config")
async def config():
    cfg = _settings()
    return JSONResponse(
        {
            "settings": {k: cfg.get(k) for k in _FALLBACK},
            "ui": _ui(cfg),
            "state_file": str(_state_file()),
            "assets_dir": str(_assets_dir()),
        },
        headers={"Cache-Control": "no-store"},
    )


@router.get("/state")
async def state():
    cfg = _settings()
    path = _state_file()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            data = {}
    except FileNotFoundError:
        data = {"state": "idle", "task": "", "tasks": [], "history": [], "updated": ""}
    except Exception as exc:  # a broken file still needs to render as something
        data = {"state": "error", "task": f"state file unreadable: {exc}", "tasks": [], "history": [], "updated": ""}
    ui = _ui(cfg)
    data.setdefault("display_name", ui["name"])
    data.setdefault("ui", ui)
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


@router.get("/assets/{rel_path:path}")
async def asset(rel_path: str):
    root = _assets_dir().resolve()
    target = (root / rel_path).resolve()
    # Only files inside the media dir may be served.
    if not str(target).startswith(str(root) + os.sep):
        raise HTTPException(status_code=403, detail="outside assets dir")
    if not target.is_file():
        raise HTTPException(status_code=404, detail="not found")
    suffix = target.suffix.lower()
    media = {
        ".mp4": "video/mp4",
        ".webm": "video/webm",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".gif": "image/gif",
        ".svg": "image/svg+xml",
    }.get(suffix, "application/octet-stream")
    # Short cache: replacing media under the same name must show up soon.
    return FileResponse(str(target), media_type=media, headers={"Cache-Control": "public, max-age=600"})
