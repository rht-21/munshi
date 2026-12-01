"""Settings (a JSON file) and a tiny SQLite store for meetings."""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import uuid
from pathlib import Path

DATA_DIR = Path(os.environ.get("MUNSHI_HOME", Path.home() / ".munshi"))

DEFAULTS = {
    "bot_name": "Munshi (notetaker)",
    "output_dir": str(Path.home() / "Munshi Notes"),
    "record_video": True,
    "video_fps": 5,
    "announce": True,
    "announce_text": "Hi, I am Munshi, a notetaker bot. I am recording this meeting to make notes.",
    "lobby_timeout_min": 10,
    "alone_timeout_min": 3,
    "max_minutes": 240,
    "chrome_path": "",
    # calendar
    "auto_join": False,
    "ical_url": "",
    # local AI
    "whisper_model": "small",
    "whisper_language": "",
    "llm_provider": "ollama",   # on this computer: ollama | omlx.  cloud: groq | gemini.  either: custom
    "cloud_model": "",          # empty = the provider's default
    "cloud_api_key": "",
    "cloud_base_url": "",       # only for llm_provider = custom (any OpenAI-compatible API)
    "ollama_url": "http://localhost:11434",
    "ollama_model": "llama3.1:8b",
    "ollama_num_ctx": 8192,
    "clean_transcript": True,
    "glossary": "",
    "summary_language": "the same language as the transcript",
}


class Settings:
    def __init__(self, path: Path | None = None):
        self.path = path or DATA_DIR / "settings.json"
        self.data = dict(DEFAULTS)
        if self.path.exists():
            try:
                self.data.update(json.loads(self.path.read_text(encoding="utf-8")))
            except ValueError:
                pass

    def update(self, patch: dict) -> None:
        for k, v in patch.items():
            if k not in DEFAULTS:
                continue
            kind = type(DEFAULTS[k])
            try:
                self.data[k] = bool(v) if kind is bool else kind(v)
            except (TypeError, ValueError):
                continue
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(json.dumps(self.data, indent=2), encoding="utf-8")
        try:
            self.path.chmod(0o600)  # may hold an API key and the calendar's secret address
        except OSError:
            pass

    def public(self) -> dict:
        """Settings safe to display: secrets are hidden."""
        d = dict(self.data)
        d["cloud_api_key"] = ""
        d["cloud_key_set"] = bool(self.data["cloud_api_key"])
        return d

    def __getitem__(self, k):
        return self.data[k]


class DB:
    COLS = "id,url,title,status,created,dir,error,source,event_key"

    def __init__(self, path: Path | None = None):
        path = path or DATA_DIR / "meetings.db"
        path.parent.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.con = sqlite3.connect(str(path), check_same_thread=False)
        self.con.row_factory = sqlite3.Row
        self.con.execute(
            "CREATE TABLE IF NOT EXISTS meetings (id TEXT PRIMARY KEY, url TEXT, title TEXT, status TEXT,"
            " created REAL, dir TEXT, error TEXT, source TEXT, event_key TEXT)"
        )
        self.con.commit()

    def add(self, url: str, title: str, source: str, event_key: str | None, dir_: str) -> str:
        mid = uuid.uuid4().hex[:12]
        with self.lock:
            self.con.execute(
                f"INSERT INTO meetings ({self.COLS}) VALUES (?,?,?,?,?,?,?,?,?)",
                (mid, url, title, "joining", time.time(), dir_, "", source, event_key),
            )
            self.con.commit()
        return mid

    def set(self, mid: str, **kw) -> None:
        with self.lock:
            sets = ",".join(f"{k}=?" for k in kw)
            self.con.execute(f"UPDATE meetings SET {sets} WHERE id=?", (*kw.values(), mid))
            self.con.commit()

    def get(self, mid: str) -> dict | None:
        with self.lock:
            r = self.con.execute("SELECT * FROM meetings WHERE id=?", (mid,)).fetchone()
        return dict(r) if r else None

    def all(self, limit: int = 100) -> list[dict]:
        with self.lock:
            rows = self.con.execute("SELECT * FROM meetings ORDER BY created DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]

    def has_event(self, key: str) -> bool:
        with self.lock:
            return self.con.execute("SELECT 1 FROM meetings WHERE event_key=?", (key,)).fetchone() is not None

    def delete(self, mid: str) -> None:
        with self.lock:
            self.con.execute("DELETE FROM meetings WHERE id=?", (mid,))
            self.con.commit()
