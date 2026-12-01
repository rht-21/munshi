"""The meeting bot: a real Chromium window that joins a Google Meet as a guest and records it.

Google has no free public API for this, so the bot drives Meet's web page. When Google
changes the page, the things most likely to need updating are in SEL below.
"""
from __future__ import annotations

import asyncio
import base64
import dataclasses
import json
import logging
import os
import re
import time
import wave
from pathlib import Path
from typing import Callable

from .config import DATA_DIR
from .core import FFMPEG

log = logging.getLogger("munshi.bot")

CODE_RE = re.compile(r"(?:meet\.google\.com/)?\b([a-z]{3}-[a-z]{4}-[a-z]{3})\b", re.I)

# ---- everything that depends on Meet's page layout lives here ----
SEL = {
    "name_input": 'input[aria-label="Your name"], input[placeholder="Your name"], input[type="text"]',
    "join_button": re.compile(r"^\s*(Ask to join|Join now|Join anyway)\s*$", re.I),
    "dismiss_button": re.compile(r"^\s*(Got it|Dismiss|No thanks|Continue without microphone and camera)\s*$", re.I),
    "mic_off": '[aria-label*="Turn off microphone" i]',
    "cam_off": '[aria-label*="Turn off camera" i]',
    "leave_button": '[aria-label*="Leave call" i]',
    "participant": "[data-participant-id]",
    "chat_button": '[aria-label*="Chat with everyone" i]',
    "chat_input": 'textarea[aria-label*="Send a message" i], textarea',
    "refused_text": re.compile(
        r"(You can't join this video call|denied your request|No one responded to your request|"
        r"not allowed to join|Check your meeting code)", re.I),
    "ended_text": re.compile(
        r"(You've been removed|You left the meeting|The meeting has ended|removed you from the meeting|"
        r"call ended|Return to home screen)", re.I),
}


def normalize_meet_url(text: str) -> str | None:
    """Accepts a full Meet link or a bare code; returns a clean https://meet.google.com/xxx-xxxx-xxx."""
    m = CODE_RE.search(text or "")
    return f"https://meet.google.com/{m.group(1).lower()}" if m else None


@dataclasses.dataclass
class BotResult:
    outcome: str                      # recorded | not_admitted | refused | error
    recording: Path | None = None
    speakers: list[dict] = dataclasses.field(default_factory=list)
    started_at: float | None = None
    error: str = ""


def _silent_wav() -> Path:
    """A silent file used as the bot's 'microphone', so it can never make noise in the call."""
    path = DATA_DIR / "silence.wav"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(48000)
            w.writeframes(b"\x00\x00" * 48000 * 5)
    return path


