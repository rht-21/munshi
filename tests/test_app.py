"""Calendar parsing, speaker labelling, the processing pipeline (Whisper/Ollama mocked) and the local API."""
import asyncio
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from aiohttp.test_utils import TestClient, TestServer

from munshi import calendar_sync, core
from munshi.bot import BotResult
from munshi.config import DB, Settings
from munshi.manager import Manager
from munshi.server import make_app

NOW = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)
ICS = """BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:one@x
DTSTART:20261201T093000Z
DTEND:20261201T100000Z
SUMMARY:Design review
X-GOOGLE-CONFERENCE:https://meet.google.com/abc-defg-hij
END:VEVENT
BEGIN:VEVENT
UID:daily@x
DTSTART:20261125T110000Z
DTEND:20261125T111500Z
RRULE:FREQ=DAILY
SUMMARY:Standup
DESCRIPTION:Join with Google Meet: https://meet.google.com/xyz-abcd-efg\\nthanks
END:VEVENT
BEGIN:VEVENT
UID:nolink@x
DTSTART:20261201T120000Z
DTEND:20261201T130000Z
SUMMARY:Lunch
END:VEVENT
BEGIN:VEVENT
UID:allday@x
DTSTART;VALUE=DATE:20261201
SUMMARY:Holiday https://meet.google.com/aaa-bbbb-ccc
END:VEVENT
BEGIN:VEVENT
UID:past@x
DTSTART:20261201T070000Z
DTEND:20261201T080000Z
SUMMARY:Already over
LOCATION:https://meet.google.com/old-meet-ing
END:VEVENT
END:VCALENDAR
"""


def test_calendar_finds_meet_links_and_recurrences():
    evs = calendar_sync.upcoming(ICS, NOW)
    assert [(e.title, e.url.rsplit("/", 1)[1]) for e in evs] == [
        ("Design review", "abc-defg-hij"), ("Standup", "xyz-abcd-efg")]
    assert evs[1].start == datetime(2026, 12, 1, 11, 0, tzinfo=timezone.utc)
    assert len({e.key for e in calendar_sync.upcoming(ICS, NOW, hours=72)}) == 4  # each daily standup has its own key


def test_speakers_are_assigned_and_not_merged_across_people():
    segs = [core.Segment(0, 2, "hello there"), core.Segment(2.2, 4, "how are you"),
            core.Segment(4.3, 6, "fine thanks"), core.Segment(30, 32, "anyone?")]
    core.assign_speakers(segs, [{"t": 0.5, "name": "Asha"}, {"t": 3, "name": "Asha"}, {"t": 5, "name": "Vikram"}])
    assert [s.speaker for s in segs] == ["Asha", "Asha", "Vikram", ""]
    lines = core.merge_into_lines(segs)
    assert [(l.speaker, l.text) for l in lines][:2] == [("Asha", "hello there how are you"), ("Vikram", "fine thanks")]


@pytest.fixture
def recording(tmp_path):
    out = tmp_path / "recording.webm"
    subprocess.run([core.FFMPEG, "-nostdin", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=300",
                    "-t", "6", "-c:a", "libopus", str(out)], check=True)
    return out


def fake_transcribe(_wav):
    return [core.Segment(0, 2, "um so the budget is due friday"), core.Segment(2.5, 5, "i will send the deck")], "en"


def test_pipeline_with_and_without_ollama(recording, tmp_path):
    cfg = core.Config()
    speakers = [{"t": 1, "name": "Asha"}, {"t": 3, "name": "Vikram"}]

    def llm(system, user):
        if "transcript editor" in system:
            return user.split("Transcript lines to clean:\n")[1].replace("um so the", "The").replace("i will", "I will")
        return "## TL;DR\nBudget due Friday."

    res = core.process_file(recording, "Demo", tmp_path / "a", cfg, fake_transcribe, llm, speakers=speakers)
    t = res.transcript_md.read_text()
    assert "**[00:00:00] Asha: **The budget is due friday" in t and "Vikram: **I will send the deck" in t
    assert "Budget due Friday." in res.summary_md.read_text()

    res = core.process_file(recording, "Demo", tmp_path / "b", cfg, fake_transcribe, None, speakers=speakers)
    assert "um so the budget" in res.transcript_md.read_text()  # raw text kept
    assert "language model wasn't available" in res.summary_md.read_text()


