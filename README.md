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
$ munshi join meet.google.com/abc-defg-hij
[10:00:02] Joining the meeting…
[10:00:06] Waiting for someone to click Admit…
[10:00:15] ● Recording. Press Ctrl+C to stop and leave.
[10:42:51] Saving the recording…
[10:42:55] Transcribing and summarising on this computer (this takes a few minutes)…
[10:47:30] Done.
──────────────────────────────────────
# Weekly sync
## TL;DR
…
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
```

**Windows** (PowerShell)

```powershell
git clone https://github.com/rht-21/munshi; cd munshi
powershell -ExecutionPolicy Bypass -File install.ps1
```

The installer sets up a private Python environment, downloads the bot's browser, and offers to install
Ollama and its summary model (about 5 GB, one time). The Whisper model (about 500 MB) downloads the first
time a meeting is processed.

## Use

Run these from the `munshi` folder. (`bash run.sh …` on macOS/Linux, `run.bat …` on Windows; the
installer also prints a one-line shortcut so you can type just `munshi`.)

| Command | What it does |
|---|---|
| `munshi join <meet link>` | Sends the bot. The terminal shows its progress, and the notes print here when the meeting ends. |
| `munshi watch` | Joins every meeting on your calendar that has a Meet link. Leave it running. |
| `munshi list` | Your recorded meetings, numbered. |
| `munshi show 1` | Prints a meeting's summary. Add `--transcript` for the full transcript. |
| `munshi config` | Shows settings. `munshi config bot_name "Rohit's notes"` changes one. |
| `munshi process <file>` | Makes notes from a recording you already have. |
| `munshi dashboard` | The same things in a web page, if you prefer. |

When the bot asks to join, someone in the meeting clicks **Admit**. It posts a short "I'm recording"
message in the chat, records, and leaves when the meeting ends, when everyone else has left, or when you
press **Ctrl+C**. A few minutes later the summary appears in your terminal.

The bot runs in its own browser window. Leave it open (it can sit behind other windows); minimising it
can stop the video.

Each meeting gets its own folder in `~/Munshi Notes`:

| File | What it is |
|---|---|
| `… - Summary.md` | TL;DR, key points with timestamps, decisions, action items, open questions |
| `… - Transcript.md` | Transcript with timestamps and speaker names, cleaned up by the local LLM |
| `… - Transcript (raw).srt` | Untouched Whisper output as subtitles |
| `recording.webm` | The meeting's video and audio |

### Join calendar meetings automatically

In Google Calendar, open **Settings → (your calendar) → Integrate calendar** and copy the
**Secret address in iCal format**. Then:

```bash
munshi config ical_url "https://calendar.google.com/calendar/ical/…/basic.ics"
munshi watch
```

The bot joins every event that has a Meet link, one minute before it starts, for as long as
`munshi watch` is running. Treat that address like a password; it stays in a settings file on your computer.
(Some organisations turn the secret address off. Pasting links still works.)

### Back up to Google Drive (optional, still free)

Install [Google Drive for desktop](https://www.google.com/drive/download/) and save meetings inside it,
for example `munshi config output_dir "~/Google Drive/My Drive/Munshi Notes"`. Drive syncs the files; the app needs no
Google sign-in.

### Smaller or better models

| Computer | Whisper model | Ollama model |
|---|---|---|
| 8 GB RAM | `base` | `gemma3:4b` or `llama3.2:3b` |
| 16 GB RAM (default) | `small` | `llama3.1:8b` |
| GPU / fast Apple Silicon | `large-v3-turbo` | a 14B+ model |

Change them with `munshi config whisper_model base` and `munshi config ollama_model gemma3:4b`, then run
`ollama pull <model>`. If Ollama isn't running you still get a transcript; start Ollama and use
**Reprocess** in `munshi dashboard` to add the summary.

## Things to know

* **Use a normal browser for the bot.** Munshi uses your installed Chrome, Brave or Edge (in that order),
  in a separate profile, so it never touches your own tabs or logins. Meet is more likely to turn away
  Playwright's bundled test browser. You can choose the browser in Settings.
* **The host has to admit the bot.** It joins as a guest, like any outside participant.
  Meetings whose organisation blocks guests can't be recorded.
* **Keep your computer on and awake** during the meeting.
* **The bot needs a visible browser window.** Google refuses hidden (headless) browsers, and Munshi
  doesn't try to get around that. Leave the window open behind your other windows.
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
| `Meet wouldn't let the bot in: "You can't join this video call"` | Open `debug.png` in that meeting's folder. Usually the meeting only allows its own organisation's accounts. Try a meeting created from a personal Gmail account. |
| "Couldn't find Meet's join button" | Meet's page changed. Check for an update of this project, or adjust `SEL` in `munshi/bot.py`. |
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
  cli.py            terminal commands (join, watch, list, show, config)
  server.py         optional local-only web dashboard
```

## License

MIT. Not affiliated with Google. "Google Meet" is a trademark of Google LLC.
