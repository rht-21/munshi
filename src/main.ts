import { join } from "node:path";
import { fetchIcs, meetingsBetween, type Meeting } from "./calendar.ts";
import { loadConfig, type Config } from "./config.ts";
import { createDashboard } from "./dashboard.ts";
import { createCompleter } from "./llm.ts";
import { log } from "./log.ts";
import { openSignInBrowser, runMeeting } from "./meet/bot.ts";
import { recordMeeting } from "./meetingRun.ts";
import { startRecording } from "./recorder.ts";
import {
  finishSession,
  isRetryableUpload,
  recoverOnStartup,
  retryRefine,
  type PipelineDeps,
} from "./pipeline.ts";
import { refineSession } from "./refine.ts";
import { Scheduler } from "./scheduler.ts";
import { SessionStore, type Session } from "./sessions.ts";
import { SkipList } from "./skips.ts";
import { runCommand, uploadSession } from "./upload.ts";

const CALENDAR_CACHE_MS = 60_000;
const DASHBOARD_HORIZON_MS = 24 * 60 * 60_000;
const VNC_PORT = 6080;

/** Dashboard refreshes and scheduler ticks share one calendar fetch per minute. */
function cachedCalendar(url: string | null): () => Promise<string | null> {
  let cached: { at: number; text: string } | null = null;
  return async () => {
    if (url === null) return null;
    if (cached === null || Date.now() - cached.at > CALENDAR_CACHE_MS) {
      cached = { at: Date.now(), text: await fetchIcs(url) };
    }
    return cached.text;
  };
}

function adhocMeeting(meetUrl: string, cfg: Config): Meeting {
  const now = new Date();
  const code = meetUrl.slice(meetUrl.lastIndexOf("/") + 1);
  return {
    key: `adhoc:${now.toISOString()}`,
    title: `Meet ${code}`,
    meetUrl,
    start: now,
    end: new Date(now.getTime() + cfg.timing.maxDurationMs),
  };
}

function main(): void {
  const cfg = loadConfig(process.env.MUNSHI_CONFIG ?? "/app/config.yaml");
  const store = new SessionStore(cfg.dataDir, log);
  const skips = new SkipList(join(cfg.dataDir, "skips.json"));
  const complete = createCompleter(cfg.llm);
  const calendar = cachedCalendar(cfg.calendarIcsUrl);
  const pipeline: PipelineDeps = {
    store,
    refine: (dir) => refineSession(dir, complete, cfg.llm.maxChunkChars),
    upload: (dir, name) =>
      uploadSession(
        dir,
        cfg.upload.remote,
        cfg.upload.folder,
        name,
        runCommand,
      ),
  };

  const scheduler = new Scheduler({
    fetchCalendar: calendar,
    startMeeting: (m) =>
      recordMeeting(m, { cfg, store, log, runMeeting, startRecording }),
    finish: (s) =>
      s.status.state === "done"
        ? retryRefine(s, pipeline)
        : finishSession(s, pipeline),
    retryable: () => store.list().filter(isRetryableUpload),
    sessions: () => store.list(),
    skippedKeys: () => skips.keys(),
    email: cfg.email,
    leadMs: cfg.timing.joinLeadMs,
    log,
  });
  scheduler.enqueue(recoverOnStartup(store));

  const retry = (id: string): boolean => {
    // Looked up in the listing rather than by path, so an id from the URL can never leave the sessions folder.
    const s: Session | undefined = store.list().find((x) => x.id === id);
    const isFailedUpload =
      s?.status.state === "failed" && s.status.step === "upload";
    const isFailedRefine = s?.status.state === "done" && s.refineError !== null;
    if (s === undefined || !(isFailedUpload || isFailedRefine)) return false;
    // A manual retry also re-arms uploads that ran out of automatic attempts.
    const rearmed = { ...s, uploadAttempts: 0 };
    store.save(rearmed);
    scheduler.enqueue([rearmed]);
    return true;
  };

  const dashboard = createDashboard({
    password: cfg.dashboard.password,
    vncPort: VNC_PORT,
    upcoming: async () => {
      const ics = await calendar();
      const now = new Date();
      return ics === null
        ? []
        : meetingsBetween(
            ics,
            now,
            new Date(now.getTime() + DASHBOARD_HORIZON_MS),
            cfg.email,
          );
    },
    sessions: () => store.list(),
    skippedKeys: () => skips.keys(),
    joinNow: (url) =>
      scheduler.joinNow(adhocMeeting(url, cfg)) ? "started" : "busy",
    retry,
    toggleSkip: (key) => skips.toggle(key),
    openSignIn: () =>
      scheduler.occupy("Google sign-in browser", () =>
        openSignInBrowser(join(cfg.dataDir, "chrome-profile")),
      )
        ? "started"
        : "busy",
    log,
  });

  const tick = () => {
    scheduler.tick(new Date()).catch((err: unknown) => {
      log("error", "Scheduler tick failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  };
  const interval = setInterval(tick, cfg.timing.pollIntervalMs);
  tick();
  dashboard.listen(cfg.dashboard.port, () =>
    log("info", "Munshi is running", { dashboardPort: cfg.dashboard.port }),
  );

  // A recording cut short here stays playable (fragmented MP4) and is finished on the next start.
  process.on("SIGTERM", () => {
    log("info", "Shutting down");
    clearInterval(interval);
    dashboard.close();
    process.exit(0);
  });
}

main();
