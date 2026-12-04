import { test } from "node:test";
import assert from "node:assert/strict";
import { CaptionLog, formatTranscript } from "../src/captions.ts";

test("keeps_latest_text_per_block", () => {
  const log = new CaptionLog();
  log.add({ blockId: 1, speaker: "Asha", text: "Hel", atMs: 1000 });
  log.add({ blockId: 1, speaker: "Asha", text: "Hello", atMs: 1500 });
  log.add({ blockId: 1, speaker: "Asha", text: "Hello there", atMs: 2000 });
  assert.deepEqual(log.lines(), [
    { speaker: "Asha", text: "Hello there", startMs: 1000 },
  ]);
});

test("orders_lines_by_first_seen", () => {
  const log = new CaptionLog();
  log.add({ blockId: 2, speaker: "Ben", text: "First", atMs: 100 });
  log.add({ blockId: 1, speaker: "Asha", text: "Second", atMs: 200 });
  log.add({ blockId: 2, speaker: "Ben", text: "First, edited", atMs: 300 });
  assert.deepEqual(
    log.lines().map((l) => l.text),
    ["First, edited", "Second"],
  );
});

test("drops_blank_blocks", () => {
  const log = new CaptionLog();
  log.add({ blockId: 1, speaker: "Asha", text: "  ", atMs: 0 });
  log.add({ blockId: 2, speaker: "Ben", text: "Hi", atMs: 10 });
  assert.deepEqual(
    log.lines().map((l) => l.speaker),
    ["Ben"],
  );
});

test("trims_text", () => {
  const log = new CaptionLog();
  log.add({ blockId: 1, speaker: " Asha ", text: " hi ", atMs: 0 });
  assert.deepEqual(log.lines(), [{ speaker: "Asha", text: "hi", startMs: 0 }]);
});

test("formats_timestamps", () => {
  assert.equal(
    formatTranscript([
      { speaker: "Asha", text: "hi", startMs: 3_723_000 },
      { speaker: "Ben", text: "yo", startMs: 999 },
    ]),
    "[01:02:03] Asha: hi\n[00:00:00] Ben: yo",
  );
});

test("keeps_text_when_meet_replaces_a_block", () => {
  const log = new CaptionLog();
  log.add({ blockId: 1, speaker: "Rohit", text: "New", atMs: 1000 });
  log.add({
    blockId: 1,
    speaker: "Rohit",
    text: "New arrivals are in.",
    atMs: 2000,
  });
  log.add({ blockId: 1, speaker: "Rohit", text: "To you, right?", atMs: 9000 });
  log.add({
    blockId: 1,
    speaker: "Rohit",
    text: "To you, right? Book on things.",
    atMs: 10000,
  });
  assert.deepEqual(log.lines(), [
    { speaker: "Rohit", text: "New arrivals are in.", startMs: 1000 },
    { speaker: "Rohit", text: "To you, right? Book on things.", startMs: 9000 },
  ]);
});

test("small_corrections_update_the_same_line", () => {
  const log = new CaptionLog();
  log.add({ blockId: 1, speaker: "Asha", text: "Their going home", atMs: 0 });
  log.add({
    blockId: 1,
    speaker: "Asha",
    text: "They're going home now",
    atMs: 500,
  });
  assert.deepEqual(log.lines(), [
    { speaker: "Asha", text: "They're going home now", startMs: 0 },
  ]);
});
