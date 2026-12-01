"""Local processing: ffmpeg -> Whisper -> Ollama (clean-up + summary). Nothing leaves this machine."""
from __future__ import annotations

import dataclasses
import json
import logging
import re
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Iterable

import requests

log = logging.getLogger("munshi")


def find_ffmpeg() -> str:
    """Use a system ffmpeg if present, else the one bundled with the imageio-ffmpeg package."""
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    import imageio_ffmpeg

    return imageio_ffmpeg.get_ffmpeg_exe()


FFMPEG = find_ffmpeg()


@dataclasses.dataclass
class Config:
    whisper_model: str = "small"
    whisper_device: str = "auto"
    whisper_compute_type: str = "default"
    whisper_language: str | None = None
    ollama_url: str = "http://localhost:11434"
    ollama_model: str = "llama3.1:8b"
    ollama_num_ctx: int = 8192
    ollama_timeout: int = 900
    clean_transcript: bool = True
    clean_block_chars: int = 6000
    glossary: str = ""
    summary_language: str = "the same language as the transcript"
    fix_video: bool = False

    @classmethod
    def from_settings(cls, s: dict) -> "Config":
        names = {f.name for f in dataclasses.fields(cls)}
        kw = {k: v for k, v in s.items() if k in names}
        kw["whisper_language"] = kw.get("whisper_language") or None
        kw["ollama_url"] = kw.get("ollama_url", cls.ollama_url).rstrip("/")
        return cls(**kw)


def ollama_ok(cfg: Config) -> tuple[bool, str]:
    try:
        r = requests.get(f"{cfg.ollama_url}/api/tags", timeout=4)
        r.raise_for_status()
    except Exception:  # noqa: BLE001
        return False, "Ollama isn't running"
    names = set()
    for m in r.json().get("models", []):
        names |= {m.get("name"), m.get("model")}
    wanted = cfg.ollama_model if ":" in cfg.ollama_model else f"{cfg.ollama_model}:latest"
    if wanted not in names and cfg.ollama_model not in names:
        return False, f"model not downloaded (run: ollama pull {cfg.ollama_model})"
    return True, "ok"


# --------------------------------------------------------------------------- helpers

@dataclasses.dataclass
class Segment:
    start: float
    end: float
    text: str
    speaker: str = ""


def ts(seconds: float) -> str:
    s = int(seconds)
    return f"{s // 3600:02d}:{(s % 3600) // 60:02d}:{s % 60:02d}"


def srt_ts(seconds: float) -> str:
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def to_srt(segments: list[Segment]) -> str:
    out = []
    for i, seg in enumerate(segments, 1):
        out.append(f"{i}\n{srt_ts(seg.start)} --> {srt_ts(seg.end)}\n{seg.text.strip()}\n")
    return "\n".join(out)


def merge_into_lines(segments: list[Segment], max_chars: int = 400, max_gap: float = 1.5) -> list[Segment]:
    """Join Whisper's short segments into paragraph-ish lines (split on pauses / length)."""
    lines: list[Segment] = []
    for seg in segments:
        text = seg.text.strip()
        if not text:
            continue
        if lines:
            last = lines[-1]
            gap = seg.start - last.end
            ends_sentence = last.text.rstrip().endswith((".", "?", "!", "।"))
            if seg.speaker == last.speaker and gap <= max_gap and len(last.text) + len(text) < max_chars and not (ends_sentence and len(last.text) > max_chars * 0.6):
                lines[-1] = Segment(last.start, seg.end, f"{last.text} {text}", last.speaker)
                continue
        lines.append(Segment(seg.start, seg.end, text, seg.speaker))
    return lines


def lines_to_text(lines: Iterable[Segment]) -> str:
    return "\n".join(f"[{ts(l.start)}] {l.text}" for l in lines)


def chunk_lines(lines: list[Segment], max_chars: int) -> list[list[Segment]]:
    blocks: list[list[Segment]] = []
    cur: list[Segment] = []
    size = 0
    for line in lines:
        n = len(line.text) + 12
        if cur and size + n > max_chars:
            blocks.append(cur)
            cur, size = [], 0
        cur.append(line)
        size += n
    if cur:
        blocks.append(cur)
    return blocks


LINE_RE = re.compile(r"^\s*\**\[(\d{2}:\d{2}:\d{2})\]\**\s*(.*\S)\s*$")


