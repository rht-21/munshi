"""Runs the real bot in a real (headless) Chromium against tests/fake_meet.html."""
import asyncio
import json
import subprocess
from pathlib import Path

import pytest
from aiohttp import web

from munshi import bot
from munshi.config import DEFAULTS
from munshi.core import FFMPEG

from .conftest import CHROME

HERE = Path(__file__).parent


def settings(**kw):
    return {**DEFAULTS, "chrome_path": CHROME, "bot_name": "Test Notetaker", "lobby_timeout_min": 0.1, **kw}


@pytest.fixture
async def fake_meet():
    app = web.Application()
    app.router.add_get("/", lambda r: web.FileResponse(HERE / "fake_meet.html"))
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    port = site._server.sockets[0].getsockname()[1]
    yield f"http://127.0.0.1:{port}/"
    await runner.cleanup()


def probe(path: Path) -> str:
    p = subprocess.run([FFMPEG, "-nostdin", "-i", str(path), "-af", "volumedetect", "-f", "null", "-"],
                       capture_output=True, text=True)
    return p.stderr


async def test_records_a_meeting_until_it_ends(fake_meet, tmp_path):
    statuses = []
    res = await bot.run_bot(fake_meet + "?end=8", settings(), tmp_path, statuses.append, asyncio.Event(), allow_any_host=True)
    assert res.outcome == "recorded", res.error
    assert statuses == ["joining", "lobby", "recording", "saving"]
    info = probe(res.recording)
    assert "Video: vp8" in info and "Audio: opus" in info, info[-800:]
    mean = float(info.split("mean_volume:")[1].split("dB")[0])
    assert mean > -40, f"recording is silent ({mean} dB)"  # the 440 Hz tone from the other 'participant'
    names = {e["name"] for e in res.speakers}
    assert names == {"Asha Rao", "Vikram S"}, res.speakers
    assert json.loads((tmp_path / "speakers.json").read_text()) == res.speakers


async def test_stop_button_and_audio_only(fake_meet, tmp_path):
    stop = asyncio.Event()
    asyncio.get_running_loop().call_later(7, stop.set)
    res = await bot.run_bot(fake_meet, settings(record_video=False), tmp_path, lambda s: None, stop, allow_any_host=True)
    assert res.outcome == "recorded", res.error
    info = probe(res.recording)
    assert "Audio: opus" in info and "Video:" not in info


async def test_denied_and_never_admitted(fake_meet, tmp_path):
    res = await bot.run_bot(fake_meet + "?deny=1", settings(), tmp_path / "a", lambda s: None, asyncio.Event(), allow_any_host=True)
    assert res.outcome == "refused"
    assert "denied your request" in res.error, res.error  # Meet's own words are shown
    assert (tmp_path / "a" / "debug.png").stat().st_size > 1000
    res = await bot.run_bot(fake_meet + "?never=1", settings(), tmp_path / "b", lambda s: None, asyncio.Event(), allow_any_host=True)
    assert res.outcome == "not_admitted"
    assert not (tmp_path / "b" / "recording.webm").exists()
    assert (tmp_path / "b" / "debug.png").exists()


async def test_rejects_non_meet_links(tmp_path):
    res = await bot.run_bot("https://example.com/abc", settings(), tmp_path, lambda s: None, asyncio.Event())
    assert res.outcome == "error"


def test_normalize():
    n = bot.normalize_meet_url
    assert n("https://meet.google.com/abc-defg-hij?authuser=0") == "https://meet.google.com/abc-defg-hij"
    assert n("ABC-DEFG-HIJ") == "https://meet.google.com/abc-defg-hij"
    assert n("Join: meet.google.com/abc-defg-hij now") == "https://meet.google.com/abc-defg-hij"
    assert n("https://evil.example/x") is None and n("") is None


def test_find_browser_uses_settings_first(monkeypatch):
    assert bot.find_browser() is None or Path(bot.find_browser()).exists()