@pytest.fixture
async def client(tmp_path, recording, monkeypatch):
    settings = Settings(tmp_path / "settings.json")
    settings.update({"output_dir": str(tmp_path / "out")})
    calls = []

    async def fake_bot(url, s, out_dir, on_status, stop):
        calls.append(url)
        on_status("recording")
        await asyncio.wait_for(stop.wait(), 5)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "recording.webm").write_bytes(recording.read_bytes())
        return BotResult("recorded", recording=out_dir / "recording.webm")

    monkeypatch.setattr(core, "make_whisper", lambda cfg: fake_transcribe)
    monkeypatch.setattr(core, "ollama_ok", lambda cfg: (False, "Ollama isn't running"))
    manager = Manager(settings, DB(tmp_path / "m.db"), bot=fake_bot)
    app = make_app(manager, 8765)
    c = TestClient(TestServer(app, port=8765))
    await c.start_server()
    c.calls, c.manager = calls, manager
    yield c
    await c.close()


H = {"X-Munshi": "1"}


async def test_api_full_flow(client):
    r = await client.post("/api/join", json={"url": "not a link"}, headers=H)
    assert r.status == 400 and "Google Meet link" in (await r.json())["error"]
    r = await client.post("/api/join", json={"url": "meet.google.com/abc-defg-hij"}, headers=H)
    mid = (await r.json())["id"]
    await asyncio.sleep(0.2)
    r = await client.post("/api/join", json={"url": "https://meet.google.com/abc-defg-hij"}, headers=H)
    assert r.status == 400  # already in that meeting
    assert (await (await client.delete(f"/api/meetings/{mid}", headers=H)).json())["error"]  # can't delete while live
    await client.post(f"/api/meetings/{mid}/stop", headers=H)
    for _ in range(100):
        m = (await (await client.get("/api/state")).json())["meetings"][0]
        if m["status"] == "done":
            break
        await asyncio.sleep(0.1)
    assert m["status"] == "done" and set(m["files"]) == {"summary", "transcript", "srt", "recording"}, m
    assert "budget" in await (await client.get(f"/files/{mid}/transcript")).text()
    assert (await client.get(f"/files/{mid}/nope")).status == 404
    folder = Path(m["dir"])
    assert (await client.delete(f"/api/meetings/{mid}", headers=H)).status == 200
    assert not folder.exists()


async def test_api_blocks_other_sites(client):
    assert (await client.post("/api/join", json={"url": "meet.google.com/abc-defg-hij"})).status == 403  # no header
    assert (await client.get("/api/state", headers={"Host": "evil.example"})).status == 403  # DNS rebinding
    assert client.calls == []


async def test_calendar_auto_join_once(client, monkeypatch):
    soon = datetime.now(timezone.utc) + timedelta(seconds=30)
    ev = calendar_sync.Event("uid|1", "Standup", soon, soon + timedelta(minutes=15), "https://meet.google.com/xyz-abcd-efg")
    monkeypatch.setattr(calendar_sync, "fetch", lambda url: "ics")
    monkeypatch.setattr(calendar_sync, "upcoming", lambda text: [ev])
    client.manager.s.update({"ical_url": "https://calendar.google.com/x.ics", "auto_join": True})
    for t in client.manager.tasks:
        t.cancel()
    loop = asyncio.ensure_future(client.manager._calendar_loop())
    await asyncio.sleep(0.3)
    loop.cancel()
    await client.manager.refresh_calendar()
    assert client.calls == ["https://meet.google.com/xyz-abcd-efg"]
    m = client.manager.db.all()[0]
    assert m["source"] == "calendar" and m["title"] == "Standup"
    client.manager.stop(m["id"])


async def test_cli_join_prints_status_and_summary(tmp_path, recording, monkeypatch, capsys):
    from munshi import cli, manager as manager_mod

    async def fake_bot(url, s, out_dir, on_status, stop):
        for st in ("joining", "lobby", "recording"):
            on_status(st)
            await asyncio.sleep(0.6)
        out_dir.mkdir(parents=True, exist_ok=True)
        (out_dir / "recording.webm").write_bytes(recording.read_bytes())
        return BotResult("recorded", recording=out_dir / "recording.webm")

    monkeypatch.setattr(manager_mod, "run_bot", fake_bot)
    monkeypatch.setattr(manager_mod.Manager.__init__, "__defaults__", (fake_bot,))
    monkeypatch.setattr(core, "make_whisper", lambda cfg: fake_transcribe)
    monkeypatch.setattr(core, "ollama_ok", lambda cfg: (False, "Ollama isn't running"))
    monkeypatch.setattr(cli, "DB", lambda: DB(tmp_path / "cli.db"))
    s = Settings(tmp_path / "s.json")
    s.update({"output_dir": str(tmp_path / "out")})
    assert await cli._join(s, "meet.google.com/abc-defg-hij", "Weekly sync") == 0
    out = capsys.readouterr().out
    for line in ("Joining", "Admit", "Recording", "Done.", "Weekly sync", "Files:"):
        assert line in out, out
    assert await cli._join(s, "nonsense", "") == 1
    assert "doesn't look like a Google Meet link" in capsys.readouterr().out