def strip_think(text: str) -> str:
    """Remove <think>…</think> blocks some reasoning models emit."""
    return re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()


def strip_code_fence(text: str) -> str:
    m = re.match(r"^```[a-zA-Z]*\n(.*)\n```\s*$", text.strip(), flags=re.S)
    return m.group(1) if m else text


def parse_clean_block(output: str, original: list[Segment]) -> list[tuple[str, str]] | None:
    """Validate the LLM's cleaned block. Returns [(timestamp, text)] or None to fall back."""
    out = []
    for raw in strip_code_fence(strip_think(output)).splitlines():
        m = LINE_RE.match(raw)
        if m:
            out.append((m.group(1), m.group(2)))
    if not out:
        return None
    want = {ts(l.start) for l in original}
    got = {t for t, _ in out}
    # Must keep most timestamps and most of the content (i.e. it didn't summarise).
    if len(got & want) < 0.8 * len(want):
        return None
    orig_len = sum(len(l.text) for l in original)
    new_len = sum(len(t) for _, t in out)
    if new_len < 0.5 * orig_len or new_len > 1.6 * orig_len + 200:
        return None
    # Drop invented timestamps.
    return [(t, txt) for t, txt in out if t in want]


# --------------------------------------------------------------------------- LLM

LLMFn = Callable[[str, str], str]  # (system, user) -> text


def make_ollama(cfg: Config) -> LLMFn:
    def chat(system: str, user: str) -> str:
        r = requests.post(
            f"{cfg.ollama_url}/api/chat",
            json={
                "model": cfg.ollama_model,
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
                "stream": False,
                "keep_alive": "10m",
                "options": {"temperature": 0.2, "num_ctx": cfg.ollama_num_ctx},
            },
            timeout=cfg.ollama_timeout,
        )
        r.raise_for_status()
        return strip_think(r.json()["message"]["content"])
    return chat


def glossary_note(cfg: Config) -> str:
    return f"\nNames and terms that may appear (use these spellings): {cfg.glossary}\n" if cfg.glossary.strip() else ""


CLEAN_SYSTEM = """You are a meticulous transcript editor. You receive an automatic speech-recognition (ASR) transcript of a meeting. Each line starts with a timestamp like [00:01:23].

Rewrite each line so it reads cleanly while staying faithful to what was said:
- fix punctuation, capitalisation and obvious ASR mistakes (misheard words, wrong homophones, broken names) using context
- remove filler words (um, uh, you know, like-as-filler), stutters, false starts and accidental repetitions
- keep the speaker's meaning, wording style and language; do NOT translate, summarise, shorten ideas, or add anything
- keep every line and its exact timestamp, one output line per input line, in the same order
- if a line is unintelligible, keep it as-is

Output ONLY the rewritten lines in the format: [hh:mm:ss] text"""


def clean_transcript(lines: list[Segment], llm: LLMFn, cfg: Config) -> tuple[list[tuple[str, str]], int]:
    """Returns cleaned [(timestamp, text)] and the number of blocks that fell back to raw text."""
    cleaned: list[tuple[str, str]] = []
    fallbacks = 0
    blocks = chunk_lines(lines, cfg.clean_block_chars)
    for i, block in enumerate(blocks, 1):
        log.info("  cleaning block %d/%d", i, len(blocks))
        context = ""
        if cleaned:
            tail = "\n".join(f"[{t}] {x}" for t, x in cleaned[-3:])
            context = f"Previous lines, for context only (do not repeat them):\n{tail}\n\n"
        user = f"{glossary_note(cfg)}{context}Transcript lines to clean:\n{lines_to_text(block)}"
        result = None
        for _attempt in range(2):
            try:
                result = parse_clean_block(llm(CLEAN_SYSTEM, user), block)
            except requests.RequestException as e:
                log.warning("  Ollama error: %s", e)
                result = None
            if result:
                break
        if not result:
            fallbacks += 1
            result = [(ts(l.start), l.text) for l in block]
        cleaned.extend(result)
    return cleaned, fallbacks


SUMMARY_SYSTEM = """You write accurate, concise meeting notes from a transcript. Use only information present in the transcript; never invent names, dates, numbers or decisions. If something is unclear, say so. Write in {lang}. Use Markdown."""

