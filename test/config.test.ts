import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConfig } from "../src/config.ts";

const env = { DASHBOARD_PASSWORD: "pw", LLM_API_KEY: "k" };
const base = `name: Rohit\nemail: rohit@example.com\nupload:\n  remote: gdrive\n`;

test("applies_provider_preset", () => {
  const cfg = parseConfig(
    `${base}llm:\n  provider: groq\n  model: llama-3.3-70b-versatile\n`,
    env,
  );
  assert.deepEqual(cfg.llm, {
    kind: "http",
    baseUrl: "https://api.groq.com/openai/v1",
    apiKey: "k",
    model: "llama-3.3-70b-versatile",
    maxChunkChars: 24000,
  });
});

test("cli_provider_needs_no_key", () => {
  const cfg = parseConfig(
    `${base}llm:\n  provider: cli\n  command: [claude, -p]\n`,
    { DASHBOARD_PASSWORD: "pw" },
  );
  assert.deepEqual(cfg.llm, {
    kind: "cli",
    command: ["claude", "-p"],
    maxChunkChars: 24000,
  });
});

test("local_provider_allows_missing_key", () => {
  const cfg = parseConfig(
    `${base}llm:\n  provider: ollama\n  model: llama3.1\n`,
    { DASHBOARD_PASSWORD: "pw" },
  );
  assert.equal(cfg.llm.kind, "http");
  if (cfg.llm.kind !== "http") return;
  assert.equal(cfg.llm.apiKey, null);
  assert.equal(cfg.llm.baseUrl, "http://host.docker.internal:11434/v1");
});

test("custom_provider_requires_base_url", () => {
  assert.throws(
    () => parseConfig(`${base}llm:\n  provider: custom\n  model: m\n`, env),
    /baseUrl/,
  );
});

test("rejects_cloud_provider_without_key", () => {
  assert.throws(
    () =>
      parseConfig(`${base}llm:\n  provider: openai\n  model: gpt-4o-mini\n`, {
        DASHBOARD_PASSWORD: "pw",
      }),
    /LLM_API_KEY/,
  );
});

test("rejects_missing_password", () => {
  assert.throws(
    () => parseConfig(`${base}llm:\n  provider: ollama\n  model: m\n`, {}),
    /DASHBOARD_PASSWORD/,
  );
});

test("fills_defaults", () => {
  const cfg = parseConfig(`${base}llm:\n  provider: ollama\n  model: m\n`, {
    DASHBOARD_PASSWORD: "pw",
  });
  assert.equal(cfg.botName, "Munshi (notetaker for Rohit)");
  assert.deepEqual(cfg.timing, {
    joinLeadMs: 60_000,
    lobbyTimeoutMs: 600_000,
    aloneTimeoutMs: 120_000,
    maxDurationMs: 10_800_000,
    pollIntervalMs: 60_000,
  });
  assert.deepEqual(cfg.video, { width: 1280, height: 720, fps: 15 });
  assert.equal(cfg.captionLanguage, "English");
  assert.equal(cfg.dataDir, "/data");
  assert.equal(cfg.dashboard.port, 8080);
  assert.equal(cfg.calendarIcsUrl, null);
  assert.deepEqual(cfg.upload, { remote: "gdrive", folder: "Munshi" });
});

test("reads_calendar_url_from_env", () => {
  const cfg = parseConfig(`${base}llm:\n  provider: ollama\n  model: m\n`, {
    DASHBOARD_PASSWORD: "pw",
    CALENDAR_ICS_URL: "https://calendar.google.com/calendar/ical/x/basic.ics",
  });
  assert.equal(
    cfg.calendarIcsUrl,
    "https://calendar.google.com/calendar/ical/x/basic.ics",
  );
});

test("timing_is_given_in_minutes", () => {
  const cfg = parseConfig(
    `${base}llm:\n  provider: ollama\n  model: m\ntiming:\n  lobbyTimeoutMinutes: 5\n`,
    { DASHBOARD_PASSWORD: "pw" },
  );
  assert.equal(cfg.timing.lobbyTimeoutMs, 300_000);
});

test("rejects_video_larger_than_the_virtual_screen", () => {
  assert.throws(
    () =>
      parseConfig(
        `${base}llm:\n  provider: ollama\n  model: m\nvideo:\n  width: 2560\n  height: 1440\n`,
        { DASHBOARD_PASSWORD: "pw" },
      ),
    /video\.width/,
  );
});

test("treats_empty_env_values_as_unset", () => {
  const cfg = parseConfig(`${base}llm:\n  provider: ollama\n  model: m\n`, {
    DASHBOARD_PASSWORD: "pw",
    LLM_API_KEY: "",
    CALENDAR_ICS_URL: "",
    TZ: "",
  });
  assert.equal(cfg.calendarIcsUrl, null);
  assert.equal(cfg.llm.kind === "http" && cfg.llm.apiKey, null);
  assert.equal(cfg.timeZone, "UTC");
});

test("reads_time_zone_from_env", () => {
  const cfg = parseConfig(`${base}llm:\n  provider: ollama\n  model: m\n`, {
    DASHBOARD_PASSWORD: "pw",
    TZ: "Asia/Kolkata",
  });
  assert.equal(cfg.timeZone, "Asia/Kolkata");
});

test("rejects_unknown_time_zone", () => {
  assert.throws(
    () =>
      parseConfig(`${base}llm:\n  provider: ollama\n  model: m\n`, {
        DASHBOARD_PASSWORD: "pw",
        TZ: "Mars/Olympus",
      }),
    /TZ/,
  );
});

test("rejects_odd_video_dimensions", () => {
  assert.throws(
    () =>
      parseConfig(
        `${base}llm:\n  provider: ollama\n  model: m\nvideo:\n  width: 1281\n  height: 721\n`,
        { DASHBOARD_PASSWORD: "pw" },
      ),
    /video\.width/,
  );
});
