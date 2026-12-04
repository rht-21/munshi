import {
  chromium,
  errors,
  type BrowserContext,
  type Locator,
  type Page,
} from "playwright";
import { z } from "zod";
import type { CaptionEvent } from "../captions.ts";
import type { Timing } from "../config.ts";
import type { Log } from "../log.ts";
import { selectors, type CaptionSelectors } from "./selectors.ts";

export type BotOutcome =
  | {
      kind: "ended";
      reason: "alone" | "meeting-ended" | "removed" | "max-duration";
    }
  | { kind: "not-admitted" }
  | { kind: "join-error"; message: string };

export type MeetingOptions = {
  meetUrl: string;
  botName: string;
  captionLanguage: string;
  timing: Timing;
  profileDir: string;
  log: Log;
  onAdmitted(): void;
  onCaption(e: Omit<CaptionEvent, "atMs">): void;
};

const POLL_MS = 2_000;
const PAGE_LOAD_MS = 60_000;
// How long the call UI may be missing (e.g. a reconnect) before the bot treats the meeting as over.
const OUT_OF_CALL_GRACE_MS = 60_000;
const SIGN_IN_WINDOW_MS = 15 * 60_000;

const pageCaption = z.object({
  blockId: z.number().int(),
  speaker: z.string(),
  text: z.string(),
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits up to ms for the locator to show; false on timeout. (isVisible() never waits.) */
async function appears(locator: Locator, ms: number): Promise<boolean> {
  try {
    await locator.waitFor({ state: "visible", timeout: ms });
    return true;
  } catch (err) {
    if (err instanceof errors.TimeoutError) return false;
    throw err;
  }
}

const visibleNow = (locator: Locator) => locator.isVisible().catch(() => false);

async function pageHasText(
  page: Page,
  texts: readonly string[],
): Promise<boolean> {
  for (const text of texts) {
    if (await visibleNow(page.getByText(text, { exact: false }).first()))
      return true;
  }
  return false;
}

const joinButton = (page: Page) =>
  page
    .getByRole("button", { name: new RegExp(selectors.joinButtons.join("|")) })
    .first();

async function launch(
  profileDir: string,
  kiosk: boolean,
): Promise<BrowserContext> {
  return chromium.launchPersistentContext(profileDir, {
    headless: false,
    // No fixed viewport: the recorder captures the whole virtual screen.
    viewport: null,
    args: [
      "--autoplay-policy=no-user-gesture-required",
      // Xvfb has no window manager, so kiosk/maximize cannot size the window; match the screen explicitly.
      "--window-size=1920,1080",
      "--window-position=0,0",
      "--disable-infobars",
      ...(kiosk ? ["--kiosk"] : []),
    ],
    ignoreDefaultArgs: ["--enable-automation"],
  });
}

async function requestToJoin(page: Page, o: MeetingOptions): Promise<void> {
  await page.goto(o.meetUrl, { waitUntil: "load" });
  const nameInput = page.locator(selectors.nameInput).first();
  const asGuest = page.getByRole("button", { name: selectors.continueAsGuest });
  if (await appears(nameInput.or(joinButton(page)).or(asGuest), PAGE_LOAD_MS)) {
    if (await visibleNow(asGuest)) await asGuest.click();
  }
  if (!(await appears(nameInput.or(joinButton(page)), PAGE_LOAD_MS))) {
    throw new Error(
      "The Meet join page did not load (no name field or join button)",
    );
  }
  const noDevices = page.getByRole("button", {
    name: selectors.continueWithoutDevices,
  });
  if (await appears(noDevices, 3_000)) await noDevices.click();
  for (const toggle of [selectors.micOff, selectors.cameraOff]) {
    const button = page.locator(toggle).first();
    if (await visibleNow(button)) await button.click();
  }
  await fillName(page, o.botName);
  try {
    // Meet keeps the join button disabled until a name is entered.
    await joinButton(page).click({ timeout: 15_000 });
  } catch (err) {
    if (!(err instanceof errors.TimeoutError)) throw err;
    throw new Error(
      `The join button stayed disabled. Inputs on the page: ${await describeInputs(page)}`,
    );
  }
}

async function fillName(page: Page, botName: string): Promise<void> {
  // The guest name field appears a moment after the page; fall back to the page's only text field.
  const field = page
    .locator(selectors.nameInput)
    .or(page.locator('input[type="text"]:visible'))
    .first();
  if (await appears(field, 15_000)) await field.fill(botName);
}

/** For error messages when Meet's page changes: what inputs are actually there. */
async function describeInputs(page: Page): Promise<string> {
  return page.evaluate(() =>
    [...document.querySelectorAll("input")]
      .map(
        (i) =>
          `type=${i.type} aria-label=${i.getAttribute("aria-label")} placeholder=${i.placeholder}`,
      )
      .join("; "),
  );
}

async function waitForAdmission(
  page: Page,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (page.isClosed())
      throw new Error(
        "The bot's browser was closed while waiting to be admitted",
      );
    if (await visibleNow(page.locator(selectors.inCall).first())) return true;
    if (await pageHasText(page, selectors.deniedTexts)) return false;
    if (await pageHasText(page, selectors.noResponseTexts)) {
      const again = joinButton(page);
      if (await visibleNow(again)) await again.click();
    }
    await sleep(POLL_MS);
  }
  return false;
}

/** Runs in the page: reports each caption block's latest text, tagging blocks with stable ids. */
function observeCaptions(sel: CaptionSelectors): void {
  const ids = new WeakMap<Element, number>();
  const lastText = new WeakMap<Element, string>();
  let nextId = 1;
  const report = () => {
    const region = document.querySelector(sel.region);
    if (!region) return;
    for (const block of region.querySelectorAll(sel.block)) {
      const speaker = block.querySelector(sel.speaker)?.textContent ?? "";
      const text = block.querySelector(sel.text)?.textContent ?? "";
      if (lastText.get(block) === text) continue;
      lastText.set(block, text);
      if (!ids.has(block)) ids.set(block, nextId++);
      const send = Reflect.get(window, "munshiCaption");
      if (typeof send === "function")
        send({ blockId: ids.get(block), speaker, text });
    }
  };
  new MutationObserver(report).observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
  });
}