SUMMARY_FORMAT = """Produce these sections:

## TL;DR
2–4 sentences.

## Key discussion points
Bullets, grouped by topic. Include timestamps like (00:12:34) for important moments.

## Decisions
Bullets. Write "None recorded." if there were none.

## Action items
- [ ] **Owner** — task — due date (use "Unassigned" / "No date" when not stated)

## Open questions / follow-ups
Bullets. Write "None." if there were none."""

NOTES_SYSTEM = """You take detailed notes on one part of a longer meeting transcript. Use only what is in the text. Keep timestamps for important moments. Capture: topics discussed, facts and numbers, decisions, action items with owners and dates, open questions. Write in {lang}. Bullets only."""


def summarize(transcript_text: str, llm: LLMFn, cfg: Config) -> str:
    lang = cfg.summary_language
    single_pass_limit = int(cfg.ollama_num_ctx * 2.2)  # ~chars that fit with room for the answer
    gl = glossary_note(cfg)
    if len(transcript_text) <= single_pass_limit:
        return llm(SUMMARY_SYSTEM.format(lang=lang), f"{gl}{SUMMARY_FORMAT}\n\nTranscript:\n{transcript_text}")

    # Map: notes per part. Reduce: final summary from the notes.
    parts = chunk_lines(
        [Segment(0, 0, l) for l in transcript_text.splitlines()], max_chars=single_pass_limit
    )
    notes = []
    for i, part in enumerate(parts, 1):
        log.info("  summarising part %d/%d", i, len(parts))
        text = "\n".join(s.text for s in part)
        notes.append(f"### Part {i}\n" + llm(NOTES_SYSTEM.format(lang=lang), f"{gl}Transcript part {i} of {len(parts)}:\n{text}"))
    joined = "\n\n".join(notes)
    if len(joined) > single_pass_limit:  # extremely long meeting: compress notes once more
        joined = llm(NOTES_SYSTEM.format(lang=lang), f"Condense these meeting notes, keeping every decision and action item:\n{joined}")
    return llm(
        SUMMARY_SYSTEM.format(lang=lang),
        f"{gl}These are notes from consecutive parts of one meeting.\n\n{SUMMARY_FORMAT}\n\nNotes:\n{joined}",
    )


# --------------------------------------------------------------------------- media

def assign_speakers(segments: list[Segment], events: list[dict]) -> None:
    """Label each segment with whoever Meet's captions showed as speaking at that time.

    events: [{"t": seconds_from_recording_start, "name": "..."}], sorted by t.
    """
    if not events:
        return
    for seg in segments:
        counts: dict[str, int] = {}
        for e in events:
            if seg.start - 1.0 <= e["t"] <= seg.end + 1.5:
                counts[e["name"]] = counts.get(e["name"], 0) + 1
        if counts:
            seg.speaker = max(counts, key=counts.get)
            continue
        before = [e for e in events if seg.start - 10 <= e["t"] < seg.start]
        if before:
            seg.speaker = before[-1]["name"]


def run(cmd: list[str]) -> None:
    p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if p.returncode != 0:
        raise RuntimeError(f"{cmd[0]} failed: {p.stderr[-800:]}")


def extract_audio(video: Path, wav: Path) -> None:
    run([FFMPEG, "-nostdin", "-y", "-i", str(video), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav)])


def remux(video: Path, out: Path) -> None:
    """MediaRecorder WebM has no duration/cues (not seekable); a stream copy fixes that."""
    run([FFMPEG, "-nostdin", "-y", "-i", str(video), "-c", "copy", str(out)])


def media_duration(path: Path) -> float | None:
    if not shutil.which("ffprobe"):
        return None
    p = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
    )
    try:
        return float(p.stdout.strip())
    except ValueError:
        return None


TranscribeFn = Callable[[Path], tuple[list[Segment], str]]  # wav -> (segments, language)


