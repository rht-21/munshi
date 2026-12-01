"""Terminal commands: run Munshi without the web dashboard."""
from __future__ import annotations

import asyncio
import json
import signal
import time
from datetime import datetime
from pathlib import Path

from .config import DB, DEFAULTS, Settings
from .manager import ACTIVE, Manager

SECRET = ("ical_url", "cloud_api_key")

LABEL = {"joining": "Joining the meeting…", "lobby": "Waiting for someone to click Admit…",
         "recording": "● Recording. Press Ctrl+C to stop and leave.", "saving": "Saving the recording…",
         "processing": "Transcribing and summarising on this computer (this takes a few minutes)…",
         "done": "Done.", "failed": "Failed.", "not_admitted": "Not let in."}


def _on_ctrl_c(loop: asyncio.AbstractEventLoop, fn) -> None:
    try:
        loop.add_signal_handler(signal.SIGINT, fn)
    except NotImplementedError:  # Windows
        signal.signal(signal.SIGINT, lambda *_: loop.call_soon_threadsafe(fn))


def _file(m: dict, kind: str) -> Path | None:
    pat = {"summary": "* - Summary.md", "transcript": "* - Transcript.md"}[kind]
    folder = Path(m["dir"])
    hits = sorted(folder.glob(pat)) if folder.exists() else []
    return hits[0] if hits else None


async def _join(settings: Settings, link: str, title: str) -> int:
    manager = Manager(settings, DB())
    await manager.start(calendar=False)
    try:
        mid = manager.join(link, title)
    except ValueError as e:
        print(e)
        await manager.close()
        return 1
    presses = {"n": 0}

    def stop():
        presses["n"] += 1
        if presses["n"] == 1:
            print("\nStopping: the bot is leaving and saving what it recorded. (Ctrl+C again to quit now.)")
            manager.stop(mid)
        else:
            raise SystemExit(130)

    _on_ctrl_c(asyncio.get_running_loop(), stop)
    last = None
    while True:
        m = manager.db.get(mid)
        if m["status"] != last:
            last = m["status"]
            print(f"[{datetime.now():%H:%M:%S}] {LABEL.get(last, last)}")
        if last in ("done", "failed", "not_admitted"):
            break
        await asyncio.sleep(0.25)
    await manager.close()
    if m["error"]:
        print(m["error"])
        shot = Path(m["dir"]) / "debug.png"
        if shot.exists():
            print(f"What the bot saw: {shot}")
        return 1
    summary = _file(m, "summary")
    line = "─" * 60
    print(f"\n{line}\n{summary.read_text(encoding='utf-8') if summary else ''}{line}")
    print(f"Files: {m['dir']}")
    return 0


async def _watch(settings: Settings) -> int:
    if not settings["ical_url"]:
        print('No calendar set. Run:  munshi config ical_url "<your secret iCal address>"')
        return 1
    settings.data["auto_join"] = True  # for this session only
    manager = Manager(settings, DB())
    await manager.start(calendar=True)
    done = asyncio.Event()
    _on_ctrl_c(asyncio.get_running_loop(), done.set)
    print("Watching your calendar. The bot joins meetings with a Meet link one minute before they start.")
    print("Leave this running. Ctrl+C to quit (a meeting in progress is saved first).\n")
    seen: dict[str, str] = {}
    shown = None
    while not done.is_set():
        if manager.calendar_error and shown != manager.calendar_error:
            print(manager.calendar_error)
            shown = manager.calendar_error
        keys = [(e.title, e.start) for e in manager.events]
        if keys and shown != keys:
            print("Coming up:")
            for e in manager.events[:5]:
                print(f"  {e.start.astimezone():%a %H:%M}  {e.title}")
            shown = keys
        for m in manager.db.all(20):
            if m["created"] > time.time() - 86400 and seen.get(m["id"]) != m["status"]:
                if m["id"] in seen or m["status"] in ACTIVE:
                    print(f"[{datetime.now():%H:%M:%S}] {m['title']}: {LABEL.get(m['status'], m['status'])} {m['error'] or ''}")
                seen[m["id"]] = m["status"]
        try:
            await asyncio.wait_for(done.wait(), 2)
        except asyncio.TimeoutError:
            pass
    for mid in list(manager.stops):
        manager.stop(mid)
    while any(m["status"] in ACTIVE for m in manager.db.all(20)):
        await asyncio.sleep(1)
    await manager.close()
    return 0


def _pick(db: DB, which: str | None) -> dict | None:
    rows = db.all(200)
    if not rows:
        return None
    if not which or which == "latest":
        return rows[0]
    if which.isdigit() and 1 <= int(which) <= len(rows):
        return rows[int(which) - 1]
    return next((r for r in rows if r["id"].startswith(which)), None)


