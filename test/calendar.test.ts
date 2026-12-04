import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isJoinableNow,
  meetingsBetween,
  type Meeting,
} from "../src/calendar.ts";

const ME = "me@example.com";
const LINK = "https://meet.google.com/abc-defg-hij";

function ics(...events: string[]): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//EN",
    ...events,
    "END:VCALENDAR",
  ].join("\r\n");
}

function vevent(lines: string[]): string {
  return [
    "BEGIN:VEVENT",
    "DTSTAMP:20261201T000000Z",
    ...lines,
    "END:VEVENT",
  ].join("\r\n");
}

const accepted = `ATTENDEE;PARTSTAT=ACCEPTED;CN=Me:mailto:${ME}`;
const from = new Date("2026-12-01T00:00:00Z");
const to = new Date("2026-12-31T00:00:00Z");

test("extracts_meet_url_from_location_description_or_conference_property", () => {
  const text = ics(
    vevent([
      "UID:a",
      "SUMMARY:A",
      "DTSTART:20261204T100000Z",
      "DTEND:20261204T110000Z",
      `LOCATION:${LINK}`,
      accepted,
    ]),
    vevent([
      "UID:b",
      "SUMMARY:B",
      "DTSTART:20261205T100000Z",
      "DTEND:20261205T110000Z",
      `DESCRIPTION:Join: ${LINK} thanks`,
      accepted,
    ]),
    vevent([
      "UID:c",
      "SUMMARY:C",
      "DTSTART:20261206T100000Z",
      "DTEND:20261206T110000Z",
      `X-GOOGLE-CONFERENCE:${LINK}`,
      accepted,
    ]),
  );
  const meetings = meetingsBetween(text, from, to, ME);
  assert.deepEqual(
    meetings.map((m) => [m.title, m.meetUrl]),
    [
      ["A", LINK],
      ["B", LINK],
      ["C", LINK],
    ],
  );
});

test("skips_events_without_meet_link", () => {
  const text = ics(
    vevent([
      "UID:a",
      "SUMMARY:Lunch",
      "DTSTART:20261204T100000Z",
      "DTEND:20261204T110000Z",
      "LOCATION:Cafe",
      accepted,
    ]),
  );
  assert.deepEqual(meetingsBetween(text, from, to, ME), []);
});

test("skips_cancelled_events", () => {
  const text = ics(
    vevent([
      "UID:a",
      "SUMMARY:A",
      "STATUS:CANCELLED",
      "DTSTART:20261204T100000Z",
      "DTEND:20261204T110000Z",
      `LOCATION:${LINK}`,
      accepted,
    ]),
  );
  assert.deepEqual(meetingsBetween(text, from, to, ME), []);
});

test("joins_organized_or_accepted_only", () => {
  const ev = (uid: string, who: string) =>
    vevent([
      `UID:${uid}`,
      `SUMMARY:${uid}`,
      "DTSTART:20261204T100000Z",
      "DTEND:20261204T110000Z",
      `LOCATION:${LINK}`,
      who,
    ]);
  const text = ics(
    ev("organized", `ORGANIZER;CN=Me:mailto:ME@Example.com`),
    ev("accepted", accepted),
    ev("declined", `ATTENDEE;PARTSTAT=DECLINED:mailto:${ME}`),
    ev("tentative", `ATTENDEE;PARTSTAT=TENTATIVE:mailto:${ME}`),
    ev("needs-action", `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:${ME}`),
    ev("someone-else", `ATTENDEE;PARTSTAT=ACCEPTED:mailto:other@example.com`),
  );
  assert.deepEqual(
    meetingsBetween(text, from, to, ME)
      .map((m) => m.title)
      .sort(),
    ["accepted", "organized"],
  );
});

test("expands_recurrence_with_override_and_exdate", () => {
  const text = ics(
    vevent([
      "UID:weekly",
      "SUMMARY:Weekly",
      "DTSTART:20261201T100000Z",
      "DTEND:20261201T103000Z",
      "RRULE:FREQ=WEEKLY;COUNT=4",
      "EXDATE:20261208T100000Z",
      `LOCATION:${LINK}`,
      accepted,
    ]),
    vevent([
      "UID:weekly",
      "RECURRENCE-ID:20261215T100000Z",
      "SUMMARY:Weekly (moved)",
      "DTSTART:20261215T110000Z",
      "DTEND:20261215T113000Z",
      `LOCATION:${LINK}`,
      accepted,
    ]),
  );
  const meetings = meetingsBetween(text, from, to, ME);
  assert.deepEqual(
    meetings.map((m) => [m.title, m.start.toISOString()]),
    [
      ["Weekly", "2026-12-01T10:00:00.000Z"],
      ["Weekly (moved)", "2026-12-15T11:00:00.000Z"],
      ["Weekly", "2026-12-22T10:00:00.000Z"],
    ],
  );
  assert.equal(new Set(meetings.map((m) => m.key)).size, 3);
});

