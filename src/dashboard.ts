import { createHash, timingSafeEqual } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Meeting } from "./calendar.ts";
import type { Log } from "./log.ts";
import type { Session } from "./sessions.ts";

export type DashboardDeps = {
  password: string;
  vncPort: number;
  upcoming(): Promise<Meeting[]>;
  sessions(): Session[];
  skippedKeys(): Set<string>;
  joinNow(url: string): "started" | "busy";
  /** Returns false when no session has this id. */
  retry(id: string): boolean;
  toggleSkip(key: string): void;
  /** Opens the bot's browser on Google sign-in for a few minutes, unless a meeting is running. */
  openSignIn(): "started" | "busy";
  log: Log;
};

const MAX_BODY_BYTES = 10_000;
const MEET_URL =
  /^https:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[?#].*)?$/;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const digest = (s: string) => createHash("sha256").update(s).digest();

function isAuthorized(req: IncomingMessage, password: string): boolean {
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Basic ")) return false;
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  const given = decoded.slice(decoded.indexOf(":") + 1);
  return timingSafeEqual(digest(given), digest(password));
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > MAX_BODY_BYTES)
      throw new HttpError(413, "Request body too large");
  }
  return new URLSearchParams(body);
}

function normalizeMeetUrl(input: string): string | null {
  const match = MEET_URL.exec(input.trim());
  return match ? `https://meet.google.com/${match[1]}` : null;
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { location }).end();
}

function stateLabel(s: Session): string {
  const { status } = s;
  if (status.state === "done") {
    const note = s.refineError ? ` (transcript failed: ${s.refineError})` : "";
    return `Uploaded to ${status.uploadedTo}${note}`;
  }
  if (status.state === "failed")
    return `Failed at ${status.step} (attempt ${s.uploadAttempts}): ${status.error}`;
  return status.state;
}

function canRetry(s: Session): boolean {
  return (
    (s.status.state === "failed" && s.status.step === "upload") ||
    (s.status.state === "done" && s.refineError !== null)
  );
}

const postButton = (action: string, label: string, fields = "") =>
  `<form method="post" action="${action}">${fields}<button>${label}</button></form>`;

function sessionRow(s: Session): string {
  const retry = canRetry(s)
    ? postButton(`/sessions/${encodeURIComponent(s.id)}/retry`, "Retry")
    : "";
  return `<tr><td>${escapeHtml(s.title)}</td><td>${escapeHtml(new Date(s.startedAt).toLocaleString())}</td><td>${escapeHtml(stateLabel(s))}</td><td>${retry}</td></tr>`;
}

function meetingRow(m: Meeting, skipped: boolean): string {
  const field = `<input type="hidden" name="key" value="${escapeHtml(m.key)}">`;
  const toggle = postButton("/skip", skipped ? "Record" : "Skip", field);
  return `<tr><td>${escapeHtml(m.title)}</td><td>${escapeHtml(m.start.toLocaleString())}</td><td>${skipped ? "skipped" : "will record"}</td><td>${toggle}</td></tr>`;
}

type PageView = {
  /** null when the calendar could not be read. */
  meetings: Meeting[] | null;
  sessions: Session[];
  skipped: Set<string>;
  notice: string | null;
  vncUrl: string;
};

function upcomingTable(
  meetings: Meeting[] | null,
  skipped: Set<string>,
): string {
  if (meetings === null) {
    return `<p class="notice">Calendar unavailable. Check CALENDAR_ICS_URL and the logs; Join now still works.</p>`;
  }
  const rows = meetings.map((m) => meetingRow(m, skipped.has(m.key))).join("");
  return `<table><tr><th>Meeting</th><th>Starts</th><th>Plan</th><th></th></tr>${rows || '<tr><td colspan="4">No meetings with a Meet link.</td></tr>'}</table>`;
}