def make_whisper(cfg: Config) -> TranscribeFn:
    model = None

    def transcribe(wav: Path) -> tuple[list[Segment], str]:
        nonlocal model
        if model is None:
            from faster_whisper import WhisperModel  # imported lazily: heavy

            log.info("Loading Whisper model '%s' (first run downloads it)…", cfg.whisper_model)
            model = WhisperModel(cfg.whisper_model, device=cfg.whisper_device, compute_type=cfg.whisper_compute_type)
        segments, info = model.transcribe(
            str(wav),
            language=cfg.whisper_language,
            vad_filter=True,
            beam_size=5,
            condition_on_previous_text=False,
            initial_prompt=cfg.glossary or None,
        )
        out = []
        for s in segments:
            out.append(Segment(s.start, s.end, s.text))
            if len(out) % 50 == 0:
                log.info("  transcribed %s", ts(s.end))
        return out, info.language

    return transcribe


# --------------------------------------------------------------------------- pipeline

@dataclasses.dataclass
class Result:
    summary_md: Path
    transcript_md: Path
    srt: Path
    fixed_video: Path | None


def process_file(video: Path, title: str, workdir: Path, cfg: Config, transcribe: TranscribeFn, llm: LLMFn | None,
                 meta: dict | None = None, speakers: list[dict] | None = None) -> Result:
    workdir.mkdir(parents=True, exist_ok=True)
    meta = meta or {}
    t0 = time.time()

    wav = workdir / "audio.wav"
    log.info("Extracting audio…")
    extract_audio(video, wav)
    duration = media_duration(wav)

    log.info("Transcribing with Whisper (%s)…", cfg.whisper_model)
    segments, language = transcribe(wav)
    if not segments:
        raise RuntimeError("No speech detected in the recording.")
    (workdir / "segments.json").write_text(json.dumps([dataclasses.asdict(s) for s in segments], ensure_ascii=False, indent=1), encoding="utf-8")

    srt = workdir / f"{title} - Transcript (raw).srt"
    srt.write_text(to_srt(segments), encoding="utf-8")

    duration = duration or segments[-1].end
    assign_speakers(segments, speakers or [])
    lines = merge_into_lines(segments)
    who = {ts(l.start): l.speaker for l in lines}
    name = lambda t: (who.get(t) + ": ") if who.get(t) else ""  # noqa: E731
    if cfg.clean_transcript and llm:
        log.info("Cleaning transcript with %s…", cfg.ollama_model)
        cleaned, fallbacks = clean_transcript(lines, llm, cfg)
        if fallbacks:
            log.warning("  %d block(s) kept as raw text (LLM output didn't validate)", fallbacks)
    else:
        cleaned, fallbacks = [(ts(l.start), l.text) for l in lines], 0
    transcript_plain = "\n".join(f"[{t}] {name(t)}{x}" for t, x in cleaned)

    if llm:
        log.info("Writing summary with %s…", cfg.ollama_model)
        summary_body = summarize(transcript_plain, llm, cfg)
    else:
        summary_body = ("_No summary: Ollama wasn't running when this meeting was processed. "
                        "Start Ollama and click **Reprocess** in the dashboard._")

    started = meta.get("mr_started") or datetime.now(timezone.utc).isoformat()
    header = (
        f"# {title}\n\n"
        f"- **Recorded:** {started}\n"
        + (f"- **Meeting code:** {meta['mr_meeting']}\n" if meta.get("mr_meeting") else "")
        + (f"- **Length:** {ts(duration)}\n" if duration else "")
        + f"- **Language detected:** {language}\n"
        f"- **Processed locally with:** Whisper `{cfg.whisper_model}` + Ollama `{cfg.ollama_model}`\n"
    )

    summary_md = workdir / f"{title} - Summary.md"
    summary_md.write_text(f"{header}\n{summary_body.strip()}\n", encoding="utf-8")

    transcript_md = workdir / f"{title} - Transcript.md"
    note = "" if not fallbacks else f"\n> {fallbacks} section(s) could not be cleaned automatically and are shown as raw ASR text.\n"
    body = "\n\n".join(f"**[{t}] {name(t)}**{x}" if name(t) else f"**[{t}]** {x}" for t, x in cleaned)
    transcript_md.write_text(f"{header}{note}\n---\n\n{body}\n", encoding="utf-8")

    fixed = None
    if cfg.fix_video:
        fixed = workdir / f"fixed{video.suffix}"
        try:
            remux(video, fixed)
        except RuntimeError as e:
            log.warning("Could not remux video: %s", e)
            fixed = None

    wav.unlink(missing_ok=True)
    log.info("Done in %.0fs", time.time() - t0)
    return Result(summary_md, transcript_md, srt, fixed)