test("skips_cancelled_instance_of_recurring_event", () => {
  const text = ics(
    vevent([
      "UID:w",
      "SUMMARY:W",
      "DTSTART:20261201T100000Z",
      "DTEND:20261201T103000Z",
      "RRULE:FREQ=WEEKLY;COUNT=2",
      `LOCATION:${LINK}`,
      accepted,
    ]),
    vevent([
      "UID:w",
      "RECURRENCE-ID:20261208T100000Z",
      "STATUS:CANCELLED",
      "SUMMARY:W",
      "DTSTART:20261208T100000Z",
      "DTEND:20261208T103000Z",
      `LOCATION:${LINK}`,
      accepted,
    ]),
  );
  assert.deepEqual(
    meetingsBetween(text, from, to, ME).map((m) => m.start.toISOString()),
    ["2026-12-01T10:00:00.000Z"],
  );
});

test("handles_tzid_times", () => {
  const text = ics(
    vevent([
      "UID:a",
      "SUMMARY:A",
      "DTSTART;TZID=Asia/Kolkata:20261204T100000",
      "DTEND;TZID=Asia/Kolkata:20261204T110000",
      `LOCATION:${LINK}`,
      accepted,
    ]),
  );
  const [m] = meetingsBetween(text, from, to, ME);
  assert.equal(m?.start.toISOString(), "2026-12-04T04:30:00.000Z");
});

test("key_is_stable_across_parses", () => {
  const text = ics(
    vevent([
      "UID:a",
      "SUMMARY:A",
      "DTSTART:20261204T100000Z",
      "DTEND:20261204T110000Z",
      `LOCATION:${LINK}`,
      accepted,
    ]),
  );
  const [first] = meetingsBetween(text, from, to, ME);
  const [second] = meetingsBetween(
    text,
    new Date("2026-12-04T10:30:00Z"),
    to,
    ME,
  );
  assert.equal(first?.key, "a@2026-12-04T10:00:00.000Z");
  assert.equal(
    second?.key,
    first?.key,
    "an already-started meeting is still listed with the same key",
  );
});

test("is_joinable_window", () => {
  const start = new Date("2026-12-04T10:00:00Z");
  const end = new Date("2026-12-04T11:00:00Z");
  const m: Meeting = { key: "k", title: "t", meetUrl: LINK, start, end };
  const at = (ms: number) => new Date(ms);
  assert.equal(isJoinableNow(m, at(start.getTime() - 61_000), 60_000), false);
  assert.equal(isJoinableNow(m, at(start.getTime() - 60_000), 60_000), true);
  assert.equal(isJoinableNow(m, at(end.getTime() - 1), 60_000), true);
  assert.equal(isJoinableNow(m, end, 60_000), false);
});

test("skips_all_day_events", () => {
  const text = ics(
    vevent([
      "UID:a",
      "SUMMARY:Offsite",
      "DTSTART;VALUE=DATE:20261204",
      "DTEND;VALUE=DATE:20261205",
      `LOCATION:${LINK}`,
      accepted,
    ]),
  );
  assert.deepEqual(meetingsBetween(text, from, to, ME), []);
});

test("joins_own_event_without_organizer_or_attendees", () => {
  const text = ics(
    vevent([
      "UID:solo",
      "SUMMARY:Focus call",
      "DTSTART:20261204T100000Z",
      "DTEND:20261204T110000Z",
      `LOCATION:${LINK}`,
    ]),
  );
  assert.deepEqual(
    meetingsBetween(text, from, to, ME).map((m) => m.title),
    ["Focus call"],
  );
});

test("joins_single_occurrence_invite_without_its_series", () => {
  const text = ics(
    vevent([
      "UID:series",
      "RECURRENCE-ID:20261210T100000Z",
      "SUMMARY:One-off from series",
      "DTSTART:20261210T100000Z",
      "DTEND:20261210T110000Z",
      `LOCATION:${LINK}`,
      accepted,
    ]),
  );
  assert.deepEqual(
    meetingsBetween(text, from, to, ME).map((m) => [m.title, m.key]),
    [["One-off from series", "series@2026-12-10T10:00:00.000Z"]],
  );
});