async function readUpcoming(deps: DashboardDeps): Promise<Meeting[] | null> {
  try {
    return await deps.upcoming();
  } catch (err) {
    deps.log("warn", "Dashboard could not read the calendar", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function renderPage({
  meetings,
  sessions,
  skipped,
  notice,
  vncUrl,
}: PageView): string {
  const banner =
    notice === "busy"
      ? `<p class="notice">The bot is busy (in a meeting, or the sign-in browser is open). Try again when it is free.</p>`
      : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="15">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Munshi - Notetaker</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:.4rem;text-align:left;vertical-align:top}form{display:inline}.notice{background:#fff3cd;padding:.5rem}input[type=url]{width:24rem;max-width:100%}</style>
</head><body><h1>Munshi - Notetaker</h1>${banner}
<form method="post" action="/join"><label>Meet link <input type="url" name="url" required placeholder="https://meet.google.com/abc-defg-hij"></label> <button>Join now</button></form>
<p><a href="${escapeHtml(vncUrl)}">Open the bot's browser</a> to watch it live.</p>
<h2>Bot's Google account</h2>
<p>Give the bot its own Google account (not yours): its name is what people see in the meeting. Once, and again if Google signs it out: ${postButton("/signin", "Open Google sign-in")}, then <a href="${escapeHtml(vncUrl)}">open the bot's browser</a>, sign in by hand and close the window.</p>
<h2>Next 24 hours</h2>${upcomingTable(meetings, skipped)}
<h2>Recordings</h2><table><tr><th>Meeting</th><th>Started</th><th>Status</th><th></th></tr>${sessions.map(sessionRow).join("") || '<tr><td colspan="4">Nothing recorded yet.</td></tr>'}</table>
</body></html>`;
}

function vncUrlFor(req: IncomingMessage, port: number): string {
  const host = (req.headers.host ?? "localhost").replace(/:\d+$/, "");
  return `http://${host}:${port}/vnc.html?autoconnect=1&resize=scale`;
}

async function route(
  req: IncomingMessage,
  res: ServerResponse,
  deps: DashboardDeps,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://dashboard");
  if (req.method === "GET" && url.pathname === "/") {
    const page = renderPage({
      meetings: await readUpcoming(deps),
      sessions: deps.sessions(),
      skipped: deps.skippedKeys(),
      notice: url.searchParams.get("notice"),
      vncUrl: vncUrlFor(req, deps.vncPort),
    });
    res
      .writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(page);
    return;
  }
  if (req.method !== "POST") throw new HttpError(404, "Not found");
  const form = await readForm(req);
  if (url.pathname === "/join") {
    const meetUrl = normalizeMeetUrl(form.get("url") ?? "");
    if (!meetUrl)
      throw new HttpError(
        400,
        "That is not a Google Meet link (https://meet.google.com/abc-defg-hij)",
      );
    return redirect(
      res,
      deps.joinNow(meetUrl) === "busy" ? "/?notice=busy" : "/",
    );
  }
  if (url.pathname === "/signin") {
    return redirect(res, deps.openSignIn() === "busy" ? "/?notice=busy" : "/");
  }
  if (url.pathname === "/skip") {
    const key = form.get("key");
    if (!key) throw new HttpError(400, "Missing meeting key");
    deps.toggleSkip(key);
    return redirect(res, "/");
  }
  const retry = /^\/sessions\/([^/]+)\/retry$/.exec(url.pathname);
  if (retry?.[1] !== undefined) {
    if (!deps.retry(decodeURIComponent(retry[1])))
      throw new HttpError(404, "No such recording");
    return redirect(res, "/");
  }
  throw new HttpError(404, "Not found");
}

export function createDashboard(deps: DashboardDeps): Server {
  return createServer((req, res) => {
    if (!isAuthorized(req, deps.password)) {
      res
        .writeHead(401, { "www-authenticate": 'Basic realm="Munshi"' })
        .end("Password required");
      return;
    }
    route(req, res, deps).catch((err: unknown) => {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500)
        deps.log("error", "Dashboard request failed", {
          path: req.url,
          error: err instanceof Error ? err.message : String(err),
        });
      if (!res.headersSent)
        res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
      res.end(
        err instanceof HttpError
          ? err.message
          : "Something went wrong; see the logs.",
      );
    });
  });
}
