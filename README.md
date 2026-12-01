<p align="center"><img src="munshi/logo.svg" width="96" alt="Munshi logo" /></p>

# Munshi

<p align="center"><em>Munshi (मुंशी): a scribe who keeps the records.</em></p>

<p align="center">
  <a href="https://github.com/rht-21/munshi/actions/workflows/test.yml"><img src="https://github.com/rht-21/munshi/actions/workflows/test.yml/badge.svg" alt="tests" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/python-3.10%2B-blue.svg" alt="Python 3.10+" />
  <img src="https://img.shields.io/badge/cost-free-brightgreen.svg" alt="free" />
</p>

A free, open-source notetaker bot for Google Meet that runs **entirely on your own computer**.

Paste a Meet link (or connect your calendar). A bot joins the call as a guest, records it, and leaves when
the meeting ends. Your computer then turns the recording into a transcript and meeting notes using local AI
(Whisper + Ollama). No cloud service, no account, no subscription.

```
 Dashboard (http://127.0.0.1:8765)        Bot (a Chromium window on your PC)        Local AI
 ─────────────────────────────────        ──────────────────────────────────        ────────
 paste a link / calendar auto-join ──►    joins Meet as "Munshi (notetaker)" ──►   Whisper: transcript
 watch status, read notes                 records audio + video, who spoke          Ollama:  clean-up + summary
                                          leaves when the meeting ends              files saved in ~/Munshi Notes
```

