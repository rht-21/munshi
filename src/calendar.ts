import ical, { type Attendee, type VEvent } from "node-ical";

export type Meeting = {
  key: string;
  title: string;
  meetUrl: string;
  start: Date;
  end: Date;
};

export class CalendarFetchError extends Error {}

const MEET_URL = /https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/;

type Valued = string | { val: string };

function textOf(value: Valued | undefined): string {
  if (value === undefined) return "";
  return typeof value === "string" ? value : value.val;
}

function emailOf(value: Valued | undefined): string {
  return textOf(value)
    .replace(/^mailto:/i, "")
    .toLowerCase();
}

function findMeetUrl(event: VEvent): string | null {
  // node-ical strips the "X-" prefix from extension properties.
  const conference = event["GOOGLE-CONFERENCE"];
  const sources = [
    typeof conference === "string" ? conference : "",
    textOf(event.location),
    textOf(event.description),
  ];
  for (const source of sources) {
    const match = MEET_URL.exec(source);
    if (match) return match[0];
  }
  return null;
}

function attendees(event: VEvent): Attendee[] {
  if (event.attendee === undefined) return [];
  return Array.isArray(event.attendee) ? event.attendee : [event.attendee];
}

function isMine(event: VEvent, email: string): boolean {
  // Events created without guests carry neither field; they can only be the calendar owner's.
  if (event.organizer === undefined && event.attendee === undefined)
    return true;
  if (emailOf(event.organizer) === email) return true;
  return attendees(event).some(
    (a) =>
      emailOf(a) === email &&
      typeof a !== "string" &&
      a.params.PARTSTAT === "ACCEPTED",
  );
}

/** Meetings with a Meet link that the user organised or accepted, overlapping [from, to], sorted by start. */
export function meetingsBetween(
  icsText: string,
  from: Date,
  to: Date,
  email: string,
): Meeting[] {
  const me = email.toLowerCase();
  const meetings: Meeting[] = [];
  const events = Object.values(ical.sync.parseICS(icsText)).filter(
    (c): c is VEvent => c?.type === "VEVENT",
  );
  const seriesUids = new Set(
    events.filter((e) => !e.recurrenceid).map((e) => e.uid),
  );
  for (const component of events) {
    // An override is expanded with its series; one without a series (an invite to a single occurrence) stands alone.
    if (component.recurrenceid && seriesUids.has(component.uid)) continue;
    const instances = ical.expandRecurringEvent(component, {
      from,
      to,
      expandOngoing: true,
    });
    for (const instance of instances) {
      const event = instance.event;
      if (instance.isFullDay || event.status === "CANCELLED") continue;
      if (!isMine(event, me)) continue;
      const meetUrl = findMeetUrl(event);
      if (!meetUrl) continue;
      const start = new Date(instance.start);
      meetings.push({
        key: `${component.uid}@${start.toISOString()}`,
        title: textOf(instance.summary) || "Untitled meeting",
        meetUrl,
        start,
        end: new Date(instance.end),
      });
    }
  }
  return meetings.sort((a, b) => a.start.getTime() - b.start.getTime());
}

export function isJoinableNow(m: Meeting, now: Date, leadMs: number): boolean {
  const t = now.getTime();
  return m.start.getTime() - leadMs <= t && t < m.end.getTime();
}

export async function fetchIcs(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    throw new CalendarFetchError(
      `Calendar fetch failed with HTTP ${response.status}`,
    );
  }
  return response.text();
}
