export type CaptionEvent = {
  blockId: number;
  speaker: string;
  text: string;
  atMs: number;
};

export type CaptionLine = { speaker: string; text: string; startMs: number };

/** Meet rewrites a caption block while it refines recognition, and later replaces its text with the next sentence. */
export class CaptionLog {
  readonly #lines: CaptionLine[] = [];
  readonly #current = new Map<number, CaptionLine>();

  add(e: CaptionEvent): void {
    const text = e.text.trim();
    const current = this.#current.get(e.blockId);
    if (current && (current.text === "" || continues(current.text, text))) {
      current.text = text;
      current.speaker = e.speaker.trim();
      return;
    }
    const line = { speaker: e.speaker.trim(), text, startMs: e.atMs };
    this.#lines.push(line);
    this.#current.set(e.blockId, line);
  }

  lines(): CaptionLine[] {
    return this.#lines
      .filter((line) => line.text !== "")
      .map((line) => ({ ...line }))
      .sort((a, b) => a.startMs - b.startMs);
  }
}

// Refinements keep the start of the sentence; a replacement starts somewhere else.
const PREFIX = 3;
function continues(previous: string, next: string): boolean {
  return (
    next.slice(0, PREFIX).toLowerCase() ===
    previous.slice(0, PREFIX).toLowerCase()
  );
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
