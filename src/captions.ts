export type CaptionEvent = {
  blockId: number;
  speaker: string;
  text: string;
  atMs: number;
};

export type CaptionLine = { speaker: string; text: string; startMs: number };

/** Meet rewrites a caption block while recognition refines it, so the last text per block wins. */
export class CaptionLog {
  readonly #blocks = new Map<number, CaptionLine>();

  add(e: CaptionEvent): void {
    const startMs = this.#blocks.get(e.blockId)?.startMs ?? e.atMs;
    this.#blocks.set(e.blockId, {
      speaker: e.speaker.trim(),
      text: e.text.trim(),
      startMs,
    });
  }

  lines(): CaptionLine[] {
    return [...this.#blocks.values()]
      .filter((line) => line.text !== "")
      .sort((a, b) => a.startMs - b.startMs);
  }
}

function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
}

export function formatTranscript(lines: CaptionLine[]): string {
  return lines
    .map((l) => `[${clock(l.startMs)}] ${l.speaker}: ${l.text}`)
    .join("\n");
}
