import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runCommand,
  sessionFolderName,
  uploadSession,
  UploadError,
  type RunCommand,
} from "../src/upload.ts";

function fakeRun(
  code: number,
  stderr = "",
): { run: RunCommand; calls: [string, string[]][] } {
  const calls: [string, string[]][] = [];
  const run: RunCommand = async (cmd, args) => {
    calls.push([cmd, args]);
    return { code, stderr };
  };
  return { run, calls };
}

test("builds_rclone_args", async () => {
  const { run, calls } = fakeRun(0);
  const dest = await uploadSession(
    "/data/sessions/x",
    "gdrive",
    "Munshi",
    "2026-12-04 10-00 Sync",
    run,
  );
  assert.equal(dest, "gdrive:Munshi/2026-12-04 10-00 Sync");
  assert.deepEqual(calls, [
    [
      "rclone",
      [
        "copy",
        "/data/sessions/x",
        "gdrive:Munshi/2026-12-04 10-00 Sync",
        "--exclude",
        "session.json",
      ],
    ],
  ]);
});

test("throws_upload_error_on_nonzero_exit", async () => {
  const { run } = fakeRun(1, "didn't find section in config file");
  await assert.rejects(
    uploadSession("/d", "gdrive", "Munshi", "n", run),
    (e) => e instanceof UploadError && /didn't find section/.test(e.message),
  );
});

test("sanitizes_folder_name", () => {
  const start = new Date("2026-12-04T10:00:00Z");
  assert.equal(
    sessionFolderName(start, "Q4: plan/review?", "UTC"),
    "2026-12-04 10-00 Q4 plan review",
  );
});

test("formats_in_given_timezone", () => {
  const start = new Date("2026-12-04T04:30:00Z");
  assert.equal(
    sessionFolderName(start, "Standup", "Asia/Kolkata"),
    "2026-12-04 10-00 Standup",
  );
});

test("falls_back_when_title_is_empty_after_sanitizing", () => {
  const start = new Date("2026-12-04T10:00:00Z");
  assert.equal(
    sessionFolderName(start, "///", "UTC"),
    "2026-12-04 10-00 Meeting",
  );
});

test("run_command_reports_exit_code_and_stderr", async () => {
  const result = await runCommand("node", [
    "-e",
    "process.stderr.write('bad'); process.exit(2)",
  ]);
  assert.deepEqual(result, { code: 2, stderr: "bad" });
});

test("run_command_reports_missing_binary", async () => {
  const result = await runCommand("munshi-no-such-binary", []);
  assert.notEqual(result.code, 0);
  assert.match(result.stderr, /ENOENT/);
});

test("caps_long_titles_to_a_safe_folder_name", () => {
  const start = new Date("2026-12-04T10:00:00Z");
  const name = sessionFolderName(start, "साप्ताहिक बैठक ".repeat(20), "UTC");
  assert.ok(
    Buffer.byteLength(name, "utf8") <= 200,
    `${Buffer.byteLength(name)} bytes`,
  );
  assert.ok(name.startsWith("2026-12-04 10-00 साप्ताहिक"));
  assert.equal(name, name.trim());
});
