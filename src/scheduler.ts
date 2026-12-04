import { isJoinableNow, meetingsBetween, type Meeting } from "./calendar.ts";
import type { Log } from "./log.ts";
import type { Session } from "./sessions.ts";

export type SchedulerDeps = {
  fetchCalendar(): Promise<string | null>;
  /** Resolves when the bot has left; returns the recorded session, or null if it never got in. */
  startMeeting(m: Meeting): Promise<Session | null>;
  finish(s: Session): Promise<Session>;
  retryable(): Session[];
  sessions(): Session[];
  skippedKeys(): Set<string>;
  email: string;
  leadMs: number;
  log: Log;
};

/** First joinable meeting (candidates sorted by start) that has no session yet and is not skipped. */
export function pickMeeting(
  candidates: Meeting[],
  sessions: Session[],
  skippedKeys: Set<string>,
  now: Date,
  leadMs: number,
): Meeting | null {
  const seen = new Set(sessions.map((s) => s.key));
  return (
    candidates.find(
      (m) =>
        isJoinableNow(m, now, leadMs) &&
        !seen.has(m.key) &&
        !skippedKeys.has(m.key),
    ) ?? null
  );
}

/** Two lanes: one meeting at a time, and post-meeting work (refine/upload) that never blocks joining. */
export class Scheduler {
  readonly #deps: SchedulerDeps;
  readonly #queue: Session[] = [];
  readonly #conflictsLogged = new Set<string>();
  #busy = false;
  #finishing = false;

  constructor(deps: SchedulerDeps) {
    this.#deps = deps;
  }

  get busy(): boolean {
    return this.#busy;
  }

  enqueue(sessions: Session[]): void {
    this.#queue.push(...sessions);
  }

  joinNow(m: Meeting): boolean {
    if (this.#busy) return false;
    this.#start(m);
    return true;
  }

  async tick(now: Date): Promise<void> {
    this.#drainInBackground();
    const meetings = await this.#upcoming(now);
    const next = pickMeeting(
      meetings,
      this.#deps.sessions(),
      this.#deps.skippedKeys(),
      now,
      this.#deps.leadMs,
    );
    if (!next) return;
    if (!this.#busy) {
      this.#start(next);
    } else if (!this.#conflictsLogged.has(next.key)) {
      this.#conflictsLogged.add(next.key);
      this.#deps.log(
        "warn",
        "Skipping meeting: conflict with the meeting being recorded",
        { key: next.key, title: next.title },
      );
    }
  }

  async #upcoming(now: Date): Promise<Meeting[]> {
    try {
      const ics = await this.#deps.fetchCalendar();
      if (ics === null) return [];
      return meetingsBetween(
        ics,
        now,
        new Date(now.getTime() + this.#deps.leadMs),
        this.#deps.email,
      );
    } catch (err) {
      this.#deps.log("error", "Could not read the calendar", {
        error: err instanceof Error ? err.message : String(err),
      });
      return [];
    }
  }

  /** Runs a job that needs the bot's browser; refused while a meeting or another job holds it. */
  occupy(label: string, job: () => Promise<void>): boolean {
    if (this.#busy) return false;
    this.#busy = true;
    job()
      .catch((err: unknown) => {
        this.#deps.log("error", `${label} failed`, {
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        this.#busy = false;
      });
    return true;
  }

  #start(m: Meeting): void {
    this.occupy(`Meeting ${m.key}`, async () => {
      const recorded = await this.#deps.startMeeting(m);
      if (recorded) this.#queue.push(recorded);
    });
  }

  #drainInBackground(): void {
    if (this.#finishing) return;
    this.#finishing = true;
    this.#drain()
      .catch((err: unknown) => {
        this.#deps.log("error", "Finishing sessions failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        this.#finishing = false;
      });
  }

  async #drain(): Promise<void> {
    const work = new Map<string, Session>();
    // retryable() may throw; read it before taking the queue so queued sessions are not lost.
    const retryable = this.#deps.retryable();
    for (const s of [...this.#queue.splice(0), ...retryable]) {
      if (!work.has(s.id)) work.set(s.id, s);
    }
    for (const s of work.values()) await this.#deps.finish(s);
  }
}
