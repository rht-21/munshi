import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { Meeting } from "../src/calendar.ts";
import {
  createDashboard,
  escapeHtml,
  type DashboardDeps,
} from "../src/dashboard.ts";
import type { Session } from "../src/sessions.ts";
import { SkipList } from "../src/skips.ts";

const auth = {
  authorization: `Basic ${Buffer.from("any:secret").toString("base64")}`,
};
const form = { ...auth, "content-type": "application/x-www-form-urlencoded" };

function fakeDeps(overrides: Partial<DashboardDeps> = {}) {
  const joined: string[] = [];
  const retried: string[] = [];
  const skipped: string[] = [];
  const deps: DashboardDeps = {
    password: "secret",
    vncPort: 6080,
    upcoming: async () => [],
    sessions: () => [],
    skippedKeys: () => new Set(),
    joinNow: (url) => {
      joined.push(url);
      return "started";
    },
    retry: (id) => {
      retried.push(id);
      return true;
    },
    toggleSkip: (key) => skipped.push(key),
    openSignIn: () => "started",
    log: () => undefined,
    ...overrides,
  };
  return { deps, joined, retried, skipped };
}

async function withDashboard(
  deps: DashboardDeps,
  run: (base: string) => Promise<void>,
): Promise<void> {
  const server: Server = createDashboard(deps);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("not listening on TCP");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test("requires_basic_auth", async () => {
  await withDashboard(fakeDeps().deps, async (base) => {
    const anonymous = await fetch(base);
    assert.equal(anonymous.status, 401);
    assert.match(anonymous.headers.get("www-authenticate") ?? "", /Basic/);
    const wrong = await fetch(base, {
      headers: {
        authorization: `Basic ${Buffer.from("x:nope").toString("base64")}`,
      },
    });
    assert.equal(wrong.status, 401);
    const ok = await fetch(base, { headers: auth });
    assert.equal(ok.status, 200);
  });
});

test("rejects_non_meet_url", async () => {
  const { deps, joined } = fakeDeps();
  await withDashboard(deps, async (base) => {
    const res = await fetch(`${base}/join`, {
      method: "POST",
      headers: form,
      body: "url=https%3A%2F%2Fevil.example%2Fabc-defg-hij",
      redirect: "manual",
    });
    assert.equal(res.status, 400);
    assert.deepEqual(joined, []);
  });
});

test("accepts_meet_url", async () => {
  const { deps, joined } = fakeDeps();
  await withDashboard(deps, async (base) => {
    const url = encodeURIComponent(
      "https://meet.google.com/abc-defg-hij?authuser=0",
    );
    const res = await fetch(`${base}/join`, {
      method: "POST",
      headers: form,
      body: `url=${url}`,
      redirect: "manual",
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/");
    assert.deepEqual(joined, ["https://meet.google.com/abc-defg-hij"]);
  });
});

test("reports_busy", async () => {
  const { deps } = fakeDeps({ joinNow: () => "busy" });
  await withDashboard(deps, async (base) => {
    const url = encodeURIComponent("https://meet.google.com/abc-defg-hij");
    const res = await fetch(`${base}/join`, {
      method: "POST",
      headers: form,
      body: `url=${url}`,
      redirect: "manual",
    });
    assert.equal(res.headers.get("location"), "/?notice=busy");
    const page = await (
      await fetch(`${base}/?notice=busy`, { headers: auth })
    ).text();
    assert.match(page, /The bot is busy/);
  });
});

test("escapes_meeting_titles", async () => {
  const meeting: Meeting = {
    key: "k",
    title: "<script>alert(1)</script>",
    meetUrl: "https://meet.google.com/abc-defg-hij",
    start: new Date("2026-12-04T10:00:00Z"),
    end: new Date("2026-12-04T11:00:00Z"),
  };
  const session: Session = {
    id: "s",
    key: "k2",
    title: "<img src=x onerror=alert(1)>",
    meetUrl: "https://meet.google.com/abc-defg-hij",
    startedAt: "2026-12-04T10:00:00.000Z",
    uploadAttempts: 0,
    refineError: null,
    recordError: null,
    status: { state: "failed", step: "upload", error: "<b>bad</b>" },
  };
  const { deps } = fakeDeps({
    upcoming: async () => [meeting],
    sessions: () => [session],
  });
  await withDashboard(deps, async (base) => {
    const page = await (await fetch(base, { headers: auth })).text();
    assert.doesNotMatch(page, /<script>alert/);
    assert.doesNotMatch(page, /<img src=x/);
    assert.match(page, /&lt;script&gt;/);
    assert.match(page, /&lt;b&gt;bad&lt;\/b&gt;/);
  });
});

test("retry_posts_reach_the_session", async () => {
  const { deps, retried } = fakeDeps();
  await withDashboard(deps, async (base) => {
    const res = await fetch(
      `${base}/sessions/${encodeURIComponent("2026-12-04 10-00 Sync")}/retry`,
      { method: "POST", headers: form, redirect: "manual" },
    );
    assert.equal(res.status, 303);
    assert.deepEqual(retried, ["2026-12-04 10-00 Sync"]);
  });
});

test("retry_unknown_session_is_404", async () => {
  const { deps } = fakeDeps({ retry: () => false });
  await withDashboard(deps, async (base) => {
    const res = await fetch(`${base}/sessions/nope/retry`, {
      method: "POST",
      headers: form,
      redirect: "manual",
    });
    assert.equal(res.status, 404);
  });
});

test("skip_toggle_reaches_deps", async () => {
  const { deps, skipped } = fakeDeps();
  await withDashboard(deps, async (base) => {
    await fetch(`${base}/skip`, {
      method: "POST",
      headers: form,
      body: "key=uid%402026",
      redirect: "manual",
    });
    assert.deepEqual(skipped, ["uid@2026"]);
  });
});

test("rejects_oversized_body", async () => {
  const { deps, joined } = fakeDeps();
  await withDashboard(deps, async (base) => {
    const res = await fetch(`${base}/join`, {
      method: "POST",
      headers: form,
      body: `url=${"a".repeat(20_000)}`,
      redirect: "manual",
    });
    assert.equal(res.status, 413);
    assert.deepEqual(joined, []);
  });
});

test("skip_toggle_persists", () => {
  const file = join(mkdtempSync(join(tmpdir(), "munshi-skips-")), "skips.json");
  const skips = new SkipList(file);
  skips.toggle("a");
  skips.toggle("b");
  skips.toggle("a");
  assert.deepEqual([...new SkipList(file).keys()], ["b"]);
  assert.equal(new SkipList(file).has("b"), true);
});

test("escape_html_escapes_quotes", () => {
  assert.equal(escapeHtml(`"'<>&`), "&quot;&#39;&lt;&gt;&amp;");
});

test("page_still_renders_when_calendar_fails", async () => {
  const { deps } = fakeDeps({
    upcoming: async () => {
      throw new Error("HTTP 404");
    },
  });
  await withDashboard(deps, async (base) => {
    const res = await fetch(base, { headers: auth });
    assert.equal(res.status, 200);
    const page = await res.text();
    assert.match(page, /Calendar unavailable/);
    assert.match(page, /Join now/);
  });
});

test("sign_in_opens_the_bot_browser", async () => {
  let opened = 0;
  const { deps } = fakeDeps({
    openSignIn: () => {
      opened++;
      return "started";
    },
  });
  await withDashboard(deps, async (base) => {
    const res = await fetch(`${base}/signin`, {
      method: "POST",
      headers: form,
      redirect: "manual",
    });
    assert.equal(res.status, 303);
    assert.equal(opened, 1);
  });
});

test("sign_in_reports_busy", async () => {
  const { deps } = fakeDeps({ openSignIn: () => "busy" });
  await withDashboard(deps, async (base) => {
    const res = await fetch(`${base}/signin`, {
      method: "POST",
      headers: form,
      redirect: "manual",
    });
    assert.equal(res.headers.get("location"), "/?notice=busy");
  });
});

test("page_explains_the_bot_account_step", async () => {
  await withDashboard(fakeDeps().deps, async (base) => {
    const page = await (await fetch(base, { headers: auth })).text();
    assert.match(page, /Bot's Google account/);
    assert.match(page, /Open Google sign-in/);
  });
});
