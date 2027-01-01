/**
 * The final audit's choice check. A group of pressed buttons, tabs or radios with one of them chosen says what it is:
 * clicking another one chooses it. Each such group on a page is tried once; a click after which the other one is still
 * not chosen and nothing at all is different (page, address, what the browser keeps, requests, windows) does nothing.
 * Anything else, also a change that shows only a class or a text, counts as working.
 */
import { launchAuditBrowser } from "./playwright-browser-port.js";

/** The part of a Playwright page used here. */
interface ChoicePage {
  on(event: "request" | "popup" | "download" | "dialog", handler: (value: { dismiss?: () => Promise<void> }) => void): void;
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", options: { timeout: number }): Promise<void>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<T>(script: string): Promise<T>;
  click(selector: string, options: { timeout: number }): Promise<void>;
}
interface ChoiceBrowser {
  newContext(options: { viewport: { width: number; height: number } }): Promise<{ newPage(): Promise<unknown>; close(): Promise<void> }>;
  close(): Promise<void>;
}

const CHOICES = "[aria-pressed], [role=tab], [role=radio]:not(input)";
const ROUTES_TRIED = 5;
const GROUPS_TRIED = 4;
/** How long a choice may take to show: one that is saved first is not shown at once. */
const ANSWER_WAIT_MS = 2_500;

/** For each group with exactly one chosen member, the first other one: its place among all `CHOICES` and its name. */
const UNCHOSEN = `(() => {
  // What a drawing or a player shows cannot be read, so on such a page nothing is said.
  if (document.querySelector("canvas, video, audio")) return [];
  const all = [...document.querySelectorAll(${JSON.stringify(CHOICES)})];
  const kind = (el) => el.getAttribute("role") === "tab" ? ["[role=tab]", "aria-selected"] : el.getAttribute("role") === "radio" ? ["[role=radio]:not(input)", "aria-checked"] : ["[aria-pressed]", "aria-pressed"];
  const usable = (el) => !el.disabled && el.getAttribute("aria-disabled") !== "true" && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden" && !(el.form && el.type === "submit") && !el.getAttribute("href");
  const groups = new Set();
  const found = [];
  all.forEach((el, index) => {
    const [selector, state] = kind(el);
    if (!usable(el) || el.getAttribute(state) === "true") return;
    let group = el.parentElement;
    for (let up = 0; group && up < 2 && group.querySelectorAll(selector).length < 2; up += 1) group = group.parentElement;
    if (!group || groups.has(group)) return;
    const members = [...group.querySelectorAll(selector)];
    if (members.length < 2 || members.filter((member) => member.getAttribute(state) === "true").length !== 1) return;
    groups.add(group);
    found.push({ index, state, name: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40) });
  });
  return found;
})()`;

/** Everything a click could have changed, as one text. */
const SNAPSHOT = `(() => [
  location.href,
  history.length,
  document.documentElement.outerHTML,
  [...document.querySelectorAll("input, select, textarea")].map((el) => String(el.value) + (el.checked ? "1" : "0")).join("|"),
  JSON.stringify(Object.entries(localStorage)),
  JSON.stringify(Object.entries(sessionStorage)),
  document.cookie,
  String(window.scrollX) + "," + String(window.scrollY),
  // The clicked choice takes the focus by itself; a handler that puts it elsewhere did something.
  document.activeElement && document.activeElement !== document.body && !document.activeElement.matches(${JSON.stringify(CHOICES)}) ? document.activeElement.outerHTML : "",
].join("\\n"))()`;

interface Unchosen {
  readonly index: number;
  readonly state: string;
  readonly name: string;
}

async function openPage(browser: ChoiceBrowser, url: string, settleMs: number) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = (await context.newPage()) as ChoicePage;
  const heard = { count: 0 };
  for (const event of ["request", "popup", "download", "dialog"] as const) {
    page.on(event, (value) => {
      heard.count += 1;
      if (event === "dialog") void value.dismiss?.().catch(() => undefined);
    });
  }
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
  await page.waitForTimeout(settleMs);
  return { page, heard, close: () => context.close() };
}

/** True only when the click was made and nothing answered it. */
async function unanswered(browser: ChoiceBrowser, url: string, choice: Unchosen, settleMs: number): Promise<boolean> {
  const open = await openPage(browser, url, settleMs);
  try {
    const { page, heard } = open;
    const before = await page.evaluate<string>(SNAPSHOT);
    await page.waitForTimeout(300);
    // A page that changes by itself (a clock) would hide nothing here and prove nothing either.
    if ((await page.evaluate<string>(SNAPSHOT)) !== before) return false;
    const heardBefore = heard.count;
    await page.click(`:nth-match(:is(${CHOICES}), ${String(choice.index + 1)})`, { timeout: 2_000 });
    for (let waited = 0; waited < ANSWER_WAIT_MS; waited += 250) {
      await page.waitForTimeout(250);
      if (heard.count !== heardBefore || (await page.evaluate<string>(SNAPSHOT)) !== before) return false;
    }
    return true;
  } catch {
    return false; // A click that could not be made says nothing about the control.
  } finally {
    await open.close();
  }
}

/** One sentence for each choice on these pages that cannot be made. */
export async function stuckChoices(baseUrl: string, routes: readonly string[], launch: () => Promise<ChoiceBrowser> = launchAuditBrowser as () => Promise<ChoiceBrowser>): Promise<string[]> {
  const browser = await launch();
  const problems: string[] = [];
  try {
    for (const route of [...new Set(routes)].slice(0, ROUTES_TRIED)) {
      const url = new URL(route, baseUrl).toString();
      const first = await openPage(browser, url, 0);
      const choices = await first.page.evaluate<Unchosen[]>(UNCHOSEN).finally(() => first.close());
      for (const choice of choices.slice(0, GROUPS_TRIED)) {
        // Tried twice, the second time after waiting: a page whose script is not attached yet is not a dead control.
        if (!(await unanswered(browser, url, choice, 0)) || !(await unanswered(browser, url, choice, 1_500))) continue;
        problems.push(`On ${route}, clicking "${choice.name}" does nothing: it stays unchosen and nothing on the page changes. Wire it so that choosing it takes effect.`);
      }
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  return problems;
}
