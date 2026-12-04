import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { formatTranscript, type CaptionLine } from "./captions.ts";
import { chunkByChars, type Complete } from "./llm.ts";

const REFINE_PROMPT = `You clean up automatic meeting captions.
Each input line is "[hh:mm:ss] Speaker: text".
Fix speech-recognition errors, punctuation and casing. Merge consecutive lines from the same speaker into one turn.
Keep every speaker name exactly as given and keep the first timestamp of each turn.
Never invent, summarise or drop content. Keep the original language.
Output only Markdown lines in the form: **Speaker** [hh:mm:ss]: text`;

const SUMMARY_PROMPT = `You write meeting notes from a transcript.
Output Markdown with exactly these sections:
## Summary
## Decisions
## Action items
Under "## Action items" use "- [ ] Owner: task" lines; write "None" when a section is empty.
Use only facts from the transcript. Keep the transcript's language.`;

const NO_CAPTIONS = "_No captions were captured in this meeting._";

const captionLines = z.array(
  z.object({ speaker: z.string(), text: z.string(), startMs: z.number() }),
);

async function readCaptions(dir: string): Promise<CaptionLine[]> {
  let text: string;
  try {
    text = await readFile(join(dir, "captions.raw.json"), "utf8");
  } catch (err) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT")
      return [];
    throw err;
  }
  return captionLines.parse(JSON.parse(text));
}

async function writeAtomic(path: string, content: string): Promise<void> {
  await writeFile(`${path}.tmp`, content);
  await rename(`${path}.tmp`, path);
}

async function refineTranscript(
  lines: CaptionLine[],
  complete: Complete,
  maxChunkChars: number,
): Promise<string> {
  const chunks = chunkByChars(
    formatTranscript(lines).split("\n"),
    maxChunkChars,
  );
  const parts: string[] = [];
  for (const chunk of chunks) {
    parts.push((await complete(REFINE_PROMPT, chunk.join("\n"))).trim());
  }
  return parts.join("\n");
}

async function summarise(
  transcript: string,
  complete: Complete,
  maxChunkChars: number,
): Promise<string> {
  if (transcript.length <= maxChunkChars) {
    return (await complete(SUMMARY_PROMPT, transcript)).trim();
  }
  const partials: string[] = [];
  for (const chunk of chunkByChars(transcript.split("\n"), maxChunkChars)) {
    partials.push((await complete(SUMMARY_PROMPT, chunk.join("\n"))).trim());
  }
  const combined = `These are notes from consecutive parts of one meeting. Merge them into one set of notes.\n\n${partials.join("\n\n---\n\n")}`;
  return (await complete(SUMMARY_PROMPT, combined)).trim();
}

/** Writes transcript.md and summary.md for a session folder; writes nothing if the LLM fails. */
export async function refineSession(
  dir: string,
  complete: Complete,
  maxChunkChars: number,
): Promise<void> {
  const lines = await readCaptions(dir);
  if (lines.length === 0) {
    await writeAtomic(join(dir, "transcript.md"), `${NO_CAPTIONS}\n`);
    return;
  }
  const transcript = await refineTranscript(lines, complete, maxChunkChars);
  const summary = await summarise(transcript, complete, maxChunkChars);
  await writeAtomic(join(dir, "transcript.md"), `${transcript}\n`);
  await writeAtomic(join(dir, "summary.md"), `${summary}\n`);
}