class ScreenRecorder:
    """Records the page as video: Chrome screencast frames -> ffmpeg, at a steady frame rate."""

    def __init__(self, page, out: Path, fps: int):
        self.page, self.out, self.fps = page, out, max(1, min(int(fps), 15))
        self.latest: bytes | None = None
        self.proc = None
        self.task = None
        self.cdp = None

    async def start(self) -> None:
        self.cdp = await self.page.context.new_cdp_session(self.page)

        def on_frame(ev):
            self.latest = base64.b64decode(ev["data"])
            asyncio.ensure_future(self._ack(ev["sessionId"]))

        self.cdp.on("Page.screencastFrame", on_frame)
        await self.cdp.send("Page.startScreencast",
                            {"format": "jpeg", "quality": 70, "maxWidth": 1280, "maxHeight": 720, "everyNthFrame": 1})
        for _ in range(50):  # wait for the first frame
            if self.latest:
                break
            await asyncio.sleep(0.1)
        self.proc = await asyncio.create_subprocess_exec(
            FFMPEG, "-nostdin", "-y", "-loglevel", "error",
            "-f", "image2pipe", "-framerate", str(self.fps), "-c:v", "mjpeg", "-i", "-",
            "-c:v", "libvpx", "-b:v", "700k", "-deadline", "realtime", "-cpu-used", "8",
            "-pix_fmt", "yuv420p", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", str(self.out),
            stdin=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        self.task = asyncio.ensure_future(self._pump())

    async def _ack(self, session_id) -> None:
        try:
            await self.cdp.send("Page.screencastFrameAck", {"sessionId": session_id})
        except Exception:  # noqa: BLE001 – page is closing
            pass

    async def _pump(self) -> None:
        start = time.monotonic()
        n = 0
        try:
            while True:
                if self.latest:
                    self.proc.stdin.write(self.latest)
                    await self.proc.stdin.drain()
                n += 1
                await asyncio.sleep(max(0, start + n / self.fps - time.monotonic()))
        except (asyncio.CancelledError, BrokenPipeError, ConnectionResetError):
            pass

    async def stop(self) -> None:
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        try:
            await self.cdp.send("Page.stopScreencast")
        except Exception:  # noqa: BLE001
            pass
        if self.proc:
            try:
                self.proc.stdin.close()
            except Exception:  # noqa: BLE001
                pass
            try:
                await asyncio.wait_for(self.proc.wait(), 30)
            except asyncio.TimeoutError:
                self.proc.kill()


async def _click_if_there(locator, timeout=1500) -> bool:
    try:
        await locator.first.click(timeout=timeout)
        return True
    except Exception:  # noqa: BLE001
        return False


async def _page_text(page) -> str:
    try:
        return await page.evaluate("document.body ? document.body.innerText.slice(0, 20000) : ''")
    except Exception:  # noqa: BLE001
        return ""


def _quote(regex: re.Pattern, text: str) -> str | None:
    """The line of the page that matched, so errors show Meet's own words."""
    m = regex.search(text)
    if not m:
        return None
    start = text.rfind("\n", 0, m.start()) + 1
    end = text.find("\n", m.end())
    return text[start:end if end != -1 else None].strip()[:200]


async def _save_debug(page, out_dir: Path) -> None:
    """Keep a screenshot and the page text of what the bot saw, for troubleshooting."""
    try:
        await page.screenshot(path=str(out_dir / "debug.png"))
        (out_dir / "debug.txt").write_text(await _page_text(page), encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass


BROWSERS = {
    "darwin": [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "~/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "~/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    ],
    "win32": [
        r"%PROGRAMFILES%\Google\Chrome\Application\chrome.exe",
        r"%PROGRAMFILES(X86)%\Google\Chrome\Application\chrome.exe",
        r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe",
        r"%PROGRAMFILES%\BraveSoftware\Brave-Browser\Application\brave.exe",
        r"%LOCALAPPDATA%\BraveSoftware\Brave-Browser\Application\brave.exe",
        r"%PROGRAMFILES(X86)%\Microsoft\Edge\Application\msedge.exe",
        r"%PROGRAMFILES%\Microsoft\Edge\Application\msedge.exe",
    ],
    "linux": ["google-chrome", "google-chrome-stable", "brave-browser", "microsoft-edge", "chromium", "chromium-browser"],
}


def find_browser() -> str | None:
    """An installed Chromium-family browser (Chrome, Brave, Edge, Chromium), if any.
    Meet is more likely to accept these than Playwright's bundled test browser."""
    import shutil
    import sys

    plat = "darwin" if sys.platform == "darwin" else "win32" if sys.platform.startswith("win") else "linux"
    for cand in BROWSERS[plat]:
        if plat == "linux":
            hit = shutil.which(cand)
            if hit:
                return hit
            continue
        path = Path(os.path.expandvars(os.path.expanduser(cand)))
        if path.is_file():
            return str(path)
    return None


async def _launch(p, s, args: list[str], headless: bool):
    """Use the browser chosen in Settings, else an installed Chrome/Brave/Edge, else the bundled Chromium."""
    common = dict(headless=headless, args=args)
    path = s["chrome_path"].strip() or find_browser()
    if path:
        try:
            log.info("Bot is using the browser at %s", path)
            return await p.chromium.launch(executable_path=path, **common)
        except Exception as e:  # noqa: BLE001
            log.warning("Couldn't start %s (%s); using the bundled Chromium.", path, e)
    else:
        log.info("No Chrome, Brave or Edge found; using the bundled Chromium.")
    return await p.chromium.launch(**common)


async def _mux(video: Path, audio: Path, out: Path) -> None:
    proc = await asyncio.create_subprocess_exec(
        FFMPEG, "-nostdin", "-y", "-loglevel", "error", "-i", str(video), "-i", str(audio),
        "-map", "0:v", "-map", "1:a", "-c", "copy", str(out),
        stderr=asyncio.subprocess.PIPE,
    )
    _, err = await proc.communicate()
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg could not combine audio and video: {err.decode(errors='ignore')[-300:]}")


async def run_bot(url: str, s, out_dir: Path, on_status: Callable[[str], None], stop: asyncio.Event,
                  allow_any_host: bool = False) -> BotResult:
    """Join `url`, record until the meeting ends (or `stop` is set), and return the recording."""
    from playwright.async_api import async_playwright

    if not allow_any_host:
        url = normalize_meet_url(url)
        if not url:
            return BotResult("error", error="That doesn't look like a Google Meet link.")

    out_dir.mkdir(parents=True, exist_ok=True)
    audio_path, video_path, final_path = out_dir / "audio.webm", out_dir / "video.webm", out_dir / "recording.webm"
    speakers: list[dict] = []
    state = {"t0": None}
    headless = os.environ.get("MUNSHI_HEADLESS") == "1"  # tests only: Google blocks headless browsers

    args = [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        f"--use-file-for-fake-audio-capture={_silent_wav()}",
        "--autoplay-policy=no-user-gesture-required",
        "--disable-backgrounding-occluded-windows",
        "--disable-renderer-backgrounding",
        "--disable-background-timer-throttling",
        "--window-size=1280,800",
    ]
    if os.environ.get("MUNSHI_NO_SANDBOX") == "1":
        args.append("--no-sandbox")

    async with async_playwright() as p:
        browser = await _launch(p, s, args, headless)
        screen = None
        page = None
        audio_file = audio_path.open("wb")
        try:
            context = await browser.new_context(viewport={"width": 1280, "height": 720}, locale="en-US")
            await context.add_init_script(path=str(Path(__file__).with_name("inject.js")))

            def on_chunk(_src, b64: str):
                audio_file.write(base64.b64decode(b64))

            def on_event(_src, raw: str):
                ev = json.loads(raw)
                if ev.get("type") == "speaker" and state["t0"] is not None:
                    speakers.append({"t": round(time.time() - state["t0"], 2), "name": ev["name"]})

            await context.expose_binding("__mrChunk", on_chunk)
            await context.expose_binding("__mrEvent", on_event)
            page = await context.new_page()

            # ---- pre-join screen ----
            on_status("joining")
            await page.goto(url, wait_until="domcontentloaded", timeout=60_000)
            deadline = time.time() + 60
            joined_click = False
            while time.time() < deadline and not joined_click:
                said = _quote(SEL["refused_text"], await _page_text(page))
                if said:
                    await _save_debug(page, out_dir)
                    return BotResult("refused", error=f"Meet wouldn't let the bot in: “{said}”")
                await _click_if_there(page.get_by_role("button", name=SEL["dismiss_button"]), 300)
                name = page.locator(SEL["name_input"]).first
                if await name.count() and await name.is_visible():
                    await name.fill(s["bot_name"])
                    await _click_if_there(page.locator(SEL["mic_off"]), 500)
                    await _click_if_there(page.locator(SEL["cam_off"]), 500)
                    joined_click = await _click_if_there(page.get_by_role("button", name=SEL["join_button"]), 3000)
                if not joined_click:
                    await asyncio.sleep(1)
            if not joined_click:
                await _save_debug(page, out_dir)
                return BotResult("error", error="Couldn't find Meet's join button. Meet's page may have changed; see README → Troubleshooting.")

            # ---- lobby: wait for the host to admit the bot ----
            on_status("lobby")
            deadline = time.time() + float(s["lobby_timeout_min"]) * 60
            leave = page.locator(SEL["leave_button"]).first
            while True:
                if await leave.count() and await leave.is_visible():
                    break
                if stop.is_set():
                    return BotResult("not_admitted", error="Stopped while waiting to be let in.")
                said = _quote(SEL["refused_text"], await _page_text(page))
                if said:
                    await _save_debug(page, out_dir)
                    return BotResult("refused", error=f"Meet wouldn't let the bot in: “{said}”")
                if time.time() > deadline:
                    await _save_debug(page, out_dir)
                    return BotResult("not_admitted", error="Nobody let the bot in before the waiting time ran out.")
                await asyncio.sleep(1)

            # ---- in the call: record ----
            await page.evaluate("window.__mr.start()")
            state["t0"] = time.time()
            if s["record_video"]:
                try:
                    screen = ScreenRecorder(page, video_path, s["video_fps"])
                    await screen.start()
                except Exception as e:  # noqa: BLE001 – keep the audio even if video fails
                    log.warning("Video capture failed, recording audio only: %s", e)
                    screen = None
            on_status("recording")
            await _click_if_there(page.get_by_role("button", name=SEL["dismiss_button"]), 500)
            try:
                await page.keyboard.press("c")  # Meet's shortcut for captions (used to learn who is speaking)
            except Exception:  # noqa: BLE001
                pass
            if s["announce"] and s["announce_text"].strip():
                try:
                    if await _click_if_there(page.locator(SEL["chat_button"]), 2000):
                        box = page.locator(SEL["chat_input"]).first
                        await box.fill(s["announce_text"].strip(), timeout=3000)
                        await box.press("Enter")
                        await _click_if_there(page.locator(SEL["chat_button"]), 1000)
                except Exception:  # noqa: BLE001
                    log.info("Could not post the chat announcement.")

            seen_others = False
            alone_since = None
            hard_stop = state["t0"] + float(s["max_minutes"]) * 60
            while not stop.is_set() and time.time() < hard_stop:
                await asyncio.sleep(2)
                if page.is_closed():
                    break
                try:
                    in_call = await leave.count() and await leave.is_visible()
                except Exception:  # noqa: BLE001
                    break
                if not in_call or SEL["ended_text"].search(await _page_text(page)):
                    break
                try:
                    count = await page.locator(SEL["participant"]).count()
                except Exception:  # noqa: BLE001
                    count = 0
                if count >= 2:
                    seen_others, alone_since = True, None
                elif seen_others and count <= 1:
                    alone_since = alone_since or time.time()
                    if time.time() - alone_since > float(s["alone_timeout_min"]) * 60:
                        break

            # ---- wrap up ----
            on_status("saving")
            try:
                await asyncio.wait_for(page.evaluate("window.__mr.stop()"), 20)
            except Exception:  # noqa: BLE001
                pass
            if screen:
                await screen.stop()
            await _click_if_there(leave, 1500)
        except Exception as e:  # noqa: BLE001
            log.exception("Bot failed")
            if page is not None:
                await _save_debug(page, out_dir)
            if state["t0"] is None:
                return BotResult("error", error=str(e)[:300])
        finally:
            audio_file.close()
            if screen and screen.task and not screen.task.done():
                await screen.stop()
            await browser.close()

    if not audio_path.exists() or audio_path.stat().st_size < 1000:
        return BotResult("error", error="Nothing was recorded.", started_at=state["t0"])
    if video_path.exists() and video_path.stat().st_size > 1000:
        try:
            await _mux(video_path, audio_path, final_path)
            video_path.unlink()
            audio_path.unlink()
        except RuntimeError as e:
            log.warning("%s – keeping audio only", e)
            audio_path.replace(final_path)
    else:
        audio_path.replace(final_path)
    (out_dir / "speakers.json").write_text(json.dumps(speakers, ensure_ascii=False), encoding="utf-8")
    return BotResult("recorded", recording=final_path, speakers=speakers, started_at=state["t0"])
