import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Meeting } from "./calendar.ts";
import { CaptionLog } from "./captions.ts";
import type { Config } from "./config.ts";
import type { Log } from "./log.ts";
import { runMeeting } from "./meet/bot.ts";
import { startRecording, type Recording } from "./recorder.ts";
import type { Session, SessionStore } from "./sessions.ts";
import { sessionFolderName } from "./upload.ts";

export type MeetingRunDeps = {
  cfg: Config;
  store: SessionStore;
  timeZone: string;
  log: Log;
};

const CAPTION_FLUSH_MS = 10_000;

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
    sessionFolderName(m.start, m.title, deps.timeZone),
  );
  const dir = store.dir(session.id);
  const captions = new CaptionLog();
  const flushCaptions = () =>
    writeFileSync(
      join(dir, "captions.raw.json"),
      JSON.stringify(captions.lines()),
    );
  // Assigned inside the onAdmitted callback, so held in an object TypeScript does not narrow.
  const active: { recording: Recording | null; startedAt: number } = {
    recording: null,
    startedAt: 0,
  };
  const flushTimer = setInterval(flushCaptions, CAPTION_FLUSH_MS);
  log("info", "Joining meeting", { session: session.id });
  try {
    const outcome = await runMeeting({
      meetUrl: m.meetUrl,
      botName: cfg.botName,
      captionLanguage: cfg.captionLanguage,
      timing: cfg.timing,
      video: cfg.video,
      profileDir: join(cfg.dataDir, "chrome-profile"),
      log,
      onAdmitted() {
        active.recording = startRecording(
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
    log("info", "Bot left the meeting", { session: session.id, outcome });
    if (active.recording === null) {
      const error =
        outcome.kind === "join-error"
          ? outcome.message
          : "not admitted before the lobby timeout";
      session = {
        ...session,
        status: { state: "failed", step: "join", error },
      };
      store.save(session);
      return null;
    }
    return session;
  } finally {
    clearInterval(flushTimer);
    await active.recording?.stop();
    flushCaptions();
  }
}
