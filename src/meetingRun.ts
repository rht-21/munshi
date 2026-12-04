import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Meeting } from "./calendar.ts";
import { CaptionLog } from "./captions.ts";
import type { Config } from "./config.ts";
import type { Log } from "./log.ts";
import type { BotOutcome, MeetingOptions } from "./meet/bot.ts";
import type { Recording } from "./recorder.ts";
import type { Session, SessionStore } from "./sessions.ts";
import { sessionFolderName } from "./upload.ts";

export type MeetingRunDeps = {
  cfg: Config;
  store: SessionStore;
  log: Log;
  runMeeting(o: MeetingOptions): Promise<BotOutcome>;
  startRecording(outPath: string, video: Config["video"], log: Log): Recording;
};

const CAPTION_FLUSH_MS = 10_000;

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

function writeCaptions(dir: string, captions: CaptionLog): void {
  const path = join(dir, "captions.raw.json");
  writeFileSync(`${path}.tmp`, JSON.stringify(captions.lines()));
  renameSync(`${path}.tmp`, path);
}

async function runBot(
  m: Meeting,
  deps: MeetingRunDeps,
  hooks: Pick<MeetingOptions, "onAdmitted" | "onCaption">,
): Promise<BotOutcome> {
  const { cfg, log } = deps;
  try {
    return await deps.runMeeting({
      meetUrl: m.meetUrl,
      botName: cfg.botName,
      captionLanguage: cfg.captionLanguage,
      timing: cfg.timing,
      profileDir: join(cfg.dataDir, "chrome-profile"),
      log,
      ...hooks,
    });
  } catch (err) {
    return { kind: "join-error", message: message(err) };
  }
}

/** Joins and records one meeting. Returns the recorded session for post-processing, or null if the bot never got in. */
export async function recordMeeting(
  m: Meeting,
  deps: MeetingRunDeps,
): Promise<Session | null> {
  const { cfg, store, log } = deps;
  let session = store.create(
    {
      key: m.key,
      title: m.title,
      meetUrl: m.meetUrl,
      startedAt: new Date().toISOString(),
    },
    sessionFolderName(m.start, m.title, cfg.timeZone),
  );
  const dir = store.dir(session.id);
  const captions = new CaptionLog();
  // Assigned inside the onAdmitted callback, so held in an object TypeScript does not narrow.
  const active: { recording: Recording | null; startedAt: number } = {
    recording: null,
    startedAt: 0,
  };
  const flushTimer = setInterval(
    () => writeCaptions(dir, captions),
    CAPTION_FLUSH_MS,
  );
  log("info", "Joining meeting", { session: session.id });

  const outcome = await runBot(m, deps, {
    onAdmitted() {
      active.recording = deps.startRecording(
        join(dir, "recording.mp4"),
        cfg.video,
        log,
      );
      active.startedAt = Date.now();
      session = { ...session, status: { state: "recording" } };
      store.save(session);
      log("info", "Admitted; recording", { session: session.id });
    },
    onCaption(e) {
      captions.add({ ...e, atMs: Date.now() - active.startedAt });
    },
  });
  clearInterval(flushTimer);
  log("info", "Bot left the meeting", { session: session.id, outcome });

  if (active.recording === null) {
    const error =
      outcome.kind === "join-error"
        ? outcome.message
        : "not admitted before the lobby timeout";
    store.save({
      ...session,
      status: { state: "failed", step: "join", error },
    });
    return null;
  }
  const recordError = await active.recording.stop();
  writeCaptions(dir, captions);
  session = { ...session, recordError };
  store.save(session);
  return session;
}
