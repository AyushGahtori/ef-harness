/**
 * A planned UI check, run against the real page: boot the checkout's app, open the check's route in Chromium and look
 * for the accessible elements the check names. It replaces the `src/__checks__/<id>.ts` stub a task could pass without
 * ever drawing a page.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createProjectAppBootPort, runScriptsOf, staticRootOf } from "./app-boot-port.js";
import { isHydrationConsoleError, launchAuditBrowser, type AuditBrowser } from "./playwright-browser-port.js";
import { removeSync } from "@ef-harness/db";

export interface UiLocator {
  readonly by: "role" | "label" | "testid" | "text" | "css";
  readonly value: string;
  /** The accessible name, for `role`. */
  readonly name?: string;
  /** The check says this must not be there. */
  readonly absent?: boolean;
  /** The check may need something done first: seen counts, not seen is named and is no failure. */
  readonly unsure?: boolean;
}

export interface UiCheckSpec {
  readonly entryPoint: string;
  readonly assertion?: string;
  readonly expected?: unknown;
  /** What a person does before looking, in the planner's words. */
  readonly input?: unknown;
}

const STEP_WORDS = /\b(?:add|adds|type|types|enter|press|click|tap|submit|fill|tick|untick|toggle|select|choose|upload|drag|save|edit|change|delete|remove|hold|delay|slow|fail|fails|failing|offline|stop|block|after|when|then)\b/i;
const SAVED_FIRST = /\bwith (?!no\b|nothing\b|an empty\b).*\b(?:saved|stored|added|existing)\b/i;
const ONLY_OPENED = /^\s*(?:$|[[{/#]|(?:a |the )?(?:person |user |visitor |guest )?(?:opens?|visits?|loads?|views?|looks?|goes to|go to|first visit|page|screen)\b|(?:no|none|nothing|without)\b|empty (?:list|page|database|store|table|input)\b)/i;

const ENTERED = /\b(?:empty|blank|invalid|wrong|missing|duplicate)\s+(?!list\b|page\b|database\b|store\b|table\b|input\b|state\b)\p{L}|\S@\S|\bpassword\b/iu;
/** Data the input says is there: "one placed order", "a bread named Rye", "... is available". */
const DATA_FIRST = [
  /^\s*(?:\d+|one|two|three|four|five|several)\s+(?!visit|time)\p{L}/iu,
  /\b(?:[Nn]amed|[Cc]alled)\s+["'“]?[\p{Lu}\d]/u,
  /\b(?:is|are)\s+(?:already\s+)?(?:available|placed|saved|listed|booked|sold out|in stock|published)\b/i,
  /\b(?:a|an)\s+(?:placed|saved|stored|existing|booked|published|created)\s+\p{L}/iu,
];
const NOTHING = /\b(?:no|none|nothing|without)\b/i;
const PLAIN_PAGE = /^\s*(?:GET\s+\/\S*|(?:(?:a|the|person|user|visitor|guest)\s+)*(?:(?:on|at)\s+)?(?:the\s+)?(?:(?:home|front|start|landing|main|fresh|new)\s*)+(?:page|screen|app)?\s*)$/i;
/** In an input that says neither, what could still explain that the words are not there. */
const MAY_EXPLAIN = /\d|["“”@]|(?<=\s)\p{Lu}\p{Ll}|\b(?:[Ss]igned|[Ll]ogged|for|with|by|after|existing|own|their|his|her|returning|sold|full|already|has|have|one|two)\b/u;

/**
 * Whether what the check looks for shows only after somebody did something ("type Buy milk and press Add", "one
 * placed order for Ann"), on a page that was merely opened, or whether the input does not tell. The check only opens
 * the page of a fresh app; the feature's journey does the typing, clicking and signing in.
 */
function before(input: unknown): "steps" | "opened" | "unclear" {
  if (typeof input !== "string") return "opened";
  if (STEP_WORDS.test(input) || SAVED_FIRST.test(input) || ENTERED.test(input)) return "steps";
  if (!NOTHING.test(input) && DATA_FIRST.some((pattern) => pattern.test(input))) return "steps";
  return ONLY_OPENED.test(input) || PLAIN_PAGE.test(input) ? "opened" : "unclear";
}

export const needsSteps = (spec: Pick<UiCheckSpec, "input">): boolean => before(spec.input) === "steps";

/** Plans write the expected words with or without quotes around them. */
export const expectedWords = (spec: Pick<UiCheckSpec, "expected">): string =>
  typeof spec.expected === "string" ? spec.expected.trim().replace(/^(["'])([\s\S]*)\1$/, "$2").trim() : "";

/**
 * "Mark ready for Ann" is there only once Ann's order is. A word comes in as data after "for", "by" or "named", or
 * as a quoted value; a control that a step presses ("press 'Add'") is not data.
 */
function namesGivenData(locator: UiLocator, input: unknown): boolean {
  if (typeof input !== "string") return false;
  const given = [...input.matchAll(/\b(?:[Ff]or|[Bb]y|[Nn]amed|[Cc]alled)\s+(?:(?:a|an|the)\s+)?["'“]?(\p{Lu}[\p{L}\d]*)/gu)].map((match) => match[1]!);
  for (const match of input.matchAll(/(?<=^|[\s(:=])["'“]([^"'”]+)["'”](?!\p{L})/gu)) {
    if (!/\b(?:press(?:es)?|clicks?|taps?)\s+(?:the\s+)?$/i.test(input.slice(0, match.index))) given.push(...match[1]!.split(/[^\p{L}\d]+/u).filter(Boolean));
  }
  const words = new Set((locator.name ?? locator.value).split(/[^\p{L}\d]+/u));
  return given.some((word) => words.has(word));
}

const unquote = (value: string): string => value.trim().replace(/^(["'`/])([\s\S]*)\1[a-z]*$/, "$2");

/** The page a check is about: the first word of its entry point that is a path or hash route (e.g. `#/about`), else `/`. */
export function routeOf(entryPoint: string): string {
  const hashFound = /(?:^|\s)(#\/[^\s]*)/.exec(entryPoint.trim());
  if (hashFound?.[1]) return `/${hashFound[1]}`;
  const found = /(?:^|\s)(\/[^\s]*)/.exec(entryPoint.trim());
  return found?.[1] ?? "/";
}

function locatorsIn(text: string): UiLocator[] {
  const found: UiLocator[] = [];
  const add = (locator: UiLocator): void => {
    if (locator.value.length > 0) found.push(locator);
  };
  for (const match of text.matchAll(/\b(?:get|query|find)(?:All)?ByRole\(\s*(["'`])([a-z]+)\1\s*(?:,\s*\{[^}]*?\bname\s*:\s*(\/(?:\\.|[^/])+\/[a-z]*|"[^"]*"|'[^']*'|`[^`]*`))?/g)) {
    add({ by: "role", value: match[2]!, ...(match[3] ? { name: unquote(match[3]) } : {}) });
  }
  for (const match of text.matchAll(/(?:^|[\s(])role=([a-z]+)(?:\[name=("[^"]*"|'[^']*'|[^\]]*)\])?/g)) {
    add({ by: "role", value: match[1]!, ...(match[2] ? { name: unquote(match[2]) } : {}) });
  }
  const simple: readonly (readonly [UiLocator["by"], RegExp])[] = [
    ["label", /\b(?:get|query|find)(?:All)?ByLabel(?:Text)?\(\s*(\/(?:\\.|[^/])+\/[a-z]*|"[^"]*"|'[^']*'|`[^`]*`)/g],
    ["testid", /\b(?:get|query|find)(?:All)?ByTestId\(\s*("[^"]*"|'[^']*'|`[^`]*`)/g],
    ["testid", /\bdata-testid=("[^"]*"|'[^']*'|[\w-]+)/g],
    ["text", /\b(?:get|query|find)(?:All)?ByText\(\s*(\/(?:\\.|[^/])+\/[a-z]*|"[^"]*"|'[^']*'|`[^`]*`)/g],
    ["text", /(?:^|\s)text=("[^"]*"|'[^']*'|\S+)/g],
    ["label", /\baria-label=("[^"]*"|'[^']*')/g],
  ];
  for (const [by, pattern] of simple) {
    for (const match of text.matchAll(pattern)) add({ by, value: unquote(match[1]!) });
  }
  return found;
}

/** What the check expects on the page, read from its entry point and its assertion. */
export function uiLocators(spec: UiCheckSpec): UiLocator[] {
  const found = new Map<string, UiLocator>();
  const keep = (locator: UiLocator): void => {
    found.set(`${locator.by}|${locator.value}|${locator.name ?? ""}`, locator);
  };
  const entry = spec.entryPoint.trim();
  const stepped = needsSteps(spec);
  const result = expectedWords(spec).toLowerCase();
  for (const locator of locatorsIn(entry)) {
    // The main area of a page has no name of its own: older plans put the feature's short name there.
    if (locator.by === "role" && locator.value === "main") keep({ by: "role", value: "main" });
    // "checkbox Buy milk" is the thing the steps make, not a part of the opened page.
    else if (!stepped || ((locator.name ?? locator.value).toLowerCase() !== result && !namesGivenData(locator, spec.input))) keep(locator);
  }
  const css = /^(?:css=)?([#.][A-Za-z][\w-]*)$/.exec(entry);
  if (css) keep({ by: "css", value: css[1]! });
  for (const statement of stepped ? [] : (spec.assertion ?? "").split(/;|\n/)) {
    const absent = /\.not\.|\.toBeNull\(|toHaveLength\(\s*0\s*\)|toHaveCount\(\s*0\s*\)/.test(statement);
    for (const locator of locatorsIn(statement)) keep(absent ? { ...locator, absent: true } : locator);
  }
  // With nothing to look for, the expected words must be on the page: a page that only renders proves nothing. When it
  // is unclear what came first, they are looked for beside whatever else the check names.
  const words = expectedWords(spec);
  const unclear = before(spec.input) === "unclear";
  const named = [...found.values()].some((locator) => (locator.name ?? locator.value).toLowerCase() === words.toLowerCase());
  if (words !== "" && !stepped && (unclear ? !named : found.size === 0 && routeOf(entry) === "/")) keep({ by: "text", value: words });
  const unsure = unclear && MAY_EXPLAIN.test(String(spec.input));
  return [...found.values()].map((locator) => (unsure ? { ...locator, unsure: true } : locator));
}

export function describeLocator(locator: UiLocator): string {
  // "button named "Add book"", not "role "button" named "Add book"".
  const what = locator.by === "role" ? locator.value : `${locator.by} "${locator.value}"`;
  return `${locator.absent ? "no " : ""}${what}${locator.name === undefined ? "" : ` named "${locator.name}"`}`;
}

export interface CheckLocator {
  first(): CheckLocator;
  waitFor(options: { state: "visible" | "hidden"; timeout: number }): Promise<void>;
}
export interface CheckPage {
  getByRole(role: string, options?: { name: string | RegExp }): CheckLocator;
  getByLabel(text: string): CheckLocator;
  getByTestId(id: string): CheckLocator;
  getByText(text: string): CheckLocator;
  locator(selector: string): CheckLocator;
  goto(url: string, options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<{ status(): number } | null>;
  waitForLoadState?(state: "load" | "networkidle", options?: { timeout: number }): Promise<void>;
  evaluate?<T>(script: string): Promise<T>;
  on(event: "pageerror", handler: (error: Error) => void): void;
  on(event: "console", handler: (message: { type(): string; text(): string }) => void): void;
  on(event: "response", handler: (response: { status(): number; url(): string }) => void): void;
}

/** Evaluates in the browser whether the rendered page is completely blank (no visible text or controls). */
export const BLANK_PAGE_CHECK_SCRIPT = `(() => {
  const body = document.body;
  if (!body) return true;
  if ((body.innerText || "").trim().length > 0) return false;
  const seen = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  return ![...body.querySelectorAll("*")].some((el) => {
    // A web component's content is not in innerText.
    if (el.shadowRoot) return true;
    if (!seen(el)) return false;
    if (el.matches("input, textarea, select, button, img, svg, canvas, video, iframe, [onclick], [role]")) return true;
    // A board or a swatch is drawn with coloured boxes and no words.
    if (el.children.length > 0) return false;
    const style = getComputedStyle(el);
    return style.backgroundImage !== "none" || style.backgroundColor !== "rgba(0, 0, 0, 0)" || parseFloat(style.borderTopWidth) > 0;
  });
})()`;

/** Whether the page asks for a password, and where the browser ended up. */
const SIGN_IN_SCRIPT = `(() => ({
  password: [...document.querySelectorAll('input[type="password"]')].some((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; }),
  at: location.pathname + location.hash,
}))()`;

export function findOnPage(page: CheckPage, locator: UiLocator): CheckLocator {
  if (locator.by === "role") return page.getByRole(locator.value, locator.name === undefined ? undefined : { name: new RegExp(escapeForName(locator.name), "i") });
  if (locator.by === "label") return page.getByLabel(locator.value);
  if (locator.by === "testid") return page.getByTestId(locator.value);
  if (locator.by === "text") return page.getByText(locator.value);
  return page.locator(locator.value);
}

/** A name written as a pattern (`/add book/i`) keeps its meaning; a plain name is matched as written. */
function escapeForName(name: string): string {
  return /[\\^$*+?|[\]{}]/.test(name) ? name : name.replace(/[.()]/g, "\\$&");
}

/** Opens `route` and returns what is wrong with it; an empty list means the check holds. */
export async function problemsOnPage(
  browser: AuditBrowser,
  baseUrl: string,
  route: string,
  locators: readonly UiLocator[],
  /** Off for one task's check: the parts its page calls may belong to a task that is not built yet. */
  { requests = true, behindSignIn, unseen }: {
    readonly requests?: boolean;
    /** Asked when something is missing and the page wants a password. True: a signed-out visitor cannot judge this page. */
    readonly behindSignIn?: (sentElsewhere: boolean) => boolean;
    /** Told what was not seen and may rightly be missing. */
    readonly unseen?: (what: string) => void;
  } = {},
): Promise<string[]> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = (await context.newPage()) as unknown as CheckPage;
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(`Uncaught ${error.name}: ${error.message}`));
    page.on("console", (message) => {
      const text = message.text();
      if ((message.type() === "error" || message.type() === "warning") && isHydrationConsoleError(text)) {
        problems.push(`React hydration mismatch: ${text}`);
        return;
      }
      if (requests && message.type() === "error" && !text.startsWith("Failed to load resource") && !text.startsWith("Warning:")) {
        problems.push(`Console error: ${text}`);
      }
    });
    page.on("response", (response) => {
      const status = response.status();
      const url = response.url();
      // Expected unauthenticated session probes (401/403) and missing favicons are not page breakage.
      if (requests && status >= 400 && status !== 401 && status !== 403 && !url.endsWith("/favicon.ico")) {
        problems.push(`HTTP ${String(status)} on ${url}`);
      }
    });
    const response = await page.goto(new URL(route, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
    const status = response?.status() ?? 0;
    if (status >= 400) return [`${route} answered HTTP ${String(status)}`];
    await page.waitForLoadState?.("networkidle", { timeout: 2_000 }).catch(() => undefined);
    if (typeof page.evaluate === "function") {
      const isBlank = await page.evaluate<boolean>(BLANK_PAGE_CHECK_SCRIPT).catch(() => false);
      if (isBlank) problems.push(`${route} rendered a blank page (no visible text or controls)`);
    }
    const missing: string[] = [];
    const unsure: string[] = [];
    for (const locator of locators) {
      const target = findOnPage(page, locator).first();
      await target.waitFor({ state: locator.absent ? "hidden" : "visible", timeout: 5_000 }).catch(() => {
        (locator.unsure === true ? unsure : missing).push(locator.absent ? `${describeLocator(locator)}: it is on ${route}` : `${describeLocator(locator)} is not on ${route}`);
      });
    }
    if (missing.length + unsure.length > 0 && behindSignIn !== undefined && typeof page.evaluate === "function") {
      const seen = await page.evaluate<{ password?: boolean; at?: string } | null>(SIGN_IN_SCRIPT).catch(() => null);
      const place = (address: string): string => address.replace(/[?].*$/, "").replace(/\/+$/, "");
      if (seen?.password === true && behindSignIn(place(seen.at ?? "") !== place(route))) return problems;
    }
    for (const what of unsure) unseen?.(what);
    return [...problems, ...missing];
  } finally {
    await context.close();
  }
}

export interface BrowserCheckOutcome {
  readonly pass: boolean;
  /** True when the check could not be run at all (no browser, no packages): the app was not judged. */
  readonly blocked: boolean;
  readonly detail: string;
}

/** Whether the checkout has the packages its package.json asks for. */
export function packagesMissing(checkoutPath: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(checkoutPath, "package.json"), "utf8")) as { dependencies?: object; devDependencies?: object };
    // Plain files are served by EF itself: the tools that only check them are not needed to open them.
    const scripts = runScriptsOf(checkoutPath);
    const served = scripts.dev === null && scripts.start === null && staticRootOf(checkoutPath) !== null;
    return Object.keys({ ...pkg.dependencies, ...(served ? {} : pkg.devDependencies) }).length > 0 && !fs.existsSync(path.join(checkoutPath, "node_modules"));
  } catch {
    return false;
  }
}

export async function runUiCheck(spec: UiCheckSpec, checkoutPath: string): Promise<BrowserCheckOutcome> {
  if (packagesMissing(checkoutPath)) {
    return { pass: false, blocked: true, detail: "This screen check needs the project's packages. Allow them with /build install, then run /build again." };
  }
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-ui-check-"));
  let browser: AuditBrowser | null = null;
  try {
    try {
      browser = await launchAuditBrowser();
    } catch (error) {
      return { pass: false, blocked: true, detail: error instanceof Error ? error.message : String(error) };
    }
    let app;
    try {
      app = await createProjectAppBootPort({ worktreePath: checkoutPath, stateDir }).boot();
    } catch (error) {
      // No app yet is what an untouched base looks like, so this is a failed check and not a broken run.
      return { pass: false, blocked: false, detail: `The app did not start: ${error instanceof Error ? error.message : String(error)}` };
    }
    try {
      const route = routeOf(spec.entryPoint);
      let sentToSignIn = false;
      const notSeen: string[] = [];
      // Sent to the sign-in page is what the app should do with a visitor: the finished app is used signed in.
      const problems = await problemsOnPage(browser, app.baseUrl!, route, uiLocators(spec), { requests: false, behindSignIn: (elsewhere) => (sentToSignIn = elsewhere), unseen: (what) => notSeen.push(what) });
      const passed = problems.length === 0;
      const signIn = passed && sentToSignIn ? `${route} sends a visitor to the sign-in page; what it shows after signing in was not looked at here` : "";
      const unchecked = notSeen.length === 0 ? "" : `not checked, because the check does not say what comes first: ${notSeen.join("; ")}`;
      return { pass: passed, blocked: false, detail: [...problems, signIn, unchecked].filter(Boolean).join("; ") };
    } finally {
      await app.stop();
    }
  } finally {
    await browser?.close().catch(() => undefined);
    removeSync(stateDir);
  }
}