async function selectCaptionLanguage(
  page: Page,
  language: string,
): Promise<void> {
  await page.locator(selectors.moreOptions).click();
  await page
    .getByRole("menuitem", { name: selectors.settingsMenuItem })
    .click();
  await page.getByRole("tab", { name: selectors.captionsTab }).click();
  await page.getByRole("combobox", { name: selectors.meetingLanguage }).click();
  await page.getByRole("option", { name: language }).first().click();
  await page.keyboard.press("Escape");
}

async function enableCaptions(page: Page, o: MeetingOptions): Promise<void> {
  const button = page.locator(selectors.captionsOn).first();
  if (await appears(button, 10_000)) await button.click();
  else await page.keyboard.press("c");
  if (o.captionLanguage === "English") return;
  try {
    await selectCaptionLanguage(page, o.captionLanguage);
  } catch (err) {
    o.log(
      "warn",
      "Could not set the caption language; captions stay in the meeting default",
      {
        language: o.captionLanguage,
        error: err instanceof Error ? err.message : String(err),
      },
    );
  }
}

/** Runs in the page: the first number found on an element whose aria-label matches the pattern. */
function readParticipantCount(pattern: string): {
  count: number | null;
  labels: string[];
} {
  const re = new RegExp(pattern, "i");
  const labels: string[] = [];
  for (const el of document.querySelectorAll("[aria-label]")) {
    const label = el.getAttribute("aria-label") ?? "";
    if (!re.test(label)) continue;
    labels.push(label);
    const digits = `${label} ${el.textContent ?? ""}`.match(/\d+/)?.[0];
    if (digits !== undefined) return { count: Number(digits), labels };
  }
  return { count: null, labels };
}

