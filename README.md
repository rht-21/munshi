<p align="center"><img src="assets/logo.svg" width="96" alt="Munshi logo" /></p>

# Munshi - Notetaker

<p align="center"><em>Munshi (मुंशी): a scribe who keeps the records.</em></p>

<p align="center">
  <a href="https://github.com/rht-21/munshi/actions/workflows/ci.yml"><img src="https://github.com/rht-21/munshi/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/cost-free-brightgreen.svg" alt="free" />
</p>

A free, open-source, self-hosted notetaker bot for Google Meet. It joins your meetings
even when you're not there, records audio and video, captures Meet's captions with speaker
names, turns them into a clean transcript and meeting notes with the LLM of your choice,
and uploads everything to your own cloud storage. Share that folder with your team.

- **Joins on its own** from your Google Calendar, or from a link you paste.
- **One container**: `docker compose up -d` on any always-on machine. A free Oracle Cloud
  VM is enough.
- **Any storage** [rclone](https://rclone.org/overview/) supports: Google Drive, Dropbox,
  OneDrive, S3, Backblaze and more.
- **Any LLM**: OpenAI, Gemini, Claude, Groq, OpenRouter, Ollama, LM Studio, any
  OpenAI-compatible server, or your own logged-in **Claude Code** / **Gemini CLI**.

Each meeting becomes a folder like this:

```
Munshi/2026-12-04 10-00 Weekly Sync/
  recording.mp4        audio + video
  captions.raw.json    Meet's captions, untouched
  transcript.md        cleaned up, every line attributed to its speaker
  summary.md           summary, decisions, action items
```

> **Consent.** Munshi joins as a visible participant, under the name of the Google account you
> give it. You are responsible for telling people they are being recorded and following the law
> where you and they are.
>
> **Google's rules.** Munshi drives a real browser signed in to a Google account. Google may
> restrict automated use of its services and can change Meet at any time; use an account you
> can afford to lose, and check Google's terms for your situation.

## How it works

A bot runs Chromium on a virtual screen inside the container, signed in to a Google account
you set up for it. It asks to join (someone in the meeting admits it, or it joins directly
inside your organisation), turns on captions, and records the screen and the meeting
audio with ffmpeg. When it has been alone for 2 minutes, the call ends, or it is removed, it
leaves. The captions are sent to your LLM for clean-up and notes, and the folder is copied to
your storage. Local files are deleted only after the upload succeeds. If an upload fails,
it is retried.

## Quick start

You need a machine that stays on with [Docker](https://docs.docker.com/engine/install/).
For a free one, see [Free hosting on Oracle Cloud](#free-hosting-on-oracle-cloud).

```bash
git clone https://github.com/rht-21/munshi.git && cd munshi
mkdir -p data                      # must exist before the first start
cp config.example.yaml config.yaml # your name, email, storage and LLM
cp .env.example .env               # dashboard password, API key, calendar link
docker compose build
```

### 1. Connect your storage (once)

```bash
docker compose run --rm --entrypoint rclone munshi config
```

Create a remote (for Google Drive choose `drive`) and give it the name you put under
`upload.remote` in `config.yaml`. On a server without a browser, answer **No** to "Use web
browser to automatically authenticate?". rclone then prints an `rclone authorize ...` command:
run it on your laptop (with [rclone installed](https://rclone.org/install/)) and paste the
result back.

### 2. Connect your calendar (optional)

In Google Calendar: **Settings → your calendar → Integrate calendar → Secret address in iCal
format**. Put it in `.env` as `CALENDAR_ICS_URL`. Munshi joins only meetings with a Meet link
that **you organised or accepted**. You can skip any meeting from the dashboard.

Without a calendar link, use **Join now** on the dashboard.

**Google Workspace:** if the secret address is missing, your admin has to allow calendar details
to be shared outside the organisation. External guests must be allowed in Meet so the bot can
ask to join.

### 3. Choose your LLM

Set `llm.provider` in `config.yaml` (model names are examples; check your provider for current ones):

| Provider              | `.env` `LLM_API_KEY`             | Example `model`           |
| --------------------- | -------------------------------- | ------------------------- |
| `groq`                | Groq key (free tier)             | `llama-3.3-70b-versatile` |
| `gemini`              | Google AI Studio key (free tier) | `gemini-2.5-flash`        |
| `openai`              | OpenAI key                       | `gpt-4o-mini`             |
| `claude`              | Anthropic API key                | `claude-haiku-5-5`        |
| `openrouter`          | OpenRouter key                   | any model id              |
| `ollama` / `lmstudio` | none                             | a model you have pulled   |
| `custom`              | if your server needs one         | set `baseUrl` too         |
| `cli`                 | none                             | set `command` instead     |

**Use your Claude or Gemini subscription.** Set `provider: cli` and `command: [claude, -p]`
(or `[gemini, -p]`), start Munshi, then log in once inside the container:

```bash
docker compose exec munshi claude   # or: gemini
```

The login is kept in `data/home`.

**Local models.** Ollama or LM Studio on the same machine are reached at
`host.docker.internal`. Small models have small context windows: lower `llm.maxChunkChars`
if transcripts come back cut off.

### 4. Start

```bash
docker compose up -d
docker compose logs -f
```

Open the dashboard at `http://localhost:8080` on that machine. Any username works with your
`DASHBOARD_PASSWORD`. Ports are published on `127.0.0.1` only; to reach them from another
device, set `BIND_ADDR` in `.env` (see [Tailscale](#reaching-the-dashboard-with-tailscale-free)).

### 5. Give the bot a Google account (once)

Google turns away most automated guests ("You can't join this video call"), so the bot needs
its own Google account.

1. Create a free Gmail account for the bot. Its **name is what people see in the meeting**,
   so call it something like "Munshi Notetaker" or "Asha's Notetaker".
   Don't use your own account: the bot would appear as a second you, and Meet does not play
   your own voice to your other device, so your speech would not be recorded.
2. On the dashboard press **Open Google sign-in**, then **Open the bot's browser**
   (VNC password: the first 8 characters of `DASHBOARD_PASSWORD`).
3. Sign in to the bot's account **by hand** and close the browser window. Munshi never types
   passwords for you. The login is kept in `data/chrome-profile`.
4. Paste a Meet link into **Join now** and admit the bot to check it works.

Meetings in your Google Workspace must allow external participants for a Gmail bot to ask to
join. Alternatively, give the bot an account in your own organisation.

## The dashboard

- **Join now** with any Meet link.
- **Next 24 hours**: meetings Munshi will record, with a skip toggle.
- **Recordings**: status of each meeting, where it was uploaded, and **Retry** for failed
  uploads or transcripts.
- **Open the bot's browser**: watch the bot live (noVNC on port 6080). The VNC password is the
  first 8 characters of `DASHBOARD_PASSWORD`.

**Open Google sign-in** works only while no meeting is being recorded, and closes itself after
15 minutes. Use it again whenever Google signs the bot out.

## Free hosting on Oracle Cloud

Oracle's Always Free tier includes an Ampere (arm64) VM with up to 4 cores and 24 GB RAM,
which is plenty.

1. Sign up at [oracle.com/cloud/free](https://www.oracle.com/cloud/free/) (a card is needed for
   verification; Always Free resources are not charged).
2. **Create instance → Shape: Ampere VM.Standard.A1.Flex** (2 OCPU / 12 GB is enough) with
   Ubuntu. If you see "out of capacity", retry later or pick another availability domain.
3. SSH in and install Docker:
   ```bash
   curl -fsSL https://get.docker.com | sh
   sudo usermod -aG docker $USER && exit   # log in again afterwards
   ```
4. Follow [Quick start](#quick-start).
5. Oracle may reclaim Always Free VMs that stay idle for a week, and a recorder is idle between
   meetings. Upgrading the account to **Pay As You Go** stops this and stays free within the
   Always Free limits.

**Do not open ports 8080 or 6080 to the internet** in Oracle's security list, and never set
`BIND_ADDR` to a public IP. Reach the dashboard privately instead:

### Reaching the dashboard with Tailscale (free)

Install [Tailscale](https://tailscale.com/download) on the VM (`curl -fsSL
https://tailscale.com/install.sh | sh && sudo tailscale up`) and on your laptop or phone. Put the
VM's Tailscale address (`tailscale ip -4`) in `.env` as `BIND_ADDR`, run `docker compose up -d`,
then open `http://<vm-name>:8080`.

## Troubleshooting

| Problem                                          | What to check                                                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| "You can't join this video call"                 | The bot is not signed in, or Google signed it out. Repeat [step 5](#5-give-the-bot-a-google-account-once).         |
| Bot waits in the lobby, then gives up            | Someone has to admit it within 10 minutes. Workspace meetings must allow external participants.                    |
| Recording has no meeting audio                   | The bot is signed in as one of the speakers. Give it its own account.                                              |
| Bot joins but leaves at once, or misses captions | Meet changed its page. Watch the bot's browser and update [`src/meet/selectors.ts`](src/meet/selectors.ts).        |
| Upload failed                                    | `docker compose run --rm --entrypoint rclone munshi lsd <remote>:` should list your folders. Then press **Retry**. |
| Transcript failed                                | The recording and raw captions are uploaded anyway. Fix the LLM settings and press **Retry**.                      |
| Permission denied on `/data`                     | `sudo chown -R 1000:1000 data`                                                                                     |

## Development

Node 24+. No build step: Node runs the TypeScript directly.

```bash
npm ci
npm run check   # prettier, type check, tests
```

The design and implementation plan are in [`docs/superpowers`](docs/superpowers).

## License

[MIT](LICENSE)
