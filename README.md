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

Click **Record** in your Google Meet tab. The Munshi Recorder browser extension streams the meeting to the
Munshi app on your computer, which turns it into a transcript and meeting notes using local AI
(Whisper + Ollama). No cloud service, no account, no subscription. If you prefer, a cloud model such as
Groq or Gemini can write the notes instead.

```
$ munshi listen
Munshi is listening on http://127.0.0.1:8765
[10:00:15] Meet abc-defg-hij: ● Receiving a recording from the browser extension…
[10:42:55] Meet abc-defg-hij: Transcribing and summarising on this computer (this takes a few minutes)…
[10:47:30] Meet abc-defg-hij: Done.
           Read the notes with:  munshi show 1
```

> **Status: early release.** The bot is tested automatically against a stand-in Meet page, and real-world
> testing on Google Meet has only just begun. Expect rough edges, and please
> [open an issue](https://github.com/rht-21/munshi/issues) when something breaks.

## Why Munshi

* **Private.** Recordings, transcripts and summaries stay on your computer, unless you choose a cloud model
  for the notes.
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

The installer sets up a private Python environment and offers to install Ollama and its summary model
(about 5 GB, one time). The Whisper model (about 500 MB) downloads the first time a meeting is processed.

**Then add the browser extension** (Chrome, Brave, Edge or Arc):

1. Open `chrome://extensions` (Brave: `brave://extensions`) and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension` folder inside `munshi`.
3. Pin **Munshi Recorder** to the toolbar.
4. Open the extension once and click **Grant microphone access**, so your own voice is recorded too.

## Use

1. Start Munshi and leave it running: `bash run.sh listen` (Windows: `run.bat listen`).
2. In a Google Meet call, click the **Munshi Recorder** icon, then **Start recording** (or press
   **Alt+Shift+R**). It records the Meet tab (everyone's video and voices) plus your microphone.
3. Click **Stop & save** when you're done, or just close the Meet tab.
4. A few minutes later the terminal says **Done**. Read the notes with `munshi show`.

The recording streams to Munshi while the meeting runs, so stopping is instant. If Munshi isn't running,
the extension says so before it starts; if Munshi stops mid-meeting, the extension keeps a copy that you
can send later from **Local backups**.

| Command | What it does |
|---|---|
| `munshi listen` | Receives recordings from the browser extension. Leave it running. |
| `munshi list` | Your recorded meetings, numbered. |
| `munshi show 1` | Prints a meeting's summary. Add `--transcript` for the full transcript. |
| `munshi config` | Shows settings. `munshi config whisper_model base` changes one. |
| `munshi process <file>` | Makes notes from a recording you already have. |
| `munshi dashboard` | The same things in a web page, if you prefer. |

(`bash run.sh …` on macOS/Linux, `run.bat …` on Windows. The installer also prints a one-line shortcut so
you can type just `munshi`.)

### Experimental: a bot that joins by itself

`munshi join <meet link>` sends a bot that joins as a guest and records without you clicking anything, and
`munshi watch` does that for every meeting on your calendar. **Google often refuses automated guests**
("You can't join this video call"), and organisations that block guests always will, so treat this as
experimental. Munshi does not try to get around Google's checks. When it's refused, use the extension.
The bot needs Chrome, Brave or Edge installed, or the browser downloaded by
`.venv/bin/python -m playwright install chromium`.

Each meeting gets its own folder in `~/Munshi Notes`:

| File | What it is |
|---|---|
| `… - Summary.md` | TL;DR, key points with timestamps, decisions, action items, open questions |
| `… - Transcript.md` | Transcript with timestamps and speaker names, cleaned up by the local LLM |
| `… - Transcript (raw).srt` | Untouched Whisper output as subtitles |
| `recording.webm` | The meeting's video and audio |

### Join calendar meetings automatically (experimental bot)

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

### Use a cloud model for the notes (optional)

By default everything stays on your computer. If your computer is too slow for a local LLM, or you want
better summaries, Munshi can send the **transcript text** to a cloud model for the clean-up and summary.
Audio and video never leave your computer, and Whisper still runs locally.

```bash
munshi config llm_provider groq            # or: gemini
munshi config cloud_api_key <your key>     # or set GROQ_API_KEY / GEMINI_API_KEY in your shell
munshi reprocess                           # redo the latest meeting with the new model
```

| Provider | Get a key | Default model |
|---|---|---|
| `groq` | <https://console.groq.com/keys> | `llama-3.3-70b-versatile` |
| `gemini` | <https://aistudio.google.com/apikey> | `gemini-flash-latest` |
| `custom` | any OpenAI-compatible API: also set `cloud_base_url` and `cloud_model` | none |

Both Groq and Gemini offer a free tier with rate limits at the time of writing; Munshi waits and retries
when a limit is hit. Model names change often: if Munshi says a model doesn't exist, it lists the ones
your key can use, and `munshi config cloud_model <name>` picks one. Switch back any time with
`munshi config llm_provider ollama`.

**Before you turn this on:** your meeting transcripts will be processed by that company under its terms
(free tiers may use submitted text to improve their products). Don't use it for meetings you've promised
to keep private, and check your organisation's rules. The key is stored in `~/.munshi/settings.json`,
readable only by you, and is never shown by `munshi config` or the dashboard.

### Use oMLX instead of Ollama (Apple Silicon)

[oMLX](https://github.com/jundot/omlx) runs MLX models on your Mac and is fully local, like Ollama.

```bash
munshi config llm_provider omlx
munshi config cloud_model <a model loaded in oMLX>   # Munshi lists them if you leave this out
# only if needed:
munshi config cloud_base_url http://localhost:<port>/v1   # default is http://localhost:8000/v1
munshi config cloud_api_key <key>                         # only if you started oMLX with --api-key
```

(The settings are named `cloud_…` for historical reasons; with oMLX nothing leaves your computer.)
Any other local OpenAI-compatible server (LM Studio, llama.cpp, vLLM) works the same way with
`llm_provider custom` and its `cloud_base_url`.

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

* **Speaker names** are only available with the experimental bot (from Meet's captions). Recordings from
  the extension have timestamps but no names.
* **Your computer does the work.** Keep it on until the notes are done.
* **Consent:** recording people without telling them is illegal in many places. Tell people you're
  recording, and follow your organisation's rules.

## Troubleshooting

| Problem | What to do |
|---|---|
| Extension says "Munshi isn't running" | Run `bash run.sh listen` and leave the window open. |
| Recording has only the other people's voices | Open the extension, click **Grant microphone access**, and record again. |
| Extension says "Couldn't save to Munshi" | Start Munshi, then extension → **Local backups** → **Send to Munshi**. |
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
extension/          the Munshi Recorder browser extension: records the Meet tab, streams to Munshi
munshi/
  bot.py            joins Meet, records, detects the end   (SEL = everything tied to Meet's page)
  inject.js         runs inside the page: captures call audio and caption speaker names
  core.py           ffmpeg → Whisper → Ollama pipeline
  calendar_sync.py  reads the iCal feed
  manager.py        runs bots, the processing queue and calendar auto-join
  cli.py            terminal commands (listen, list, show, config, join, watch)
  server.py         optional local-only web dashboard
```

## License

MIT. Not affiliated with Google. "Google Meet" is a trademark of Google LLC.
