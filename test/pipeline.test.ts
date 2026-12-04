import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  finishSession,
  MAX_UPLOAD_ATTEMPTS,
  recoverOnStartup,
  retryRefine,
  type PipelineDeps,
} from "../src/pipeline.ts";
import {
  SessionStore,
  type Session,
  type SessionStatus,
} from "../src/sessions.ts";

const noLog = () => undefined;

function setup(status: SessionStatus, overrides: Partial<Session> = {}) {
  const store = new SessionStore(
    mkdtempSync(join(tmpdir(), "munshi-pipe-")),
    noLog,
  );
  const created = store.create(
    {
      key: "uid@2026-12-04T10:00:00.000Z",
      title: "Weekly Sync",
      meetUrl: "https://meet.google.com/abc-defg-hij",
      startedAt: "2026-12-04T10:00:00.000Z",
    },
    "2026-12-04 10-00 Weekly Sync",
  );
  const session: Session = { ...created, ...overrides, status };
  store.save(session);
  const dir = store.dir(session.id);
  writeFileSync(join(dir, "recording.mp4"), "video");
  writeFileSync(join(dir, "captions.raw.json"), "[]");
  return { store, session, dir };
}

function deps(
  store: SessionStore,
  opts: { refine?: Error; upload?: Error } = {},
) {
  const calls = { refine: 0, upload: [] as string[] };
  const d: PipelineDeps = {
    store,
    refine: async () => {
      calls.refine++;
      if (opts.refine) throw opts.refine;
    },
    upload: async (_dir, name) => {
      calls.upload.push(name);
      if (opts.upload) throw opts.upload;
      return `gdrive:Munshi/${name}`;
    },
  };
  return { d, calls };
}

test("finishes_recording_to_done_and_deletes_only_the_recording", async () => {
  const { store, session, dir } = setup({ state: "recording" });
  const { d, calls } = deps(store);
  const done = await finishSession(session, d);
  assert.deepEqual(done.status, {
    state: "done",
    uploadedTo: "gdrive:Munshi/2026-12-04 10-00 Weekly Sync",
  });
  assert.equal(calls.refine, 1);
  assert.equal(existsSync(join(dir, "recording.mp4")), false);
  assert.equal(existsSync(join(dir, "captions.raw.json")), true);
  assert.deepEqual(store.get(session.id)?.status, done.status);
});

test("keeps_files_when_upload_fails", async () => {
  const { store, session, dir } = setup({ state: "recording" });
  const { d } = deps(store, { upload: new Error("network down") });
  const result = await finishSession(session, d);
  assert.deepEqual(result.status, {
    state: "failed",
    step: "upload",
    error: "network down",
  });
  assert.equal(result.uploadAttempts, 1);
  assert.equal(existsSync(join(dir, "recording.mp4")), true);
  assert.equal(store.get(session.id)?.uploadAttempts, 1);
});

test("retrying_a_failed_upload_skips_refine", async () => {
  const { store, session } = setup(
    { state: "failed", step: "upload", error: "x" },
    { uploadAttempts: 3 },
  );
  const { d, calls } = deps(store);
  const result = await finishSession(session, d);
  assert.equal(calls.refine, 0);
  assert.equal(result.status.state, "done");
});

test("uploads_raw_when_refine_fails", async () => {
  const { store, session } = setup({ state: "recording" });
  const { d, calls } = deps(store, { refine: new Error("boom") });
  const result = await finishSession(session, d);
  assert.equal(calls.upload.length, 1);
  assert.equal(result.status.state, "done");
  assert.equal(result.refineError, "boom");
});

test("retry_refine_reuploads", async () => {
  const { store, session } = setup(
    { state: "done", uploadedTo: "gdrive:x" },
    { refineError: "boom" },
  );
  const { d, calls } = deps(store);
  const result = await retryRefine(session, d);
  assert.equal(calls.refine, 1);
  assert.equal(calls.upload.length, 1);
  assert.equal(result.refineError, null);
  assert.equal(result.status.state, "done");
});

test("recovers_interrupted_sessions", () => {
  const store = new SessionStore(
    mkdtempSync(join(tmpdir(), "munshi-recover-")),
    noLog,
  );
  const make = (id: string, status: SessionStatus, uploadAttempts = 0) => {
    const s = store.create(
      {
        key: id,
        title: id,
        meetUrl: "https://meet.google.com/abc-defg-hij",
        startedAt: "2026-12-04T10:00:00.000Z",
      },
      id,
    );
    store.save({ ...s, status, uploadAttempts });
  };
  make("joining", { state: "joining" });
  make("recording", { state: "recording" });
  make("refining", { state: "refining" });
  make("uploading", { state: "uploading" });
  make("retry", { state: "failed", step: "upload", error: "x" }, 1);
  make(
    "gave-up",
    { state: "failed", step: "upload", error: "x" },
    MAX_UPLOAD_ATTEMPTS,
  );
  make("done", { state: "done", uploadedTo: "gdrive:x" });

  const pending = recoverOnStartup(store)
    .map((s) => s.id)
    .sort();
  assert.deepEqual(pending, ["recording", "refining", "retry", "uploading"]);
  assert.deepEqual(store.get("joining")?.status, {
    state: "failed",
    step: "join",
    error: "interrupted by restart",
  });
});

test("store_avoids_id_collisions", () => {
  const store = new SessionStore(
    mkdtempSync(join(tmpdir(), "munshi-ids-")),
    noLog,
  );
  const fields = {
    key: "k",
    title: "t",
    meetUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-12-04T10:00:00.000Z",
  };
  const a = store.create(fields, "same");
  const b = store.create({ ...fields, key: "k2" }, "same");
  assert.equal(a.id, "same");
  assert.equal(b.id, "same (2)");
});

test("store_lists_newest_first", () => {
  const store = new SessionStore(
    mkdtempSync(join(tmpdir(), "munshi-list-")),
    noLog,
  );
  const base = {
    key: "k",
    title: "t",
    meetUrl: "https://meet.google.com/abc-defg-hij",
  };
  store.create({ ...base, startedAt: "2026-12-01T10:00:00.000Z" }, "old");
  store.create({ ...base, startedAt: "2026-12-04T10:00:00.000Z" }, "new");
  assert.deepEqual(
    store.list().map((s) => s.id),
    ["new", "old"],
  );
});

test("store_skips_and_reports_unreadable_sessions", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "munshi-corrupt-"));
  const problems: string[] = [];
  const store = new SessionStore(dataDir, (_level, msg, ctx) =>
    problems.push(`${msg} ${String(ctx?.id)}`),
  );
  store.create(
    {
      key: "k",
      title: "t",
      meetUrl: "https://meet.google.com/abc-defg-hij",
      startedAt: "2026-12-04T10:00:00.000Z",
    },
    "good",
  );
  store.create(
    {
      key: "k2",
      title: "t",
      meetUrl: "https://meet.google.com/abc-defg-hij",
      startedAt: "2026-12-04T10:00:00.000Z",
    },
    "bad",
  );
  writeFileSync(join(store.dir("bad"), "session.json"), "{ not json");
  assert.deepEqual(
    store.list().map((s) => s.id),
    ["good"],
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", /bad/);
});
