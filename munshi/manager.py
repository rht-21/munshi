"""Runs bots, queues recordings for local processing, and auto-joins calendar meetings."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import calendar_sync, core
from .bot import BotResult, normalize_meet_url, run_bot
from .config import DB, Settings

log = logging.getLogger("munshi")

ACTIVE = {"joining", "lobby", "recording", "saving"}
MAX_BOTS = 2


def safe_name(s: str) -> str:
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "-", s).strip(" .")[:80] or "Meeting"


class Manager:
    def __init__(self, settings: Settings, db: DB, bot=run_bot):
        self.s, self.db, self._bot = settings, db, bot
        self.stops: dict[str, asyncio.Event] = {}
        self.queue: asyncio.Queue[str] = asyncio.Queue()
        self.tasks: list[asyncio.Task] = []
        self.events: list[calendar_sync.Event] = []
        self.calendar_error = ""
        self._ics = (0.0, "", "")  # fetched_at, url, text
        self._whisper = (None, None)  # model name, transcribe fn

    async def start(self, calendar: bool = True) -> None:
        for m in self.db.all(1000):  # recover from a previous run that was closed mid-way
            if m["source"] == "extension" and m["status"] == "recording":
                continue  # the extension may still be streaming; it resumes when Munshi is back
            if m["status"] in ACTIVE:
                if (Path(m["dir"]) / "recording.webm").exists():
                    self.db.set(m["id"], status="processing")
                    self.queue.put_nowait(m["id"])
                else:
                    self.db.set(m["id"], status="failed", error="The app was closed during this meeting.")
            elif m["status"] == "processing":
                self.queue.put_nowait(m["id"])
        self.tasks = [asyncio.ensure_future(self._processor())]
        if calendar:
            self.tasks.append(asyncio.ensure_future(self._calendar_loop()))

    async def close(self) -> None:
        for ev in self.stops.values():
            ev.set()
        for t in self.tasks:
            t.cancel()

    # ---------------------------------------------------------------- bots

    def join(self, link: str, title: str = "", source: str = "manual", event_key: str | None = None) -> str:
        url = normalize_meet_url(link)
        if not url:
            raise ValueError("That doesn't look like a Google Meet link (expected meet.google.com/abc-defg-hij).")
        running = [m for m in self.db.all() if m["status"] in ACTIVE]
        if any(m["url"] == url for m in running):
            raise ValueError("A bot is already in that meeting.")
        if len(running) >= MAX_BOTS:
            raise ValueError(f"{MAX_BOTS} bots are already running. Stop one first.")
        title = safe_name(title or f"Meet {url.rsplit('/', 1)[1]}")
        folder = Path(self.s["output_dir"]).expanduser() / f"{datetime.now():%Y-%m-%d %H.%M} {title}"
        mid = self.db.add(url, title, source, event_key, str(folder))
        self.stops[mid] = asyncio.Event()
        asyncio.ensure_future(self._run(mid, url, folder))
        return mid

    async def _run(self, mid: str, url: str, folder: Path) -> None:
        try:
            res: BotResult = await self._bot(url, self.s, folder, lambda st: self.db.set(mid, status=st), self.stops[mid])
        except Exception as e:  # noqa: BLE001
            log.exception("bot crashed")
            res = BotResult("error", error=str(e)[:300])
        finally:
            self.stops.pop(mid, None)
        if res.outcome == "recorded":
            self.db.set(mid, status="processing", error="")
            self.queue.put_nowait(mid)
        else:
            self.db.set(mid, status="not_admitted" if res.outcome in ("not_admitted", "refused") else "failed",
                        error=res.error)

    # ---------------------------------------------------------------- extension recordings

    def add_external(self, title: str, url: str = "") -> str:
        """A recording made by the browser extension, streamed in while the meeting runs."""
        title = safe_name(title or "Recording")
        folder = Path(self.s["output_dir"]).expanduser() / f"{datetime.now():%Y-%m-%d %H.%M} {title}"
        folder.mkdir(parents=True, exist_ok=True)
        mid = self.db.add(normalize_meet_url(url) or url[:200], title, "extension", None, str(folder))
        self.db.set(mid, status="recording")
        return mid

    def append_external(self, mid: str, offset: int, data: bytes) -> int:
        """Append bytes at `offset`. Safe to retry: bytes Munshi already has are skipped.
        Returns the size Munshi now holds."""
        m = self.db.get(mid)
        if not m or m["source"] != "extension" or m["status"] != "recording":
            raise ValueError("That recording isn't accepting data any more.")
        path = Path(m["dir"]) / "recording.webm"
        size = path.stat().st_size if path.exists() else 0
        if offset > size:
            return size  # a gap: the extension resends from `size`
        skip = size - offset
        if skip < len(data):
            with path.open("ab") as f:
                f.write(data[skip:])
        return path.stat().st_size if path.exists() else 0

    def finish_external(self, mid: str, size: int) -> None:
        m = self.db.get(mid)
        if not m or m["source"] != "extension":
            raise ValueError("Unknown recording.")
        path = Path(m["dir"]) / "recording.webm"
        have = path.stat().st_size if path.exists() else 0
        if have != size:
            raise ValueError(f"Recording incomplete: Munshi has {have} bytes, expected {size}.")
        if size < 1000:
            self.db.set(mid, status="failed", error="Nothing was recorded.")
            return
        self.db.set(mid, status="processing", error="")
        self.queue.put_nowait(mid)

    def stop(self, mid: str) -> None:
        if mid in self.stops:
            self.stops[mid].set()

    def reprocess(self, mid: str) -> None:
        m = self.db.get(mid)
        if not m or not (Path(m["dir"]) / "recording.webm").exists():
            raise ValueError("No recording found for that meeting.")
        if m["status"] in ACTIVE | {"processing"}:
            raise ValueError("That meeting is still in progress.")
        self.db.set(mid, status="processing", error="")
        self.queue.put_nowait(mid)

    # ---------------------------------------------------------------- processing

    async def _processor(self) -> None:
        loop = asyncio.get_running_loop()
        while True:
            mid = await self.queue.get()
            try:
                await loop.run_in_executor(None, self._process, mid)
                self.db.set(mid, status="done", error="")
            except Exception as e:  # noqa: BLE001
                log.exception("processing failed")
                self.db.set(mid, status="failed", error=f"Processing failed: {str(e)[:250]}")

    def _process(self, mid: str) -> None:
        m = self.db.get(mid)
        folder = Path(m["dir"])
        cfg = core.Config.from_settings(self.s.data)
        if self._whisper[0] != (cfg.whisper_model, cfg.whisper_language):
            self._whisper = ((cfg.whisper_model, cfg.whisper_language), core.make_whisper(cfg))
        ok, why = core.llm_ok(cfg)
        if not ok:
            log.warning("Skipping clean-up and summary: %s", why)
        elif not core.is_local(cfg):
            log.info("Sending the transcript text to %s for clean-up and summary.", cfg.llm_provider)
        speakers = []
        sp = folder / "speakers.json"
        if sp.exists():
            speakers = json.loads(sp.read_text(encoding="utf-8"))
        meta = {"mr_meeting": m["url"].rsplit("/", 1)[-1],
                "mr_started": datetime.fromtimestamp(m["created"]).astimezone().isoformat(timespec="minutes")}
        core.process_file(folder / "recording.webm", m["title"], folder, cfg, self._whisper[1],
                          core.make_llm(cfg) if ok else None, meta=meta, speakers=speakers)

    # ---------------------------------------------------------------- calendar

    async def refresh_calendar(self, force: bool = False) -> None:
        url = self.s["ical_url"].strip()
        if not url:
            self.events, self.calendar_error = [], ""
            return
        fetched, cached_url, text = self._ics
        if force or cached_url != url or time.time() - fetched > 300:
            try:
                text = await asyncio.get_running_loop().run_in_executor(None, calendar_sync.fetch, url)
                self._ics = (time.time(), url, text)
                self.calendar_error = ""
            except Exception as e:  # noqa: BLE001
                self.calendar_error = f"Couldn't read the calendar: {str(e)[:150]}"
                return
        try:
            self.events = calendar_sync.upcoming(text)
        except Exception as e:  # noqa: BLE001
            self.calendar_error = f"Couldn't understand the calendar: {str(e)[:150]}"

    async def _calendar_loop(self) -> None:
        while True:
            try:
                await self.refresh_calendar()
                if self.s["auto_join"]:
                    now = datetime.now(timezone.utc)
                    for ev in self.events:
                        due = ev.start - timedelta(seconds=60) <= now < ev.end - timedelta(seconds=60)
                        if due and not self.db.has_event(ev.key):
                            try:
                                self.join(ev.url, ev.title, "calendar", ev.key)
                            except ValueError as e:
                                log.info("Not auto-joining %s: %s", ev.title, e)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                log.exception("calendar loop")
            await asyncio.sleep(30)
