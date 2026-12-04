import { chromium, type BrowserContext, type Page } from "playwright";
import type { CaptionEvent } from "../captions.ts";
import type { Config, Timing } from "../config.ts";
import type { Log } from "../log.ts";
import { z } from "zod";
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
  video: Config["video"];
  profileDir: string;
  log: Log;
  onAdmitted(): void;
  onCaption(e: Omit<CaptionEvent, "atMs">): void;
};

const POLL_MS = 2_000;

const pageCaption = z.object({
  blockId: z.number().int(),
  speaker: z.string(),
  text: z.string(),
});
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function pageHasText(
  page: Page,
  texts: readonly string[],
): Promise<boolean> {
  for (const text of texts) {
    if (
      await page
        .getByText(text, { exact: false })
        .first()
        .isVisible()
        .catch(() => false)
    )
      return true;
  }
  return false;
}

async function clickIfVisible(page: Page, selector: string): Promise<void> {
  const target = page.locator(selector).first();
  if (await target.isVisible().catch(() => false)) await target.click();
}

async function launch(o: MeetingOptions): Promise<BrowserContext> {
  return chromium.launchPersistentContext(o.profileDir, {
    headless: false,
    viewport: { width: o.video.width, height: o.video.height },
    args: [
      "--autoplay-policy=no-user-gesture-required",
      "--window-position=0,0",
      `--window-size=${o.video.width},${o.video.height}`,
      "--kiosk",
      "--disable-infobars",
    ],
    ignoreDefaultArgs: ["--enable-automation"],
  });
}

async function requestToJoin(page: Page, o: MeetingOptions): Promise<void> {
  await page.goto(o.meetUrl, { waitUntil: "domcontentloaded" });
  const noDevices = page.getByRole("button", {
    name: selectors.continueWithoutDevices,
  });
  if (await noDevices.isVisible({ timeout: 10_000 }).catch(() => false))
    await noDevices.click();
  await clickIfVisible(page, selectors.micOff);
  await clickIfVisible(page, selectors.cameraOff);
  const nameInput = page.locator(selectors.nameInput).first();
  if (await nameInput.isVisible({ timeout: 5_000 }).catch(() => false))
    await nameInput.fill(o.botName);
  for (const label of selectors.joinButtons) {
    const button = page.getByRole("button", { name: label });
    if (await button.isVisible().catch(() => false)) {
      await button.click();
      return;
    }
  }
  throw new Error("No join button found on the Meet page");
}

async function waitForAdmission(
  page: Page,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (
      await page
        .locator(selectors.inCall)
        .isVisible()
        .catch(() => false)
    )
      return true;
    if (await pageHasText(page, selectors.deniedTexts)) return false;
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
  if (await button.isVisible({ timeout: 10_000 }).catch(() => false))
    await button.click();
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

async function participantCount(page: Page): Promise<number | null> {
  const label = await page
    .locator(selectors.participantCountButton)
    .first()
    .textContent()
    .catch(() => null);
  const digits = label?.match(/\d+/)?.[0];
  return digits === undefined ? null : Number(digits);
}

async function watchUntilEnd(page: Page, timing: Timing): Promise<BotOutcome> {
  const hardStop = Date.now() + timing.maxDurationMs;
  let aloneSince: number | null = null;
  while (Date.now() < hardStop) {
    if (page.isClosed()) return { kind: "ended", reason: "meeting-ended" };
    if (await pageHasText(page, selectors.removedTexts))
      return { kind: "ended", reason: "removed" };
    if (await pageHasText(page, selectors.endedTexts))
      return { kind: "ended", reason: "meeting-ended" };
    const alone =
      (await participantCount(page)) === 1 ||
      (await pageHasText(page, selectors.aloneTexts));
    aloneSince = alone ? (aloneSince ?? Date.now()) : null;
    if (aloneSince !== null && Date.now() - aloneSince >= timing.aloneTimeoutMs)
      return { kind: "ended", reason: "alone" };
    await sleep(POLL_MS);
  }
  return { kind: "ended", reason: "max-duration" };
}

/** Joins a Meet as a guest, reports captions, and returns once the bot has left. */
export async function runMeeting(o: MeetingOptions): Promise<BotOutcome> {
  const context = await launch(o);
  try {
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
    const outcome = await watchUntilEnd(page, o.timing);
    // Leaving politely is best effort: closing the browser below ends the call either way.
    await clickIfVisible(page, selectors.leaveButton).catch(() => undefined);
    return outcome;
  } catch (err) {
    return {
      kind: "join-error",
      message: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await context.close();
  }
}