async function participantCount(
  page: Page,
  log: Log,
  warned: { done: boolean },
): Promise<number | null> {
  const { count, labels } = await page
    .evaluate(readParticipantCount, selectors.participantLabel)
    .catch(() => ({ count: null, labels: [] }));
  if (count === null && !warned.done) {
    warned.done = true;
    log(
      "warn",
      "Cannot read the participant count, so the bot will not notice being alone; update participantLabel in selectors.ts",
      { labels: labels.slice(0, 20) },
    );
  }
  return count;
}

async function endedReason(
  page: Page,
): Promise<"removed" | "meeting-ended" | null> {
  if (await pageHasText(page, selectors.removedTexts)) return "removed";
  if (await pageHasText(page, selectors.endedTexts)) return "meeting-ended";
  return null;
}

async function watchUntilEnd(
  page: Page,
  timing: Timing,
  log: Log,
): Promise<BotOutcome> {
  const admittedAt = Date.now();
  let outOfCallSince: number | null = null;
  let aloneSince: number | null = null;
  let seenOthers = false;
  const warned = { done: false };
  while (Date.now() - admittedAt < timing.maxDurationMs) {
    if (page.isClosed()) return { kind: "ended", reason: "meeting-ended" };
    if (!(await visibleNow(page.locator(selectors.inCall).first()))) {
      const reason = await endedReason(page);
      if (reason) return { kind: "ended", reason };
      outOfCallSince ??= Date.now();
      if (Date.now() - outOfCallSince >= OUT_OF_CALL_GRACE_MS)
        return { kind: "ended", reason: "meeting-ended" };
    } else {
      outOfCallSince = null;
      const count = await participantCount(page, log, warned);
      if (count !== null && count > 1) seenOthers = true;
      // Before anyone else has joined, wait as long as the lobby timeout rather than the alone timeout.
      const limit = seenOthers ? timing.aloneTimeoutMs : timing.lobbyTimeoutMs;
      aloneSince = count === 1 ? (aloneSince ?? Date.now()) : null;
      if (aloneSince !== null && Date.now() - aloneSince >= limit)
        return { kind: "ended", reason: "alone" };
    }
    await sleep(POLL_MS);
  }
  return { kind: "ended", reason: "max-duration" };
}

/** Joins a Meet as a guest, reports captions, and returns once the bot has left. */
export async function runMeeting(o: MeetingOptions): Promise<BotOutcome> {
  let context: BrowserContext | null = null;
  try {
    context = await launch(o.profileDir, true);
    await context.exposeBinding(
      "munshiCaption",
      (_source, payload: unknown) => {
        const caption = pageCaption.safeParse(payload);
        if (caption.success) o.onCaption(caption.data);
      },
    );
    await context.addInitScript(observeCaptions, selectors.captions);
    const page = context.pages()[0] ?? (await context.newPage());
    await requestToJoin(page, o);
    if (!(await waitForAdmission(page, o.timing.lobbyTimeoutMs)))
      return { kind: "not-admitted" };
    o.onAdmitted();
    await enableCaptions(page, o);
    const outcome = await watchUntilEnd(page, o.timing, o.log);
    const leave = page.locator(selectors.leaveButton).first();
    if (await visibleNow(leave)) await leave.click().catch(() => undefined); // best effort: closing the browser leaves anyway
    return outcome;
  } catch (err) {
    return {
      kind: "join-error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await context?.close();
  }
}

/** Opens the bot's browser profile on Google sign-in, for the user to drive through noVNC, until they close it or time runs out. */
export async function openSignInBrowser(profileDir: string): Promise<void> {
  const context = await launch(profileDir, false);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto("https://accounts.google.com/");
    await page
      .waitForEvent("close", { timeout: SIGN_IN_WINDOW_MS })
      .catch((err: unknown) => {
        if (!(err instanceof errors.TimeoutError)) throw err;
      });
  } finally {
    await context.close();
  }
}
