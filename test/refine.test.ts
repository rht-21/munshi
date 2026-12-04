import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CaptionLine } from "../src/captions.ts";
import type { Complete } from "../src/llm.ts";
import { refineSession } from "../src/refine.ts";

function sessionDir(lines: CaptionLine[]): string {
  const dir = mkdtempSync(join(tmpdir(), "munshi-refine-"));
  writeFileSync(join(dir, "captions.raw.json"), JSON.stringify(lines));
  return dir;
}

type Call = { system: string; user: string };

function fakeLlm(reply: (call: Call, index: number) => string): {
  complete: Complete;
  calls: Call[];
} {
  const calls: Call[] = [];
  const complete: Complete = async (system, user) => {
    calls.push({ system, user });
    return reply({ system, user }, calls.length - 1);
  };
  return { complete, calls };
}

const isSummaryCall = (c: Call) => c.system.includes("## Action items");

const lines: CaptionLine[] = [
  { speaker: "Asha", text: "hello every one", startMs: 1000 },
  { speaker: "Ben", text: "hi asha", startMs: 4000 },
  { speaker: "Asha", text: "lets start", startMs: 8000 },
];

test("writes_transcript_and_summary", async () => {
  const dir = sessionDir(lines);
  const { complete, calls } = fakeLlm((c) =>
    isSummaryCall(c) ? "SUMMARY" : "REFINED",
  );
  await refineSession(dir, complete, 10_000);
  assert.equal(readFileSync(join(dir, "transcript.md"), "utf8"), "REFINED\n");
  assert.equal(readFileSync(join(dir, "summary.md"), "utf8"), "SUMMARY\n");
  const refineCall = calls.find((c) => !isSummaryCall(c));
  assert.match(refineCall?.user ?? "", /\[00:00:01\] Asha: hello every one/);
  assert.equal(calls.filter(isSummaryCall)[0]?.user, "REFINED");
});

test("refines_each_chunk_in_order", async () => {
  const dir = sessionDir(lines);
  const { complete, calls } = fakeLlm((c, i) =>
    isSummaryCall(c) ? "S" : `part${i}`,
  );
  await refineSession(dir, complete, 30);
  const refineCalls = calls.filter((c) => !isSummaryCall(c));
  assert.equal(refineCalls.length, 3);
  assert.equal(
    readFileSync(join(dir, "transcript.md"), "utf8"),
    "part0\npart1\npart2\n",
  );
});

test("summarises_chunk_summaries_when_transcript_is_long", async () => {
  const dir = sessionDir(lines);
  const { complete, calls } = fakeLlm((c, i) =>
    isSummaryCall(c) ? `sum${i}` : "x".repeat(20),
  );
  await refineSession(dir, complete, 30);
  const summaryCalls = calls.filter(isSummaryCall);
  assert.ok(summaryCalls.length > 1, "chunk summaries plus a final summary");
  const final = summaryCalls.at(-1);
  assert.match(final?.user ?? "", /sum/);
  assert.equal(
    readFileSync(join(dir, "summary.md"), "utf8"),
    `sum${calls.length - 1}\n`,
  );
});

test("skips_llm_when_no_captions", async () => {
  const dir = sessionDir([]);
  const { complete, calls } = fakeLlm(() => "unused");
  await refineSession(dir, complete, 10_000);
  assert.equal(calls.length, 0);
  assert.equal(
    readFileSync(join(dir, "transcript.md"), "utf8"),
    "_No captions were captured in this meeting._\n",
  );
  assert.equal(existsSync(join(dir, "summary.md")), false);
});

test("throws_when_llm_fails_and_leaves_no_partial_files", async () => {
  const dir = sessionDir(lines);
  const complete: Complete = async () => {
    throw new Error("boom");
  };
  await assert.rejects(refineSession(dir, complete, 10_000), /boom/);
  assert.deepEqual(readdirSync(dir), ["captions.raw.json"]);
});

test("missing_captions_file_counts_as_no_captions", async () => {
  const dir = mkdtempSync(join(tmpdir(), "munshi-refine-"));
  const { complete, calls } = fakeLlm(() => "unused");
  await refineSession(dir, complete, 10_000);
  assert.equal(calls.length, 0);
  assert.ok(existsSync(join(dir, "transcript.md")));
});