async def test_extension_recording_flow(client, recording):
    data = recording.read_bytes()
    r = await client.get("/api/ping", headers=H)
    assert (await r.json())["app"] == "munshi"
    assert (await client.post("/api/recordings", json={"title": "x"})).status == 403  # header required
    mid = (await (await client.post("/api/recordings", json={"title": "Weekly sync", "url": "https://meet.google.com/abc-defg-hij"}, headers=H)).json())["id"]

    async def send(offset, chunk):
        r = await client.post(f"/api/recordings/{mid}/data", data=chunk, headers={**H, "X-Offset": str(offset)})
        return r.status, (await r.json()).get("size")

    half = len(data) // 2
    assert await send(0, data[:half]) == (200, half)
    assert await send(0, data[:half]) == (200, half)                 # retry of the same chunk: no duplicate
    assert await send(half - 10, data[half - 10:half + 50]) == (200, half + 50)  # overlapping resend
    assert await send(half + 500, data[half + 500:]) == (409, half + 50)          # gap: told where to resume
    assert await send(half + 50, data[half + 50:]) == (200, len(data))
    r = await client.post(f"/api/recordings/{mid}/finish", json={"size": len(data) + 1}, headers=H)
    assert r.status == 400  # size mismatch is caught
    assert (await client.post(f"/api/recordings/{mid}/finish", json={"size": len(data)}, headers=H)).status == 200
    for _ in range(100):
        m = (await (await client.get("/api/state")).json())["meetings"][0]
        if m["status"] == "done":
            break
        await asyncio.sleep(0.1)
    assert m["status"] == "done" and m["source"] == "extension" and m["title"] == "Weekly sync", m
    assert (Path(m["dir"]) / "recording.webm").read_bytes() == data
    assert (await send(0, b"late")) [0] == 400  # finished recordings don't accept more data


def test_cli_reprocess(tmp_path, recording, monkeypatch, capsys):
    from munshi import cli

    monkeypatch.setattr(core, "make_whisper", lambda cfg: fake_transcribe)
    monkeypatch.setattr(core, "ollama_ok", lambda cfg: (False, "Ollama isn't running"))
    db = DB(tmp_path / "r.db")
    monkeypatch.setattr(cli, "DB", lambda: db)
    monkeypatch.setattr(cli, "Settings", lambda: Settings(tmp_path / "s.json"))
    folder = tmp_path / "meeting"
    folder.mkdir()
    (folder / "recording.webm").write_bytes(recording.read_bytes())
    mid = db.add("https://meet.google.com/abc-defg-hij", "Failed one", "extension", None, str(folder))
    db.set(mid, status="failed", error="Processing failed: old error")
    args = type("A", (), {"which": "1"})()
    assert cli.cmd_reprocess(args) == 0
    out = capsys.readouterr().out
    assert "Processing “Failed one”" in out and "# Failed one" in out
    assert db.get(mid)["status"] == "done" and db.get(mid)["error"] == ""


def test_load_wav(tmp_path, recording):
    wav = tmp_path / "a.wav"
    core.extract_audio(recording, wav)
    arr = core.load_wav(wav)
    assert str(arr.dtype) == "float32" and 90_000 < len(arr) < 100_000 and 0 < abs(arr).max() <= 1


