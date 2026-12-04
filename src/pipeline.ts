import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Session, SessionStatus, SessionStore } from "./sessions.ts";

export type PipelineDeps = {
  refine(dir: string): Promise<void>;
  upload(dir: string, name: string): Promise<string>;
  store: SessionStore;
};

export const MAX_UPLOAD_ATTEMPTS = 20;

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

function update(
  deps: PipelineDeps,
  s: Session,
  changes: Partial<Session> & { status: SessionStatus },
): Session {
  const next = { ...s, ...changes };
  deps.store.save(next);
  return next;
}

async function refineStep(s: Session, deps: PipelineDeps): Promise<Session> {
  const refining = update(deps, s, { status: { state: "refining" } });
  try {
    await deps.refine(deps.store.dir(s.id));
    return update(deps, refining, {
      status: { state: "uploading" },
      refineError: null,
    });
  } catch (err) {
    return update(deps, refining, {
      status: { state: "uploading" },
      refineError: message(err),
    });
  }
}

async function uploadStep(s: Session, deps: PipelineDeps): Promise<Session> {
  const uploading = update(deps, s, { status: { state: "uploading" } });
  const dir = deps.store.dir(s.id);
  try {
    const uploadedTo = await deps.upload(dir, s.id);
    // Only the large recording is removed; text files stay so refining can be retried.
    rmSync(join(dir, "recording.mp4"), { force: true });
    return update(deps, uploading, { status: { state: "done", uploadedTo } });
  } catch (err) {
    return update(deps, uploading, {
      status: { state: "failed", step: "upload", error: message(err) },
      uploadAttempts: s.uploadAttempts + 1,
    });
  }
}

/** Runs the remaining post-meeting steps: refine (unless already past it), then upload. */
export async function finishSession(
  s: Session,
  deps: PipelineDeps,
): Promise<Session> {
  const { state } = s.status;
  const afterRefine =
    state === "recording" || state === "refining"
      ? await refineStep(s, deps)
      : s;
  return uploadStep(afterRefine, deps);
}

export async function retryRefine(
  s: Session,
  deps: PipelineDeps,
): Promise<Session> {
  return uploadStep(await refineStep(s, deps), deps);
}

export function isRetryableUpload(s: Session): boolean {
  return (
    s.status.state === "failed" &&
    s.status.step === "upload" &&
    s.uploadAttempts < MAX_UPLOAD_ATTEMPTS
  );
}

/** Marks half-joined sessions failed and returns the sessions whose post-meeting steps still need to run. */
export function recoverOnStartup(store: SessionStore): Session[] {
  const pending: Session[] = [];
  for (const s of store.list()) {
    const { state } = s.status;
    if (state === "joining") {
      store.save({
        ...s,
        status: {
          state: "failed",
          step: "join",
          error: "interrupted by restart",
        },
      });
    } else if (
      state === "recording" ||
      state === "refining" ||
      state === "uploading" ||
      isRetryableUpload(s)
    ) {
      pending.push(s);
    }
  }
  return pending;
}
