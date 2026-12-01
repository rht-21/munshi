"""The dashboard: a small web server that only listens on this computer (127.0.0.1)."""
from __future__ import annotations

import asyncio
import shutil
import time
from pathlib import Path

from aiohttp import web

from . import core
from .config import DEFAULTS
from .bot import find_browser
from .manager import ACTIVE, Manager

HERE = Path(__file__).parent
FILES = {"summary": "* - Summary.md", "transcript": "* - Transcript.md", "srt": "*.srt", "recording": "recording.webm",
         "screenshot": "debug.png"}
OUR_FILES = ("recording.webm", "audio.webm", "video.webm", "speakers.json", "segments.json",
             "debug.png", "debug.txt", "audio.wav", "*.md", "*.srt")


def only_our_files(folder: Path) -> bool:
    return all(any(f.match(pat) for pat in OUR_FILES) for f in folder.iterdir())


def make_app(manager: Manager, port: int) -> web.Application:
    allowed_hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    @web.middleware
    async def guard(request: web.Request, handler):
        # Only this computer's browser may talk to the app (blocks other sites and DNS-rebinding tricks).
        if request.headers.get("Host") not in allowed_hosts:
            raise web.HTTPForbidden(text="forbidden")
        if request.method != "GET" and request.headers.get("X-Munshi") != "1":
            raise web.HTTPForbidden(text="forbidden")
        try:
            return await handler(request)
        except ValueError as e:
            return web.json_response({"error": str(e)}, status=400)

    cache = {"at": 0.0, "value": (False, "checking…")}

    async def ollama_status():
        if time.time() - cache["at"] > 15:  # don't poll Ollama on every dashboard refresh
            cfg = core.Config.from_settings(manager.s.data)
            cache["value"] = await asyncio.get_running_loop().run_in_executor(None, core.llm_ok, cfg)
            cache["at"] = time.time()
        return cache["value"]

    def meeting_view(m: dict) -> dict:
        folder = Path(m["dir"])
        files = [k for k, pat in FILES.items() if folder.exists() and any(folder.glob(pat))]
        return {**m, "files": files, "active": m["status"] in ACTIVE}

    async def index(_):
        return web.FileResponse(HERE / "dashboard.html", headers={"Cache-Control": "no-store"})

    async def logo(_):
        return web.FileResponse(HERE / "logo.svg")

    async def state(_):
        ok, why = await ollama_status()
        return web.json_response({
            "settings": manager.s.public(),
            "browser": manager.s["chrome_path"] or find_browser() or "bundled Chromium",
            "meetings": [meeting_view(m) for m in manager.db.all()],
            "ollama": {"ok": ok, "detail": why},
            "calendar": {
                "error": manager.calendar_error,
                "events": [{"title": e.title, "start": e.start.isoformat(), "url": e.url} for e in manager.events[:10]],
            },
        })

    async def ping(_):
        return web.json_response({"ok": True, "app": "munshi"})

    async def rec_create(request):
        body = await request.json()
        return web.json_response({"id": manager.add_external(str(body.get("title", "")), str(body.get("url", "")))})

    async def rec_data(request):
        try:
            offset = int(request.headers.get("X-Offset", "x"))
        except ValueError:
            raise ValueError("Missing X-Offset header.")
        data = await request.read()
        size = manager.append_external(request.match_info["id"], offset, data)
        return web.json_response({"size": size}, status=200 if size >= offset else 409)

    async def rec_finish(request):
        body = await request.json()
        manager.finish_external(request.match_info["id"], int(body.get("size", -1)))
        return web.json_response({})

    async def join(request):
        body = await request.json()
        return web.json_response({"id": manager.join(str(body.get("url", "")), str(body.get("title", "")))})

    async def stop(request):
        manager.stop(request.match_info["id"])
        return web.json_response({})

    async def reprocess(request):
        manager.reprocess(request.match_info["id"])
        return web.json_response({})

    async def delete(request):
        m = manager.db.get(request.match_info["id"])
        if not m:
            raise web.HTTPNotFound()
        if m["status"] in ACTIVE | {"processing"}:
            raise ValueError("That meeting is still in progress.")
        folder = Path(m["dir"])
        # Only ever delete a folder this app created (it holds our recording or nothing at all).
        if folder.is_dir() and only_our_files(folder):
            shutil.rmtree(folder, ignore_errors=True)
        manager.db.delete(m["id"])
        return web.json_response({})

    async def save_settings(request):
        body = await request.json()
        if not str(body.get("cloud_api_key", "")).strip():
            body.pop("cloud_api_key", None)  # empty box = keep the saved key
        manager.s.update({k: v for k, v in body.items() if k in DEFAULTS})
        cache["at"] = 0.0
        await manager.refresh_calendar(force=True)
        return web.json_response({"settings": manager.s.public()})

    async def file(request):
        m = manager.db.get(request.match_info["id"])
        pattern = FILES.get(request.match_info["kind"])
        if not m or not pattern:
            raise web.HTTPNotFound()
        hits = sorted(Path(m["dir"]).glob(pattern))
        if not hits:
            raise web.HTTPNotFound()
        if hits[0].suffix in (".md", ".srt"):
            return web.Response(text=hits[0].read_text(encoding="utf-8"), content_type="text/plain", charset="utf-8")
        return web.FileResponse(hits[0])

    app = web.Application(middlewares=[guard], client_max_size=64 * 1024 * 1024)
    app.add_routes([
        web.get("/", index),
        web.get("/logo.svg", logo),
        web.get("/api/state", state),
        web.post("/api/join", join),
        web.get("/api/ping", ping),
        web.post("/api/recordings", rec_create),
        web.post("/api/recordings/{id}/data", rec_data),
        web.post("/api/recordings/{id}/finish", rec_finish),
        web.post("/api/meetings/{id}/stop", stop),
        web.post("/api/meetings/{id}/reprocess", reprocess),
        web.delete("/api/meetings/{id}", delete),
        web.post("/api/settings", save_settings),
        web.get("/files/{id}/{kind}", file),
    ])

    async def on_start(_):
        await manager.start()

    async def on_stop(_):
        await manager.close()

    app.on_startup.append(on_start)
    app.on_cleanup.append(on_stop)
    return app
