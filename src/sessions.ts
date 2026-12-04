import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export type SessionStatus =
  | { state: "joining" }
  | { state: "recording" }
  | { state: "refining" }
  | { state: "uploading" }
  | { state: "done"; uploadedTo: string }
  | { state: "failed"; step: "join" | "upload"; error: string };

export type Session = {
  id: string;
  key: string;
  title: string;
  meetUrl: string;
  startedAt: string;
  uploadAttempts: number;
  refineError: string | null;
  status: SessionStatus;
};

export type NewSession = Pick<
  Session,
  "key" | "title" | "meetUrl" | "startedAt"
>;

const sessionSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  meetUrl: z.string(),
  startedAt: z.string(),
  uploadAttempts: z.number().int().nonnegative(),
  refineError: z.string().nullable(),
  status: z.discriminatedUnion("state", [
    z.object({ state: z.literal("joining") }),
    z.object({ state: z.literal("recording") }),
    z.object({ state: z.literal("refining") }),
    z.object({ state: z.literal("uploading") }),
    z.object({ state: z.literal("done"), uploadedTo: z.string() }),
    z.object({
      state: z.literal("failed"),
      step: z.enum(["join", "upload"]),
      error: z.string(),
    }),
  ]),
});

/** One folder per session under <dataDir>/sessions, each holding session.json and the meeting files. */
export class SessionStore {
  readonly #root: string;

  constructor(dataDir: string) {
    this.#root = join(dataDir, "sessions");
    mkdirSync(this.#root, { recursive: true });
  }

  dir(id: string): string {
    return join(this.#root, id);
  }

  create(fields: NewSession, preferredId: string): Session {
    let id = preferredId;
    for (let n = 2; existsSync(this.dir(id)); n++) id = `${preferredId} (${n})`;
    mkdirSync(this.dir(id));
    const session: Session = {
      ...fields,
      id,
      uploadAttempts: 0,
      refineError: null,
      status: { state: "joining" },
    };
    this.save(session);
    return session;
  }

  save(session: Session): void {
    const path = join(this.dir(session.id), "session.json");
    writeFileSync(`${path}.tmp`, JSON.stringify(session, null, 2));
    renameSync(`${path}.tmp`, path);
  }

  get(id: string): Session | null {
    const path = join(this.dir(id), "session.json");
    if (!existsSync(path)) return null;
    return sessionSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  }

  list(): Session[] {
    return readdirSync(this.#root)
      .map((id) => this.get(id))
      .filter((s): s is Session => s !== null)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
}
