import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Meeting } from "../src/calendar.ts";
import { parseConfig } from "../src/config.ts";
import type { MeetingOptions, BotOutcome } from "../src/meet/bot.ts";
import { recordMeeting, type MeetingRunDeps } from "../src/meetingRun.ts";
import { SessionStore } from "../src/sessions.ts";

const meeting: Meeting = {
  key: "uid@2026-12-04T10:00:00.000Z",
  title: "Weekly Sync",
  meetUrl: "https://meet.google.com/abc-defg-hij",
  start: new Date("2026-12-04T10:00:00Z"),
  end: new Date("2026-12-04T11:00:00Z"),
};

type Bot = (o: MeetingOptions) => Promise<BotOutcome>;

function setup(bot: Bot, stopError: string | null = null) {
  const dataDir = mkdtempSync(join(tmpdir(), "munshi-run-"));
  const cfg = parseConfig(
    `name: T\nemail: t@example.com\ndataDir: ${dataDir}\nupload:\n  remote: r\nllm:\n  provider: ollama\n  model: m\n`,
    { DASHBOARD_PASSWORD: "pw" },
  );
  const store = new SessionStore(dataDir, () => undefined);
  const recorder = { started: 0, stopped: 0 };
  const deps: MeetingRunDeps = {
    cfg,
    store,
    log: () => undefined,
    runMeeting: bot,
    startRecording: () => {
      recorder.started++;
      return {
        async stop() {
          recorder.stopped++;
          return stopError;
        },
      };
    },
  };
  return { deps, store, recorder };
}

test("not_admitted_marks_join_failed", async () => {
  const { deps, store, recorder } = setup(async () => ({
    kind: "not-admitted",
  }));
  assert.equal(await recordMeeting(meeting, deps), null);
  const [s] = store.list();
  assert.equal(s?.status.state, "failed");
  assert.equal(recorder.started, 0);
});

test("bot_crash_before_admission_marks_join_failed", async () => {
  const { deps, store } = setup(async () => {
    throw new Error("Chromium failed to launch");
  });
  assert.equal(await recordMeeting(meeting, deps), null);
  assert.deepEqual(store.list()[0]?.status, {
    state: "failed",
    step: "join",
    error: "Chromium failed to launch",
  });
});

test("records_captions_and_returns_the_session", async () => {
  const { deps, store, recorder } = setup(async (o) => {
    o.onAdmitted();
    o.onCaption({ blockId: 1, speaker: "Asha", text: "hello" });
    return { kind: "ended", reason: "alone" };
  });
  const session = await recordMeeting(meeting, deps);
  assert.equal(session?.status.state, "recording");
  assert.equal(recorder.stopped, 1);
  const captions = JSON.parse(
    readFileSync(
      join(store.dir(session?.id ?? ""), "captions.raw.json"),
      "utf8",
    ),
  );
  assert.equal(captions[0].text, "hello");
});

test("bot_crash_after_admission_still_returns_the_recording", async () => {
  const { deps, recorder } = setup(async (o) => {
    o.onAdmitted();
    throw new Error("page crashed");
  });
  const session = await recordMeeting(meeting, deps);
  assert.equal(session?.status.state, "recording");
  assert.equal(recorder.stopped, 1);
});

test("ffmpeg_failure_is_recorded_on_the_session", async () => {
  const { deps, store } = setup(async (o) => {
    o.onAdmitted();
    return { kind: "ended", reason: "meeting-ended" };
  }, "ffmpeg exited with code 1");
  const session = await recordMeeting(meeting, deps);
  assert.equal(session?.recordError, "ffmpeg exited with code 1");
  assert.equal(
    store.get(session?.id ?? "")?.recordError,
    "ffmpeg exited with code 1",
  );
});

test("uses_the_configured_time_zone_for_the_folder", async () => {
  const { deps, store } = setup(async () => ({ kind: "not-admitted" }));
  await recordMeeting(meeting, {
    ...deps,
    cfg: { ...deps.cfg, timeZone: "Asia/Kolkata" },
  });
  assert.equal(store.list()[0]?.id, "2026-12-04 15-30 Weekly Sync");
});