async def test_cloud_provider(tmp_path, recording, monkeypatch):
    """Groq/Gemini-style API: key checks, model check, rate-limit retry, and a full run."""
    from aiohttp import web

    seen = {"chat": 0, "auth": set()}

    async def models(request):
        seen["auth"].add(request.headers.get("Authorization"))
        if request.headers.get("Authorization") != "Bearer good-key":
            return web.json_response({"error": {"message": "bad key"}}, status=401)
        return web.json_response({"data": [{"id": "models/fast-1"}, {"id": "big-2"}]})

    async def chat(request):
        seen["chat"] += 1
        body = await request.json()
        assert body["model"] == "fast-1" and request.headers["Authorization"] == "Bearer good-key"
        if seen["chat"] == 1:
            return web.json_response({"error": {"message": "slow down"}}, status=429, headers={"Retry-After": "0"})
        system = body["messages"][0]["content"]
        text = body["messages"][1]["content"].split("Transcript lines to clean:\n")[-1] if "transcript editor" in system else "## TL;DR\nCloud summary."
        return web.json_response({"choices": [{"message": {"content": text}}]})

    app = web.Application()
    app.add_routes([web.get("/v1/models", models), web.post("/v1/chat/completions", chat)])
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    base = f"http://127.0.0.1:{site._server.sockets[0].getsockname()[1]}/v1"
    # a local server (oMLX-style): no key needed, model must be chosen, labelled as local
    local = core.Config(llm_provider="omlx", cloud_base_url=base)
    monkeypatch.delenv("OMLX_API_KEY", raising=False)
    assert core.is_local(local) and not core.is_local(core.Config(llm_provider="groq"))
    ok, why = await asyncio.get_running_loop().run_in_executor(None, core.llm_ok, local)
    assert not ok and "wants an API key" in why  # this fake server requires one; oMLX's is optional
    down = core.Config(llm_provider="omlx", cloud_base_url="http://127.0.0.1:9/v1")
    assert "Is it running?" in core.llm_ok(down)[1]
    keyed = core.Config(llm_provider="omlx", cloud_base_url=base, cloud_api_key="good-key")
    ok, why = await asyncio.get_running_loop().run_in_executor(None, core.llm_ok, keyed)
    assert not ok and "choose a model" in why and "fast-1" in why
    assert "oMLX `fast-1` (on this computer)" == core.llm_name(core.Config(llm_provider="omlx", cloud_model="fast-1"))
    monkeypatch.setitem(core.PROVIDERS["groq"], "base", base)
    monkeypatch.delenv("GROQ_API_KEY", raising=False)
    loop = asyncio.get_running_loop()
    check = lambda **kw: loop.run_in_executor(None, core.llm_ok, core.Config(llm_provider="groq", **kw))  # noqa: E731
    try:
        ok, why = await check()
        assert not ok and "no API key" in why and "console.groq.com" in why
        ok, why = await check(cloud_api_key="wrong")
        assert not ok and "rejected the API key" in why
        ok, why = await check(cloud_api_key="good-key")
        assert not ok and "no model 'llama-3.3-70b-versatile'" in why and "fast-1" in why
        cfg = core.Config(llm_provider="groq", cloud_api_key="good-key", cloud_model="fast-1")
        assert await loop.run_in_executor(None, core.llm_ok, cfg) == (True, "ok")
        monkeypatch.setenv("GROQ_API_KEY", "good-key")  # key from the environment works too
        assert (await check(cloud_model="fast-1"))[0]
        res = await loop.run_in_executor(None, lambda: core.process_file(
            recording, "Cloud", tmp_path / "c", cfg, fake_transcribe, core.make_llm(cfg)))
        summary = res.summary_md.read_text()
        assert "Cloud summary." in summary and "Groq `fast-1`" in summary
        assert seen["chat"] >= 3  # one 429, then clean-up and summary
        assert "good-key" not in summary
    finally:
        await runner.cleanup()


def test_api_key_is_never_shown(tmp_path, capsys, monkeypatch):
    from munshi import cli

    s = Settings(tmp_path / "s.json")
    s.update({"cloud_api_key": "gsk_secret123", "ical_url": "https://calendar.google.com/secret.ics"})
    assert s.public()["cloud_api_key"] == "" and s.public()["cloud_key_set"] is True
    assert oct((tmp_path / "s.json").stat().st_mode)[-3:] == "600"
    monkeypatch.setattr(cli, "Settings", lambda: Settings(tmp_path / "s.json"))
    cli.cmd_config(type("A", (), {"key": None, "value": None})())
    cli.cmd_config(type("A", (), {"key": "cloud_api_key", "value": None})())
    out = capsys.readouterr().out
    assert "gsk_secret123" not in out and "secret.ics" not in out and "(set)" in out
