# Munshi - Notetaker: design

Date: 2026-12-04 · Status: draft for approval

## Intent

An open-source, self-hosted Google Meet recorder that one person runs with a single
command. A bot joins their meetings (whether or not they attend), records audio and
video, captures Google Meet's live captions with speaker names, refines them into a
speaker-labelled transcript with an LLM of their choice, and uploads everything to
their own cloud storage. They share the uploaded folder with their team from there.

Why: paid recorders (Recall.ai, Otter, Fireflies) cost money; the existing open-source
option tried (Vexa) was too complicated to set up. Everything here must be free apart
from the user's own LLM usage.

## Goals

- One-command start: `docker compose up` on any always-on machine. Primary target is an
  Oracle Cloud Always Free Ampere (arm64) VM, since the user's laptop sleeps and goes
  offline *(user decision)*; must also run on x86_64. The README includes a step-by-step
  Oracle VM setup (create VM, install Docker, clone, start), and notes that Oracle may
  reclaim idle Always Free VMs unless the account is upgraded to Pay-As-You-Go (still
  free within Always Free limits).
- Bot joins Meet automatically from the user's Google Calendar, or immediately from a
  pasted link.
- Records audio + video of the meeting into one file.
- Captures Meet's captions with speaker names; produces a refined, speaker-labelled
  transcript and a short summary with action items.
- Uploads recording + transcript + summary to any cloud storage rclone supports
  (Google Drive, Dropbox, OneDrive, S3, Backblaze, ...).
- LLM choice: OpenAI, Gemini, Claude, Groq, OpenRouter (API key), local models
  (Ollama / LM Studio), or the user's own logged-in CLI (Claude Code, Gemini CLI).

## Non-goals

- Multi-user / team accounts. One install = one person. Sharing happens in their cloud
  storage.
- Zoom, Teams, or other platforms.
- Hosting on Vercel or any serverless platform (cannot hold a browser open for an hour).
- Our own speech-to-text (Whisper). Meet captions are the transcript source. Possible
  later addition, not in v1.
- Recording two overlapping meetings at once. One meeting at a time; a conflicting
  meeting is skipped and logged.
