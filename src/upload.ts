import { spawn } from "node:child_process";

export type RunCommand = (
  cmd: string,
  args: string[],
) => Promise<{ code: number; stderr: string }>;

export class UploadError extends Error {}

/** Never rejects: a command that cannot start reports code -1 with the spawn error. */
export const runCommand: RunCommand = (cmd, args) =>
  new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", (err) => resolve({ code: -1, stderr: err.message }));
    child.on("close", (code) => resolve({ code: code ?? -1, stderr }));
  });

/** Copies a session folder (except session.json) to <remote>:<folder>/<name> and returns that path. */
export async function uploadSession(
  dir: string,
  remote: string,
  folder: string,
  name: string,
  run: RunCommand,
): Promise<string> {
  const dest = `${remote}:${folder}/${name}`;
  const { code, stderr } = await run("rclone", [
    "copy",
    dir,
    dest,
    "--exclude",
    "session.json",
  ]);
  if (code !== 0) {
    throw new UploadError(
      `rclone copy to ${dest} failed (exit ${code}): ${stderr.trim().slice(-1000)}`,
    );
  }
  return dest;
}

// Folder names are limited to 255 bytes on most filesystems; non-Latin titles use 3 bytes per character.
const MAX_TITLE_BYTES = 180;

function truncateBytes(text: string, maxBytes: number): string {
  const chars = [...text];
  while (Buffer.byteLength(chars.join(""), "utf8") > maxBytes) chars.pop();
  return chars.join("");
}

export function sessionFolderName(
  start: Date,
  title: string,
  timeZone: string,
): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(start)
      .map((p) => [p.type, p.value]),
  );
  const cleaned = title
    .replace(/[/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const safeTitle = truncateBytes(cleaned, MAX_TITLE_BYTES).trim() || "Meeting";
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}-${parts.minute} ${safeTitle}`;
}