def cmd_list(_args) -> int:
    rows = DB().all(30)
    if not rows:
        print("No meetings yet. Try:  munshi join <meet link>")
        return 0
    for i, m in enumerate(rows, 1):
        when = datetime.fromtimestamp(m["created"]).strftime("%d %b %H:%M")
        status = LABEL.get(m["status"], m["status"]).split(".")[0].rstrip("…")
        print(f"{i:>3}  {when}  {status[:14]:<14}  {m['title']}")
    print("\nShow notes with:  munshi show <number>   (add --transcript for the full transcript)")
    return 0


def cmd_show(args) -> int:
    m = _pick(DB(), args.which)
    if not m:
        print("No such meeting. See:  munshi list")
        return 1
    f = _file(m, "transcript" if args.transcript else "summary")
    if not f:
        print(f"No notes yet for “{m['title']}”: {LABEL.get(m['status'], m['status'])} {m['error'] or ''}")
        return 1
    print(f.read_text(encoding="utf-8"))
    print(f"\nFiles: {m['dir']}")
    return 0


def cmd_reprocess(args) -> int:
    db = DB()
    m = _pick(db, args.which)
    if not m:
        print("No such meeting. See:  munshi list")
        return 1
    if not (Path(m["dir"]) / "recording.webm").exists():
        print(f"There's no recording for “{m['title']}”, so there's nothing to process.")
        return 1
    if m["status"] in ACTIVE:
        print("That meeting is still being recorded.")
        return 1
    print(f"Processing “{m['title']}” (this takes a few minutes)…")
    manager = Manager(Settings(), db)
    db.set(m["id"], status="processing", error="")
    try:
        manager._process(m["id"])
    except Exception as e:  # noqa: BLE001
        db.set(m["id"], status="failed", error=f"Processing failed: {str(e)[:250]}")
        print(f"Failed: {e}")
        return 1
    db.set(m["id"], status="done", error="")
    return cmd_show(type("A", (), {"which": m["id"], "transcript": False})())


def cmd_config(args) -> int:
    s = Settings()
    if args.key is None:
        for k, v in s.data.items():
            print(f"{k:<20} {json.dumps('(set)' if k in SECRET and v else v, ensure_ascii=False)}")
        print('\nChange one with:  munshi config <name> <value>   e.g.  munshi config bot_name "Rohit\'s notes"')
        return 0
    if args.key not in DEFAULTS:
        print(f"Unknown setting '{args.key}'. Run  munshi config  to see them all.")
        return 1
    if args.value is None:
        print("(set)" if args.key in SECRET and s[args.key] else s[args.key])
        return 0
    value = args.value
    if isinstance(DEFAULTS[args.key], bool):
        value = value.strip().lower() in ("1", "true", "yes", "on")
    s.update({args.key: value})
    print(f"{args.key} = {json.dumps('(set)' if args.key in SECRET and s[args.key] else s[args.key], ensure_ascii=False)}")
    if args.key in ("llm_provider", "cloud_api_key", "cloud_model", "cloud_base_url", "ollama_model"):
        from . import core

        cfg = core.Config.from_settings(s.data)
        ok, why = core.llm_ok(cfg)
        print(f"Notes will be written by {core.llm_name(cfg)}." if ok else f"Not ready yet: {why}")
        if ok and not core.is_local(cfg):
            print("Note: your meeting transcripts (text, not audio or video) will be sent to that service.")
    return 0


async def _print_changes(manager: Manager) -> None:
    """Background task for `munshi listen`: print what happens to recordings."""
    seen: dict[str, str] = {m["id"]: m["status"] for m in manager.db.all(50)}
    while True:
        for m in manager.db.all(20):
            if seen.get(m["id"]) != m["status"]:
                seen[m["id"]] = m["status"]
                msg = LABEL.get(m["status"], m["status"])
                if m["source"] == "extension" and m["status"] == "recording":
                    msg = "● Receiving a recording from the browser extension…"
                print(f"[{datetime.now():%H:%M:%S}] {m['title']}: {msg} {m['error'] or ''}".rstrip(), flush=True)
                if m["status"] == "done":
                    print(f"           Read the notes with:  munshi show {next(i for i, r in enumerate(manager.db.all(200), 1) if r['id'] == m['id'])}", flush=True)
        await asyncio.sleep(1)


def cmd_listen(args) -> int:
    from aiohttp import web

    from .server import make_app

    manager = Manager(Settings(), DB())
    app = make_app(manager, args.port)

    async def start_printer(_):
        app["printer"] = asyncio.ensure_future(_print_changes(manager))

    async def stop_printer(_):
        app["printer"].cancel()

    app.on_startup.append(start_printer)
    app.on_cleanup.append(stop_printer)
    print(f"Munshi is listening on http://127.0.0.1:{args.port}")
    print("Click Record in the Munshi Recorder extension during a Meet call. Notes appear here when it ends.")
    print("Leave this running. Ctrl+C to quit.\n")
    web.run_app(app, host="127.0.0.1", port=args.port, print=None, access_log=None)
    return 0


def cmd_join(args) -> int:
    return asyncio.run(_join(Settings(), args.link, args.title or ""))


def cmd_watch(_args) -> int:
    return asyncio.run(_watch(Settings()))