- Logging in to Claude/ChatGPT subscriptions via OAuth inside the app (not permitted by
  Anthropic's terms for third-party apps). The CLI path below covers this need.

## Anti-goals (failure even if it works)

- Setup that feels like Vexa: multiple services to wire, many env vars, a database
  server, Kubernetes. If a step can't be explained in one README line, cut it.
- Losing a recording. A failed upload or LLM call must never delete local files.
- Automated Google account login (gets accounts flagged/banned).

## Constraints

- Free: no paid services required. Runs on user hardware or free-tier VMs.
- Single container (plus at most a tiny sidecar if truly needed); state on a mounted
  volume, no database server.
- Open source (MIT).
- Google Meet DOM changes without notice: all Meet selectors live in one module so a
  fix is a one-file change.
- Recording consent is the user's responsibility; the bot's display name makes it
  visible (e.g. "Munshi (notetaker for <name>)"), and the README says so.

## Approaches considered

| Approach | Trade-off | Decision |
|---|---|---|
| **A. One Docker container on any always-on machine** | User needs a machine; but one command, no Vercel, local CLIs (Claude Code) usable | **Chosen** — simplest to set up, which is the core complaint about Vexa |
| B. Dashboard on Vercel + bot on user machine | Nice hosted UI, but two deploys, secrets in two places; bot machine needed anyway | Rejected |
| C. GitHub Actions as the bot runner | Free and machineless, but violates GitHub Actions terms and Google often blocks datacenter IPs | Rejected |
| Chrome extension recording the user's own tab | Simplest of all, but needs the user present | Rejected — user may not attend |

## Decided by the user

- Bot that joins without the user present (approach A).
- One person per install; team sharing happens via the uploaded cloud folder.
- Meetings are in Google Workspace; guests will be allowed, so the bot joins as a guest.
- LLM providers: OpenAI, Gemini, Claude, Groq, OpenRouter, local models; plus the
  user's own Claude Code login.

## Design

### Flow

1. **Schedule.** Every minute, read the user's Google Calendar secret iCal URL; for each
   event with a `meet.google.com` link starting now (configurable lead, default 1 min),
   start a session. Join only events the user organized or accepted; skip declined,
   tentative and unanswered invites (attendee `PARTSTAT` in the feed). Recurring events
   are expanded. *(Builder-check call.)* The dashboard also has "Join now" with a pasted link.
2. **Join.** Playwright drives Chromium (headed, inside Xvfb). Enter the bot's display
   name, turn camera and mic off, click "Ask to join" / "Join now". Wait in the lobby up
   to 10 min, then give up and log it.
3. **Record.** Once admitted: ffmpeg captures the Xvfb display + a PulseAudio virtual
   sink into one MP4 (720p, configurable).
4. **Captions.** Turn on Meet captions; a MutationObserver on the caption region emits
   `{speaker, text, timestamp}` events. Meet rewrites the current caption line as it
   refines it, so the capture keeps only the final version of each line per speaker
   turn. Save to `captions.raw.json`.
5. **Leave.** When the bot is alone for 2 min, the meeting-ended screen shows, the bot is
   removed, or a max duration (default 3 h) passes.
6. **Refine.** Send the raw captions to the configured LLM: fix caption errors and
   punctuation, merge fragments, keep speaker names and timestamps → `transcript.md`.
   Second call → `summary.md` (summary, decisions, action items with owners). Long
   meetings are chunked to fit the model's context.
7. **Upload.** `rclone copy` the session folder to `<remote>:<folder>/YYYY-MM-DD HH-mm
   <meeting title>/`. Delete local files only after rclone reports success. On failure,
   keep files, mark the session failed, and retry on the next scheduler tick.

Each step updates the session's status so a crash mid-way can be resumed or retried
(e.g. recording done, LLM failed → retry refine without re-recording).

### Output per meeting

```
2026-12-04 10-00 Weekly Sync/
  recording.mp4
  captions.raw.json   # untouched source
  transcript.md       # refined, speaker-labelled
  summary.md          # summary, decisions, action items
```

"Per-user transcript" is interpreted as one transcript with every line attributed to
its speaker. (If the user meant a separate file per participant, that is a small
addition to step 6.)

### LLM providers

Two adapters only:

- **OpenAI-compatible HTTP** (`base_url`, `api_key`, `model`). Covers OpenAI, Groq,
  OpenRouter, Gemini (OpenAI-compatible endpoint), Claude (Anthropic's
  OpenAI-compatible endpoint), Ollama, LM Studio. Presets in config for each so the
  user only picks a provider name and pastes a key.
- **CLI command** (e.g. `claude -p`, `gemini -p`): prompt + transcript on stdin, result on
  stdout. Uses the user's own subscription login. Claude Code / Gemini CLI are installed
  in the image; the user logs in once with `docker compose exec recorder claude`, and the
  login persists on the mounted volume.

If refinement fails, the raw captions are still uploaded so nothing is lost.

### Storage

rclone, bundled in the image. The user runs `docker compose exec recorder rclone config`
once (or mounts an existing `rclone.conf`). Config names the remote and target folder.

### Google sign-in for the bot

Default and primary path: join as a guest named "Munshi (notetaker for <name>)" (host must admit).
The user's meetings are in a Google Workspace org whose admin allows external guests
*(user decision)*. The README notes the Workspace admin setting for guests, and that the
calendar's secret iCal address only appears when the admin's calendar external-sharing
setting allows it.
Optional: the user signs in to a Google account once by hand through a browser view
(noVNC) exposed on the dashboard; the Chromium profile persists on the volume. No
automated login.

### Dashboard

Small server-rendered web page on one port, protected by one password from config.

- Join now (paste link)
- Upcoming meetings from the calendar, with a per-meeting "skip" toggle
- Sessions: status (waiting / recording / refining / uploading / done / failed), retry
  button, link to the uploaded folder
- Live bot view (noVNC) for debugging and the one-time Google sign-in

Settings live in one config file (`config.yaml`) plus secrets in `.env`; the dashboard
does not edit settings in v1.

#### Captions language

One caption language set in `config.yaml` (default English); the bot selects it in
Meet's caption settings on join. Per-meeting language is not in v1. *(Builder-check
call.)*

### Network exposure

The dashboard (and noVNC) binds to the local network only. Remote access is through a
tunnel; the README documents Tailscale (free). Opening it to the public internet is
unsupported in v1, so no HTTPS proxy is bundled. *(Builder-check call.)*

### State

A `data/` volume: one folder per session with `session.json` (status, timestamps,
error), plus the Chromium profile, rclone config, and CLI logins. No database.

## Left to the builder

- Language and libraries (TypeScript + Playwright is the expected fit).
- Exact Meet selectors and caption-dedup logic.
- Chunk size and prompts for refinement and summary.
- Whether noVNC runs inside the main container or as a sidecar.
- Calendar poll interval and timezone handling details.
- Logging format.
