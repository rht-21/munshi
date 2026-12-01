"""Find upcoming Google Meet meetings from a calendar's private iCal address (no Google sign-in needed)."""
from __future__ import annotations

import dataclasses
from datetime import datetime, timedelta, timezone

import requests

from .bot import normalize_meet_url


@dataclasses.dataclass
class Event:
    key: str
    title: str
    start: datetime
    end: datetime
    url: str


def fetch(ical_url: str) -> str:
    url = ical_url.strip().replace("webcal://", "https://", 1)
    if not url.startswith("https://"):
        raise ValueError("The calendar address must start with https://")
    r = requests.get(url, timeout=20)
    r.raise_for_status()
    return r.text


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo else dt.astimezone()  # floating times = this computer's time zone


def upcoming(ics_text: str, now: datetime | None = None, hours: int = 24) -> list[Event]:
    """Meetings with a Meet link that are running now or start within `hours`."""
    import icalendar
    import recurring_ical_events

    now = now or datetime.now(timezone.utc)
    cal = icalendar.Calendar.from_ical(ics_text)
    out: list[Event] = []
    for ev in recurring_ical_events.of(cal).between(now - timedelta(hours=12), now + timedelta(hours=hours)):
        start = ev["DTSTART"].dt
        if not isinstance(start, datetime):  # all-day event
            continue
        start = _aware(start)
        end = _aware(ev["DTEND"].dt) if ev.get("DTEND") else start + timedelta(hours=1)
        if end <= now or str(ev.get("STATUS", "")).upper() == "CANCELLED":
            continue
        blob = " ".join(str(ev.get(k, "")) for k in ("X-GOOGLE-CONFERENCE", "LOCATION", "DESCRIPTION"))
        url = normalize_meet_url(blob) if "meet.google.com" in blob else None
        if not url:
            continue
        out.append(Event(f"{ev.get('UID', '')}|{start.isoformat()}", str(ev.get("SUMMARY", "Meeting")), start, end, url))
    return sorted(out, key=lambda e: e.start)
