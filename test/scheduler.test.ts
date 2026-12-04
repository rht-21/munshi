import { test } from "node:test";
import assert from "node:assert/strict";
import type { Meeting } from "../src/calendar.ts";
import {
  pickMeeting,
  Scheduler,
  type SchedulerDeps,
} from "../src/scheduler.ts";
import type { Session } from "../src/sessions.ts";

const ME = "me@example.com";
const now = new Date("2026-12-04T10:00:30Z");

function meeting(key: string, startIso: string): Meeting {
  const start = new Date(startIso);
  return {
    key,
    title: key,
    meetUrl: "https://meet.google.com/abc-defg-hij",
    start,
    end: new Date(start.getTime() + 3_600_000),
  };
}

function session(key: string, id = key): Session {
  return {
    id,
    key,
    title: key,
    meetUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-12-04T10:00:00.000Z",
    uploadAttempts: 0,
    refineError: null,
    recordError: null,
    status: { state: "recording" },
  };
}

function ics(...events: [uid: string, start: string][]): string {
  const body = events.flatMap(([uid, start]) => [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    "DTSTAMP:20261201T000000Z",
    `SUMMARY:${uid}`,
    `DTSTART:${start}`,
    "DURATION:PT1H",
    "LOCATION:https://meet.google.com/abc-defg-hij",
    `ORGANIZER:mailto:${ME}`,
    "END:VEVENT",
  ]);
  return ["BEGIN:VCALENDAR", "VERSION:2.0", ...body, "END:VCALENDAR"].join(
    "\r\n",
  );
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness(overrides: Partial<SchedulerDeps> = {}) {
  const started: string[] = [];
  const finished: string[] = [];
  const logs: string[] = [];
  const deps: SchedulerDeps = {
    fetchCalendar: async () => ics(["a", "20261204T100000Z"]),
    startMeeting: async (m) => {
      started.push(m.key);
      return session(m.key);
    },
    finish: async (s) => {
      finished.push(s.id);
      return s;
    },
    retryable: () => [],
    sessions: () => [],
    skippedKeys: () => new Set(),
    email: ME,
    leadMs: 60_000,
    log: (_level, msg) => logs.push(msg),
    ...overrides,
  };
  return { scheduler: new Scheduler(deps), started, finished, logs };
}

test("picks_earliest_joinable", () => {
  const picked = pickMeeting(
    [
      meeting("late", "2026-12-04T10:00:00Z"),
      meeting("early", "2026-12-04T09:30:00Z"),
      meeting("future", "2026-12-04T12:00:00Z"),
    ].sort((a, b) => a.start.getTime() - b.start.getTime()),
    [],
    new Set(),
    now,
    60_000,
  );
  assert.equal(picked?.key, "early");
});

test("does_not_start_same_event_twice", () => {
  const m = meeting("a", "2026-12-04T10:00:00Z");
  assert.equal(pickMeeting([m], [session("a")], new Set(), now, 60_000), null);
});

test("respects_skip", () => {
  const m = meeting("a", "2026-12-04T10:00:00Z");
  assert.equal(pickMeeting([m], [], new Set(["a"]), now, 60_000), null);
});

test("tick_starts_joinable_calendar_meeting", async () => {
  const { scheduler, started } = harness();
  await scheduler.tick(now);
  assert.deepEqual(started, ["a@2026-12-04T10:00:00.000Z"]);
});

test("finishes_recorded_session_on_next_tick", async () => {
  const { scheduler, finished } = harness();
  await scheduler.tick(now);
  await flush();
  assert.equal(scheduler.busy, false);
  await scheduler.tick(now);
  await flush();
  assert.deepEqual(finished, ["a@2026-12-04T10:00:00.000Z"]);
});

test("skips_and_logs_conflict_while_busy", async () => {
  const { scheduler, started, logs } = harness({
    fetchCalendar: async () =>
      ics(["a", "20261204T095900Z"], ["b", "20261204T100000Z"]),
    startMeeting: (m) => {
      started.push(m.key);
      return new Promise<Session | null>(() => {});
    },
  });
  await scheduler.tick(now);
  await scheduler.tick(now);
  await scheduler.tick(now);
  assert.equal(started.length, 1);
  assert.equal(logs.filter((l) => l.includes("conflict")).length, 1);
});

test("join_now_refuses_while_busy", async () => {
  const { scheduler } = harness({
    startMeeting: () => new Promise<Session | null>(() => {}),
  });
  assert.equal(scheduler.joinNow(meeting("x", "2026-12-04T10:00:00Z")), true);
  assert.equal(scheduler.joinNow(meeting("y", "2026-12-04T10:00:00Z")), false);
});

test("tick_survives_calendar_error", async () => {
  const { scheduler, logs } = harness({
    fetchCalendar: async () => {
      throw new Error("HTTP 404");
    },
  });
  await scheduler.tick(now);
  assert.ok(logs.some((l) => l.includes("calendar")));
});

test("retries_failed_uploads_while_in_a_meeting", async () => {
  const { scheduler, finished } = harness({
    startMeeting: () => new Promise<Session | null>(() => {}),
    retryable: () => [session("old", "old-session")],
  });
  await scheduler.tick(now);
  await flush();
  assert.equal(scheduler.busy, true);
  assert.deepEqual(finished, ["old-session"]);
});

test("enqueued_sessions_are_finished", async () => {
  const { scheduler, finished } = harness({ fetchCalendar: async () => null });
  scheduler.enqueue([session("recovered")]);
  await scheduler.tick(now);
  await flush();
  assert.deepEqual(finished, ["recovered"]);
});

test("drain_finishes_each_session_once", async () => {
  const failed = session("f", "failed-session");
  const { scheduler, finished } = harness({
    fetchCalendar: async () => null,
    retryable: () => [failed],
  });
  scheduler.enqueue([failed]);
  await scheduler.tick(now);
  await flush();
  assert.deepEqual(finished, ["failed-session"]);
});

test("occupy_blocks_meetings_until_the_job_ends", async () => {
  let release: () => void = () => undefined;
  const { scheduler, started } = harness();
  const accepted = scheduler.occupy(
    "sign-in",
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  assert.equal(accepted, true);
  assert.equal(
    scheduler.occupy("again", async () => undefined),
    false,
  );
  assert.equal(scheduler.joinNow(meeting("x", "2026-12-04T10:00:00Z")), false);
  await scheduler.tick(now);
  assert.deepEqual(started, []);
  release();
  await flush();
  assert.equal(scheduler.busy, false);
});