> **Status: early release.** The bot is tested automatically against a stand-in Meet page, and real-world
> testing on Google Meet has only just begun. Expect rough edges, and please
> [open an issue](https://github.com/rht-21/munshi/issues) when something breaks.

## Why Munshi

* **Private.** Recordings, transcripts and summaries never leave your computer.
* **Free.** No subscription, no per-minute fee, no account.
* **Yours.** Plain Markdown and video files in a folder you choose.
* **Open.** MIT licensed; read the code, change it, share it.

## What it costs

Nothing. Every part is free and open source: Python, Chromium (via Playwright), ffmpeg, Whisper and Ollama.
There is no Google Cloud project, no API key, no store fee and no server. The only "cost" is your own
computer's time and disk space.

## Install

You need **Python 3.10+** (on a Mac: `brew install python@3.12`) and about **16 GB of RAM** (8 GB works with smaller models, see below).

**macOS / Linux**

```bash
git clone https://github.com/rht-21/munshi && cd munshi
bash install.sh
bash run.sh
```

**Windows** (PowerShell)

```powershell
git clone https://github.com/rht-21/munshi; cd munshi
powershell -ExecutionPolicy Bypass -File install.ps1
.\run.bat
```

The installer sets up a private Python environment, downloads the bot's browser, and offers to install
Ollama and its summary model (about 5 GB, one time). The Whisper model (about 500 MB) downloads the first
time a meeting is processed.

## Use

1. Start the app (`bash run.sh`, or double-click `run.bat` on Windows). The dashboard opens in your browser.
2. Paste a Meet link and click **Send bot**. A Chromium window opens and asks to join as "Munshi (notetaker)".
3. Someone in the meeting clicks **Admit**.
4. The bot posts a short "I'm recording" message in the chat, records, and leaves when the meeting ends,
   when everyone else has left, or when you click **Stop and leave**.
5. A few minutes later the dashboard shows the **Summary**, **Transcript** and **Recording**.

Each meeting gets its own folder in `~/Munshi Notes`:

| File | What it is |
|---|---|
| `… - Summary.md` | TL;DR, key points with timestamps, decisions, action items, open questions |
| `… - Transcript.md` | Transcript with timestamps and speaker names, cleaned up by the local LLM |
| `… - Transcript (raw).srt` | Untouched Whisper output as subtitles |
| `recording.webm` | The meeting's video and audio |

### Join calendar meetings automatically

In Google Calendar, open **Settings → (your calendar) → Integrate calendar** and copy the
**Secret address in iCal format**. Paste it into the dashboard's Settings and turn on
**Join calendar meetings automatically**. The bot then joins every event that has a Meet link, one minute
before it starts. Treat that address like a password; it stays in a settings file on your computer.
(Some organisations turn the secret address off. Pasting links still works.)

### Back up to Google Drive (optional, still free)

Install [Google Drive for desktop](https://www.google.com/drive/download/) and set
**Save meetings in this folder** to a folder inside your Drive. Drive syncs the files; the app needs no
Google sign-in.

### Smaller or better models

| Computer | Whisper model | Ollama model |
|---|---|---|
| 8 GB RAM | `base` | `gemma3:4b` or `llama3.2:3b` |
| 16 GB RAM (default) | `small` | `llama3.1:8b` |
| GPU / fast Apple Silicon | `large-v3-turbo` | a 14B+ model |

Change them in Settings, run `ollama pull <model>`, and use **Reprocess** on any meeting to redo its notes.
If Ollama isn't running you still get a transcript; start Ollama and click **Reprocess** for the summary.

## Things to know

* **Google Chrome recommended.** If Chrome is installed the bot uses it; Meet is less likely to turn away
  a normal Chrome than the bundled test browser.
* **The host has to admit the bot.** It joins as a guest, like any outside participant.
  Meetings whose organisation blocks guests can't be recorded.
* **Keep your computer on and awake** during the meeting, and **don't minimise the bot's window**
  (it can sit behind other windows). A minimised window may stop the video.
* **The bot drives Meet's web page**, because Google offers no free API for this. When Google changes the
  page, joining can break until the selectors are updated. They all live in one place: `SEL` at the top
  of `munshi/bot.py`. Fixes are very welcome as pull requests.
* **Speaker names come from Meet's live captions** and are best effort. If captions are unavailable, the
  transcript has timestamps only.
* **The bot's own microphone is a silent file and its camera is turned off**, so it never makes noise.
* **Consent:** recording people without telling them is illegal in many places. The bot announces itself
  in the chat by default; also tell people yourself and follow your organisation's rules.

## Troubleshooting

| Problem | What to do |
|---|---|
| "Couldn't find Meet's join button" | Meet's page changed. Check for an update of this project, or adjust `SEL` in `munshi/bot.py`. |
| Bot is "Not let in" right away | Click **What the bot saw** to see Meet's screen. "You can't join this video call" usually means the meeting's organisation only allows its own accounts. Ask the organiser to allow guests, or test with a meeting created from a personal Gmail account. |
| Bot is "Not let in" after a while | Nobody clicked Admit within 10 minutes, or the host declined. |
| "Summaries are off" banner | Start Ollama, and run `ollama pull llama3.1:8b` if the model is missing. |
| Recording has no video | Don't minimise the bot window. Audio and notes are unaffected. |
| Transcript is poor | Pick a bigger Whisper model, set the spoken language, and add names to "Names and terms". |
| No speaker names | Captions weren't available in that meeting, or Meet's captions panel changed. |

## Contributing

Bug reports, fixes and ideas are welcome at [github.com/rht-21/munshi](https://github.com/rht-21/munshi/issues).
The most useful contributions right now:

* **Selector fixes** when Google changes Meet's page (`SEL` in `munshi/bot.py`).
* **Reports from real meetings**: what worked, what didn't, on which operating system.
* **Speaker labelling** that doesn't depend on captions.
* **Support for other meeting apps.**

When reporting a problem, include the red error line from the dashboard and the last lines printed in
the terminal window. Never paste your calendar's secret address.

## Develop

```bash
pip install -e ".[dev]" && python -m playwright install chromium
python -m pytest
```

The tests run the real bot in a real Chromium against `tests/fake_meet.html`, a small stand-in for Meet
with real WebRTC audio, a lobby, captions and an end-of-call screen.

```
munshi/
  bot.py            joins Meet, records, detects the end   (SEL = everything tied to Meet's page)
  inject.js         runs inside the page: captures call audio and caption speaker names
  core.py           ffmpeg → Whisper → Ollama pipeline
  calendar_sync.py  reads the iCal feed
  manager.py        runs bots, the processing queue and calendar auto-join
  server.py         local-only web server + dashboard.html
```

## License

MIT. Not affiliated with Google. "Google Meet" is a trademark of Google LLC.
