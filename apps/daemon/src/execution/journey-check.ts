/**
 * The app is used like a person would use it. Each feature's planned journey (open a page, type, click, expect, reload;
 * or call the API) is run against the booted app, and every feature ends up tested, failed or not tested.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import type { AppBootPort, BootedApp } from "@ef-harness/integrator";
import { journeyGaps, localDay, parseJourneySteps, relativeDates, resolveDates, type CoverageRequirement, type JourneyStep } from "@ef-harness/planner";
import { firstDayData, type FirstDayData } from "./first-day-data.js";
import { serverEnv } from "../preview/dev-process.js";
import { createProjectAppBootPort, runScriptsOf, staticRootOf } from "./app-boot-port.js";
import {
  BLANK_PAGE_CHECK_SCRIPT,
  findOnPage,
  packagesMissing,
  type CheckLocator,
  type CheckPage,
  type UiLocator,
} from "./browser-check.js";
import { leftOutScope } from "./held-tasks.js";
import { crashText, launchAuditBrowser, type AuditBrowser } from "./playwright-browser-port.js";
import { collectAcceptancePlan, unrunExamples } from "./acceptance-checks.js";
import { sqlAll, type PlannedTaskRow } from "./build-coordinator-support.js";

export interface FeatureJourney {
  readonly featureId: string;
  readonly title: string;
  /** Empty when the plan wrote no journey for the feature. */
  readonly steps: readonly JourneyStep[];
}

export interface JourneyResult {
  readonly featureId: string;
  readonly title: string;
  readonly status: "passed" | "failed" | "not_tested";
  /** The failed step and what went wrong, or why it was not tested. */
  readonly detail: string;
  /** A planned journey that something stopped from running. Another try may work, so nothing is remembered as passed. */
  readonly couldNotRun?: boolean;
}

export interface BehaviourReport {
  readonly tested: readonly { readonly featureId: string; readonly title: string }[];
  readonly failed: readonly { readonly featureId: string; readonly title: string; readonly detail: string }[];
  readonly notTested: readonly { readonly featureId: string; readonly title: string; readonly reason: string }[];
  /** Tasks whose only check was "the file declares the export". */
  readonly contractOnlyTasks: number;
}

/** What a journey does to a page, on top of what a screen check reads. */
interface JourneyLocator extends CheckLocator {
  first(): JourneyLocator;
  fill(value: string, options: { timeout: number }): Promise<void>;
  click(options: { timeout: number }): Promise<void>;
  count?(): Promise<number>;
  nth?(index: number): JourneyLocator;
  isVisible?(): Promise<boolean>;
  isChecked?(options: { timeout: number }): Promise<boolean>;
  inputValue?(options: { timeout: number }): Promise<string>;
  selectOption?(value: string, options: { timeout: number }): Promise<unknown>;
  setInputFiles?(file: { name: string; mimeType: string; buffer: Buffer }, options: { timeout: number }): Promise<void>;
}
interface JourneyPage extends CheckPage {
  reload(options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", options: { timeout: number }): Promise<void>;
  waitForTimeout?(ms: number): Promise<void>;
}
interface Dialogs {
  on(event: "dialog", handler: (dialog: { accept(): Promise<void> }) => void): void;
}

interface PageAnswer {
  request(): { method(): string };
  text(): Promise<string>;
}

/** The place of an id in a page address: "/parts/{id}", or as the plan writes the page, "/parts/:partId". */
const ID_IN_ADDRESS = /\{\w*id\}|(?<=\/):\w*id\b/i;
const STEP_TIMEOUT_MS = 5_000;
const POLL_MS = 100;
/** Words only a crash writes; "that name is not defined" is an ordinary message. */
const RAW_JS_CRASH_RE = /Cannot read propert(?:y|ies) of (?:null|undefined)|\b(?:TypeError|ReferenceError):/;

const fieldsOf = (raw: unknown): Record<string, unknown> => {
  try {
    return (typeof raw === "string" ? JSON.parse(raw) : (raw ?? {})) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/** Every active feature of the plan, with the steps written for it. EF's own first setup is not one a person can use. */
export function readFeatureJourneys(db: ProjectStateDb): FeatureJourney[] {
  const steps = new Map<string, JourneyStep[]>();
  for (const row of sqlAll(db, "SELECT n.fields, c.created_at FROM nodes n LEFT JOIN change_sets c ON c.id = n.change_set WHERE n.kind = 'check' AND n.status = 'active'")) {
    const fields = fieldsOf(row.fields);
    if (fields.gate !== "feature_journey" || typeof fields.feature !== "string") continue;
    const parsed = parseJourneySteps(fields.journey_steps);
    // A journey saved with a fixed date means it from the day it was planned. The file keeps what was written.
    if (parsed.length > 0) steps.set(fields.feature, typeof row.created_at === "number" ? relativeDates(parsed, localDay(row.created_at)) : parsed);
  }
  // A feature the person took back is not in the app, so nobody tries it.
  const gone = leftOutScope(db).featureIds;
  const rows = sqlAll(db, "SELECT id, title FROM nodes WHERE kind = 'feature' AND status = 'active' AND id <> 'phase0-foundation' ORDER BY id");
  return rows.filter((row) => !gone.has(String(row.id))).map((row) => ({
    featureId: String(row.id),
    title: typeof row.title === "string" && row.title !== "" ? row.title : String(row.id),
    steps: steps.get(String(row.id)) ?? [],
  }));
}

/** The finished app's journey for a feature (or, with no feature, for all of them), as the worker reads it before writing code. */
export function journeyForWorker(db: ProjectStateDb, featureId: string | null, now = Date.now()): string {
  const planned = readFeatureJourneys(db).filter((journey) => journey.steps.length > 0 && (featureId === null || journey.featureId === featureId));
  const journeys = resolveDates(planned, localDay(now));
  const counted = JSON.stringify(planned) === JSON.stringify(journeys) ? "" : " Its dates are counted from the day of the check: never write one into the code.";
  if (journeys.length === 0) return "";
  const line = (step: JourneyStep, index: number): string =>
    `${String(index + 1)}. ${describeStep(step)}${step.do === "request" && step.body !== undefined ? ` sending ${step.body.slice(0, 160)}` : ""}`;
  return `\n\n## How the finished app will be checked\nEach list below is run on its own, on the finished app as on its first day with no data, its steps in order. Build it so that every one holds.${counted}\n${journeys
    .map((journey) => `${journeys.length > 1 ? `${journey.title}:\n` : ""}${journey.steps.map(line).join("\n")}`)
    .join("\n")}`;
}

const UNPROVEN_SHOWN = 8;

/**
 * What the requirements promise and no passed journey has shown, in plain words. Read off the plan with no model
 * call. A feature that was not tried at all is named elsewhere.
 */
export function unprovenBehaviours(db: ProjectStateDb, journeys: readonly FeatureJourney[], results: readonly JourneyResult[]): string[] {
  const featureOf = new Map(
    sqlAll(db, "SELECT src, dst FROM edges WHERE type = 'belongs_to' AND valid_to_rev IS NULL").map((row) => [String(row.src), String(row.dst)]),
  );
  const requirements = new Map<string, CoverageRequirement[]>();
  const stores = new Set<string>();
  // A feature asked for in chat has no requirement of its own: the person's words are it.
  for (const row of sqlAll(db, "SELECT id, text FROM nodes WHERE kind = 'feature' AND status = 'active' AND fields LIKE '%mid_build_steering%'")) {
    requirements.set(String(row.id), [{ id: String(row.id), text: String(row.text ?? "") }]);
  }
  for (const row of sqlAll(db, "SELECT id, kind, title, text, fields FROM nodes WHERE kind IN ('spec_item', 'edge_case', 'requirement', 'journey', 'entity') AND status = 'active' ORDER BY id")) {
    const declared = fieldsOf(row.fields).feature;
    const feature = typeof declared === "string" ? declared : featureOf.get(String(row.id));
    if (feature === undefined) continue;
    if (row.kind === "entity") {
      stores.add(feature);
      continue;
    }
    const list = requirements.get(feature) ?? [];
    list.push({ id: String(row.id), title: String(row.title ?? ""), text: String(row.text ?? "") });
    requirements.set(feature, list);
  }
  const passed = new Set(results.filter((result) => result.status === "passed").map((result) => result.featureId));
  const unproven = journeys
    .filter((journey) => passed.has(journey.featureId))
    .flatMap((journey) =>
      // Only what a requirement promises or a control the journey presses: a feature's name promises nothing.
      journeyGaps(requirements.get(journey.featureId) ?? [], journey.steps, { keeps: stores.has(journey.featureId) }).map(
        (gap) => `${gap.phrase} in "${journey.title}"`,
      ),
    );
  // Examples the planner wrote as prose were never run, whatever the journeys showed.
  unproven.push(...journeys.flatMap((journey) => unrunExamples(db, journey.featureId).map((name) => `that ${name} behaves as planned in "${journey.title}"`)));
  const more = unproven.length - UNPROVEN_SHOWN;
  return more > 0 ? [...unproven.slice(0, UNPROVEN_SHOWN), `and ${String(more)} more like these`] : unproven;
}

export function describeStep(step: JourneyStep): string {
  if (step.do === "goto") return `open ${step.path}`;
  if (step.do === "fill") return `type "${step.value}" into ${step.target}`;
  if (step.do === "click") return `click ${step.target}`;
  if (step.do === "expectText") return `expect the text "${step.text}"`;
  if (step.do === "reload") return "reload the page";
  if (step.do === "request") return `call ${step.method} ${step.path}${step.cookie === "before" ? " with the cookie from before" : ""}`;
  if (step.do === "expectStatus") return `expect status ${String(step.status)}`;
  if (step.do === "expectBody") return `expect "${step.contains}" in the answer`;
  if (step.do === "expectNoBody") return `expect "${step.contains}" not to be in the answer`;
  if (step.do === "expectNoText") return `expect the text "${step.text}" to be gone`;
  if (step.do === "expectGone") return `expect ${step.target} to be gone`;
  if (step.do === "expectChecked") return `expect ${step.target} to be ${step.checked ? "ticked" : "not ticked"}`;
  if (step.do === "expectValue") return `expect ${step.target} to hold "${step.value}"`;
  if (step.do === "expectCount") return `expect ${String(step.count)} of ${step.target}`;
  if (step.do === "expectOrder") return `expect this order: ${step.texts.join(", ")}`;
  if (step.do === "run") return `run the command with ${step.args.join(" ") || "no options"}`;
  return `expect the command to end with code ${String(step.code)}`;
}

export function parseTarget(target: string): UiLocator {
  const role = /^role=([a-z]+)(?:\[name=("[^"]*"|'[^']*'|[^\]]*)\])?$/i.exec(target);
  const unquote = (value: string): string => value.replace(/^(["'])([\s\S]*)\1$/, "$2");
  if (role) return { by: "role", value: role[1]!, ...(role[2] === undefined ? {} : { name: unquote(role[2]) }) };
  const simple = /^(label|testid|text|placeholder|css)=([\s\S]+)$/.exec(target);
  if (!simple) return { by: "css", value: target };
  const value = unquote(simple[2]!);
  if (simple[1] === "placeholder") return { by: "css", value: `[placeholder=${JSON.stringify(value)}]` };
  return { by: simple[1] as UiLocator["by"], value };
}

/** The journey opens or presses something on a page. */
export const usesPages = (journey: FeatureJourney): boolean => journey.steps.some(needsBrowser);
const needsBrowser = (step: JourneyStep): boolean =>
  !["request", "expectStatus", "expectBody", "expectNoBody", "expectOrder", "run", "expectExit"].includes(step.do);
/** A journey of commands alone: nothing has to be started for it. */
const onlyCommands = (journey: FeatureJourney): boolean => journey.steps.every((step) => ["run", "expectExit", "expectBody", "expectNoBody", "expectOrder"].includes(step.do));
const firstLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split("\n")[0]!;

/** `earlier` keeps each cookie the app has since taken away or replaced. */
function storeCookies(response: Response, jar: Map<string, string>, earlier: Map<string, string>): void {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const rawList =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : headers.get("set-cookie")
        ? [headers.get("set-cookie")!]
        : [];
  for (const header of rawList) {
    const parts = header.split(";").map((p) => p.trim());
    const pair = parts[0] ?? "";
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const val = pair.slice(eq + 1).trim();
    const expired = parts.some((p) => /^max-age=0$/i.test(p) || /^expires=.*\b19[67]\d\b/i.test(p));
    const old = jar.get(name);
    if (old !== undefined && (expired || val !== old)) earlier.set(name, old);
    if (expired || val === "") jar.delete(name);
    else jar.set(name, val);
  }
}

function cookieHeader(jar: ReadonlyMap<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

/** The id of the thing an answer is about: `{ id }`, `{ data: { id } }`, or under its own name, as in `{ task: { id } }`. */
export function idIn(body: string): string | null {
  const found = fieldsOf(body);
  const inside = (value: unknown): unknown => (value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>).id : undefined);
  const named = Object.values(found).map(inside).filter((id) => id !== undefined);
  // Two things with an id each: which one is meant is not known, so none is guessed.
  // In the one answer shape the thing may sit under its own name inside `data`.
  const data = found.data !== null && typeof found.data === "object" && !Array.isArray(found.data) ? Object.values(found.data).map(inside).filter((id) => id !== undefined) : [];
  const id = found.id ?? inside(found.data) ?? (data.length === 1 ? data[0] : data.length === 0 && named.length === 1 ? named[0] : undefined);
  return typeof id === "number" || typeof id === "string" ? String(id) : null;
}

/** A key that makes a request count once ("clientKey") is new in each run, else the second run is a repeat. */
export function freshKeys(body: string, run: string): string {
  return body.replace(/("(?:client|idempotency)_?key"\s*:\s*")((?:[^"\\{}])+)"/gi, (_all, name: string, value: string) => `${name}${value.slice(0, Math.max(0, 63 - run.length))}-${run}"`);
}

/** Looks again until it holds; the app may still be drawing. Returns what was seen last when it never does. */
async function until(seen: () => Promise<string>): Promise<string> {
  const deadline = Date.now() + STEP_TIMEOUT_MS;
  for (;;) {
    let problem: string;
    try {
      problem = await seen();
    } catch (error) {
      problem = firstLine(error);
    }
    if (problem === "" || Date.now() > deadline) return problem;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function visibleCount(locator: JourneyLocator): Promise<number> {
  const total = await locator.count!();
  let shown = 0;
  for (let index = 0; index < total; index += 1) if (await locator.nth!(index).isVisible!()) shown += 1;
  return shown;
}

/** "" when each text comes after the one before it. */
function outOfOrder(whole: string, texts: readonly string[]): string {
  let from = 0;
  for (const item of texts) {
    const at = whole.indexOf(item, from);
    if (at < 0) return `"${item}" does not come after the one before it`;
    from = at + item.length;
  }
  return "";
}

/** Types into a box; a drop-down takes the choice and a file box takes a small file of that name. */
async function fillIn(locator: JourneyLocator, value: string): Promise<void> {
  try {
    await locator.fill(value, { timeout: STEP_TIMEOUT_MS });
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    if (/type "?file"?/i.test(why) && locator.setInputFiles) await locator.setInputFiles({ name: value, mimeType: "text/plain", buffer: Buffer.from("test file\n") }, { timeout: STEP_TIMEOUT_MS });
    else if (/not an? <input>|<select>/i.test(why) && locator.selectOption) await locator.selectOption(value, { timeout: STEP_TIMEOUT_MS });
    else throw error;
  }
}

/** Runs the project's command in a folder of its own, so what it writes stays out of the checkout. */
async function runCommand(binPath: string, step: Extract<JourneyStep, { do: "run" }>): Promise<{ readonly status: number; readonly body: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-journey-run-"));
  try {
    for (const [name, content] of Object.entries(step.files ?? {})) fs.writeFileSync(path.join(dir, name), content, "utf8");
    const done = await execNodeCli(binPath, step.args, dir);
    if (done.exitCode !== 0 && CRASH_TRACE_RE.test(done.stderr)) throw new Error(`the command crashed: ${done.stderr.trim().slice(0, 300)}`);
    return { status: done.exitCode, body: `${done.stdout}${done.stderr}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs one journey; returns "" when every step held, else the failed step and why. */
async function runSteps(steps: readonly JourneyStep[], baseUrl: string, browser: AuditBrowser | null, binPath: string | null = null): Promise<string> {
  const context = browser && steps.some(needsBrowser) ? await browser.newContext({ viewport: { width: 1440, height: 900 } }) : null;
  try {
    const page = context === null ? null : ((await context.newPage()) as unknown as JourneyPage);
    const errors: string[] = [];
    page?.on("pageerror", (error) => errors.push(crashText(error)));
    page?.on("console", (message) => {
      // An app may log a refused sign-in or a bad entry it then explains; only a crash fails the journey.
      const text = message.text();
      if (message.type() === "error" && (RAW_JS_CRASH_RE.test(text) || /^Uncaught\b|Unhandled\b/.test(text))) errors.push(`Console error: ${text}`);
    });
    page?.on("response", (response) => {
      const status = response.status();
      const url = response.url();
      // 502 and 503 are how an app says another service is not there.
      if (status === 500) {
        errors.push(`Server error HTTP ${String(status)} on ${url}`);
      } else if (status === 404 && /\.(?:m?js|css)(?:\?|$)/i.test(url)) {
        errors.push(`Missing script/style HTTP 404 on ${url}`);
      }
    });
    // A person who is asked "are you sure?" says yes.
    (page as unknown as Dialogs | null)?.on("dialog", (dialog) => void dialog.accept().catch(() => undefined));
    const cookies = new Map<string, string>();
    const earlierCookies = new Map<string, string>();
    let answer: { status: number; body: string } | null = null;
    let lastId: string | null = null;
    // What the page saved has an id too: the detail page of a thing made with the form is opened with it.
    let saved: Promise<void> = Promise.resolve();
    page?.on("response", (response) => {
      const answered = response as unknown as Partial<PageAnswer>;
      if (response.status() >= 300 || !["POST", "PUT", "PATCH"].includes(answered.request?.().method() ?? "")) return;
      const body = answered.text?.().catch(() => "") ?? Promise.resolve("");
      saved = saved.then(async () => void (lastId = idIn(await body) ?? lastId));
    });
    const run = Date.now().toString(36);
    // Where the last thing done shows its result.
    let onPage = true;
    const all = (target: string): JourneyLocator => findOnPage(page!, parseTarget(target)) as JourneyLocator;
    const locate = (target: string): JourneyLocator => (findOnPage(page!, parseTarget(target)) as JourneyLocator).first();
    for (const [index, step] of steps.entries()) {
      try {
        if (step.do === "goto" || step.do === "click" || step.do === "fill" || step.do === "reload") onPage = true;
        if (step.do === "request" || step.do === "run") onPage = false;
        if (step.do === "goto") {
          await saved;
          const wants = ID_IN_ADDRESS.test(step.path);
          if (wants && lastId === null) throw new Error("no earlier answer had an id");
          const response = await page!.goto(new URL(wants ? step.path.replace(ID_IN_ADDRESS, encodeURIComponent(lastId!)) : step.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
          if ((response?.status() ?? 0) >= 400) throw new Error(`the page answered HTTP ${String(response!.status())}`);
          await page!.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
          if (typeof page!.evaluate === "function") {
            const isBlank = await page!.evaluate<boolean>(BLANK_PAGE_CHECK_SCRIPT).catch(() => false);
            if (isBlank) throw new Error("the page rendered blank (no visible text or controls)");
          }
        } else if (step.do === "fill") {
          await fillIn(locate(step.target), step.value);
          // A list that follows the typing is drawn before the next look.
          await page!.waitForTimeout?.(200);
        } else if (step.do === "click") {
          await locate(step.target).click({ timeout: STEP_TIMEOUT_MS });
          // A save started by the click must not be cut off by the next step.
          await page!.waitForTimeout?.(300);
          await page!.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
        } else if (step.do === "expectText") {
          await (findOnPage(page!, { by: "text", value: step.text }) as JourneyLocator).first().waitFor({ state: "visible", timeout: STEP_TIMEOUT_MS });
        } else if (step.do === "reload") {
          await page!.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
          await page!.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
          if (typeof page!.evaluate === "function") {
            const isBlank = await page!.evaluate<boolean>(BLANK_PAGE_CHECK_SCRIPT).catch(() => false);
            if (isBlank) throw new Error("the page rendered blank after reload");
          }
        } else if (step.do === "request") {
          await saved;
          if ((step.path.includes("{id}") || step.body?.includes("{id}")) && lastId === null) throw new Error("no earlier answer had an id");
          const url = new URL(step.path.replaceAll("{id}", encodeURIComponent(lastId ?? "")), baseUrl);
          // The daemon sends this itself, outside any sandbox: only ever to the app being tried.
          if (url.origin !== new URL(baseUrl).origin) throw new Error("the step points outside the app");
          const headers: Record<string, string> = {};
          if (step.body !== undefined && step.method !== "GET") headers["content-type"] = "application/json";
          const sent = step.cookie === "before" ? new Map([...cookies, ...earlierCookies]) : cookies;
          if (sent.size > 0) headers.cookie = cookieHeader(sent);
          const response = await fetch(url, {
            method: step.method,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
            ...(step.body === undefined || step.method === "GET" ? {} : { body: freshKeys(step.body, run).replaceAll("{id}", lastId ?? "") }),
            signal: AbortSignal.timeout(30_000),
          });
          // Trying an old cookie must not change what the journey is signed in with.
          if (step.cookie !== "before") storeCookies(response, cookies, earlierCookies);
          answer = { status: response.status, body: await response.text() };
          lastId = idIn(answer.body) ?? lastId;
        } else if (step.do === "run") {
          answer = await runCommand(binPath!, step);
        } else if (step.do === "expectNoText" || step.do === "expectGone") {
          const locator = step.do === "expectNoText" ? (findOnPage(page!, { by: "text", value: step.text }) as JourneyLocator) : all(step.target);
          await page!.waitForTimeout?.(250);
          const still = await until(async () => ((await visibleCount(locator)) === 0 ? "" : "it is still there"));
          if (still !== "") throw new Error(still);
        } else if (step.do === "expectCount") {
          const wrong = await until(async () => {
            const shown = await visibleCount(all(step.target));
            return shown === step.count ? "" : `there are ${String(shown)}`;
          });
          if (wrong !== "") throw new Error(wrong);
        } else if (step.do === "expectChecked") {
          const wrong = await until(async () => ((await locate(step.target).isChecked!({ timeout: POLL_MS })) === step.checked ? "" : `it is ${step.checked ? "not ticked" : "ticked"}`));
          if (wrong !== "") throw new Error(wrong);
        } else if (step.do === "expectValue") {
          const wrong = await until(async () => {
            const held = await locate(step.target).inputValue!({ timeout: POLL_MS });
            return held === step.value ? "" : `it holds "${held.slice(0, 80)}"`;
          });
          if (wrong !== "") throw new Error(wrong);
        } else if (step.do === "expectOrder" && onPage && page !== null) {
          const wrong = await until(async () => outOfOrder(await page.evaluate!<string>("document.body.innerText"), step.texts));
          if (wrong !== "") throw new Error(wrong);
        } else {
          if (answer === null) throw new Error("no request was made before this step");
          if (step.do === "expectStatus" && answer.status !== step.status) throw new Error(`the answer was ${String(answer.status)}`);
          if (step.do === "expectExit" && answer.status !== step.code) throw new Error(`the command ended with code ${String(answer.status)}`);
          if (step.do === "expectBody" && !answer.body.includes(step.contains)) throw new Error(`the answer was ${answer.body.slice(0, 200) || "empty"}`);
          if (step.do === "expectNoBody" && answer.body.includes(step.contains)) throw new Error(`the answer was ${answer.body.slice(0, 200)}`);
          if (step.do === "expectOrder") {
            const wrong = outOfOrder(answer.body, step.texts);
            if (wrong !== "") throw new Error(wrong);
          }
        }
      } catch (error) {
        const why = step.do === "expectText" ? "it never appeared" : firstLine(error);
        return `step ${String(index + 1)} of ${String(steps.length)} (${describeStep(step)}): ${why}${errors.length > 0 ? `. ${errors[0]!}` : ""}`;
      }
    }
    if (errors.length > 0) {
      return `runtime error during journey: ${errors[0]!}`;
    }
    return "";
  } finally {
    await context?.close();
  }
}

/** Discovers literal POST /api/... routes from planned journey steps and server files in checkoutPath. */
function discoverPostApiPaths(journeys: readonly FeatureJourney[], checkoutPath: string): string[] {
  const routes = new Set<string>();
  for (const j of journeys) {
    for (const step of j.steps) {
      if (step.do === "request" && step.method.toUpperCase() === "POST" && step.path.startsWith("/api/") && !step.path.includes("{")) {
        routes.add(step.path.split("?")[0]!);
      }
    }
  }
  const walk = (dir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist" || entry.name === "tests") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.(?:m?js|cjs|ts)$/i.test(entry.name) && !/\.(?:test|spec)\./i.test(entry.name)) {
        try {
          const text = fs.readFileSync(full, "utf8");
          if (!/\b(?:express|fastify|hono|koa)\b/.test(text)) continue;
          for (const m of text.matchAll(/\.\s*post\(\s*["'](\/api\/[^"'?:*]+)["']/g)) {
            routes.add(m[1]!);
          }
        } catch {
          continue;
        }
      }
    }
  };
  walk(checkoutPath);
  return [...routes].filter((r) => !/\/logout$/i.test(r)).slice(0, 10);
}

/** Sends an empty JSON object `{}` to discovered POST /api/... endpoints to catch unhandled null/empty crashes. */
async function probeEmptyApiInputs(baseUrl: string, paths: readonly string[]): Promise<string> {
  for (const apiPath of paths) {
    const body = "{}";
    try {
      const res = await fetch(new URL(apiPath, baseUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      if (res.status === 500) {
        return `empty input probe POST ${apiPath} (${body}) crashed with HTTP ${String(res.status)}: ${text.slice(0, 160)}`;
      }
      if (RAW_JS_CRASH_RE.test(text)) {
        return `empty input probe POST ${apiPath} (${body}) threw an unhandled JS runtime error: ${text.slice(0, 160)}`;
      }
    } catch (error) {
      return `empty input probe POST ${apiPath} (${body}) failed: ${firstLine(error)}`;
    }
  }
  return "";
}

/** Submits the first visible form on `/` with empty inputs to catch uncaught TypeError crashes or blank-item insertion. */
async function probeEmptyBrowserForm(baseUrl: string, browser: AuditBrowser): Promise<string> {
  let context: Awaited<ReturnType<AuditBrowser["newContext"]>> | null = null;
  try {
    context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = (await context.newPage()) as unknown as JourneyPage;
    if (typeof page.evaluate !== "function" || typeof page.locator !== "function") return "";
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(`Uncaught ${error.name}: ${error.message}`));
    const response = await page.goto(new URL("/", baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 30_000 });
    if ((response?.status() ?? 0) >= 400) return "";
    await page.waitForLoadState?.("networkidle", { timeout: 2_000 }).catch(() => undefined);

    // List items with nothing to read and nothing to see. A tick box beside no words is still a blank item.
    const blankItems = `[...document.querySelectorAll("li")].filter((li) => {
      const clone = li.cloneNode(true);
      for (const b of clone.querySelectorAll("button")) b.remove();
      return (clone.textContent || "").trim().length === 0 && !clone.querySelector("img, svg, input:not([type=checkbox]):not([type=radio]), select, a, video, canvas, [style], [class*=icon]");
    }).length`;
    const before = await page
      .evaluate<{ hasForm: boolean; blank: number }>(
        `(() => {
          const form = document.querySelector("form");
          const btn = form ? form.querySelector('button[type="submit"], button:not([type]), input[type="submit"]') : null;
          const visible = Boolean(btn && btn.getBoundingClientRect().width > 0 && btn.getBoundingClientRect().height > 0);
          return { hasForm: visible, blank: ${blankItems} };
        })()`,
      )
      .catch(() => ({ hasForm: false, blank: 0 }));

    if (!before.hasForm) return "";
    const submitBtn = page.locator('form button[type="submit"], form button:not([type]), form input[type="submit"]').first() as JourneyLocator;
    await submitBtn.click({ timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout?.(250);

    if (pageErrors.length > 0) {
      return `submitting an empty form on / threw: ${pageErrors[0]!}`;
    }
    const after = await page.evaluate<number>(blankItems).catch(() => 0);
    if (after > before.blank) {
      return "submitting an empty form on / added a blank list item instead of rejecting empty input";
    }
    return "";
  } catch {
    return "";
  } finally {
    await context?.close().catch(() => undefined);
  }
}

function cliBinEntryOf(checkoutPath: string): string | null {
  const pkgPath = path.join(checkoutPath, "package.json");
  if (!fs.existsSync(pkgPath)) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { bin?: string | Record<string, string> };
    const raw = typeof pkg.bin === "string" ? pkg.bin : pkg.bin && typeof pkg.bin === "object" ? Object.values(pkg.bin)[0] : null;
    if (typeof raw !== "string" || raw.trim() === "") return null;
    const resolved = path.resolve(checkoutPath, raw);
    const rel = path.relative(checkoutPath, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(resolved)) return null;
    return resolved;
  } catch {
    return null;
  }
}

function execNodeCli(binPath: string, args: readonly string[], cwd: string): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    // The app's own code: it gets no key or token of the daemon's.
    execFile(process.execPath, [binPath, ...args], { cwd, env: serverEnv(0), timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => {
      const code = error && typeof (error as { code?: unknown }).code === "number" ? Number((error as { code?: unknown }).code) : error ? 1 : 0;
      resolve({ exitCode: code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

/** Node's print of an error nobody caught. */
const CRASH_TRACE_RE = /\n\s+at [^\n]+:\d+:\d+/;

/**
 * What is wrong for any command-line tool: it crashes when asked for help or given a flag it does not know, or it is
 * told to read a file that is not there and reports success. How it words its usage is its own business.
 */
async function verifyCliBinaryContract(checkoutPath: string, binPath: string): Promise<string> {
  const help = await execNodeCli(binPath, ["--help"], checkoutPath);
  const unknown = await execNodeCli(binPath, ["--ef-unknown-flag-check"], checkoutPath);
  for (const [flag, run] of [["--help", help], ["an unknown flag", unknown]] as const) {
    if (run.exitCode !== 0 && CRASH_TRACE_RE.test(run.stderr)) return `the command-line tool crashed on ${flag}: ${run.stderr.trim().slice(0, 300)}`;
  }

  // Only a flag its own help calls something to read: a `--file` that keeps the tool's data may well be created.
  const input = /(?:^|\s|\[)(--input|--file|-f)[ =]+<(?:input|path|file|csv|json|txt)[^>]*>/i.exec(help.stdout);
  if (help.exitCode === 0 && input?.[1] && !/\b(?:store|database|data file|saved? (?:to|in))\b/i.test(help.stdout)) {
    const missingFile = path.join(os.tmpdir(), `ef-nonexistent-input-${String(process.pid)}-${String(Date.now())}.csv`);
    const missing = await execNodeCli(binPath, [input[1], missingFile], checkoutPath);
    const created = fs.existsSync(missingFile);
    if (created) fs.rmSync(missingFile, { force: true });
    if (missing.exitCode === 0 && !created) {
      return `CLI ${input[1]} <missing-file> exited 0 instead of non-zero error code (stderr: ${missing.stderr.trim().slice(0, 160)})`;
    }
  }

  return "";
}

export interface JourneyPorts {
  readonly boot?: AppBootPort;
  readonly launch?: () => Promise<AuditBrowser>;
}

/** Boots the checkout once and runs each journey on it. It never throws: what could not be run is "not tested". */
export async function runJourneys(input: {
  readonly journeys: readonly FeatureJourney[];
  readonly checkoutPath: string;
  /** Where the app's job registry is kept. */
  readonly stateDir: string;
  readonly ports?: JourneyPorts | undefined;
  /** The checkout's files from before the app first ran, when it has already run. */
  readonly firstDay?: FirstDayData | undefined;
  /** The moment dates like {{today+2}} are counted from; now when left out. */
  readonly now?: number | undefined;
  /** Gets what the app printed each time it is about to be stopped. */
  readonly onOutput?: ((text: string) => void) | undefined;
}): Promise<JourneyResult[]> {
  const result = (journey: FeatureJourney, status: JourneyResult["status"], detail: string): JourneyResult => ({
    featureId: journey.featureId,
    title: journey.title,
    status,
    detail,
  });
  // One day for the whole run, also when it passes midnight.
  const today = localDay(input.now ?? Date.now());
  let planned = input.journeys.filter((journey) => journey.steps.length > 0).map((journey) => ({ ...journey, steps: resolveDates(journey.steps, today) }));
  const results = input.journeys.filter((journey) => journey.steps.length === 0).map((journey) => result(journey, "not_tested", "no journey was planned for it"));
  const all = (status: JourneyResult["status"], detail: string): JourneyResult[] => [...results, ...planned.map((journey) => result(journey, status, detail))];

  const binPath = cliBinEntryOf(input.checkoutPath);
  // Commands are run as they are: there is no server to start and no page to open.
  const commands = packagesMissing(input.checkoutPath) ? [] : planned.filter(onlyCommands).filter((journey) => journey.steps.some((step) => step.do === "run"));
  for (const journey of commands) {
    try {
      if (binPath === null) {
        results.push(result(journey, "not_tested", "the project's package.json names no command to run"));
        continue;
      }
      const problem = await runSteps(journey.steps, "http://127.0.0.1", null, binPath);
      results.push(result(journey, problem === "" ? "passed" : "failed", problem));
    } catch (error) {
      results.push({ ...result(journey, "not_tested", `the test itself failed: ${firstLine(error)}`), couldNotRun: true });
    }
  }
  if (commands.length > 0) {
    planned = planned.filter((journey) => !commands.includes(journey));
    if (planned.length === 0) {
      const cliProblem = binPath === null ? "" : await verifyCliBinaryContract(input.checkoutPath, binPath);
      return cliProblem === "" ? results : [...results, { featureId: "cli-contract", title: "The command-line tool", status: "failed", detail: cliProblem }];
    }
  }

  let boot = input.ports?.boot;
  let firstDay: FirstDayData | null = null;
  if (boot === undefined) {
    if (packagesMissing(input.checkoutPath)) {
      return planned.length === 0 ? results : all("not_tested", "the app's packages are not installed, so it could not be started").map((row) => (planned.some((journey) => journey.featureId === row.featureId) ? { ...row, couldNotRun: true } : row));
    }
    const scripts = runScriptsOf(input.checkoutPath);
    if (scripts.dev === null && scripts.start === null && staticRootOf(input.checkoutPath) === null) {
      // A command-line tool that fails on its face is reported. One that does not is still not a feature tried.
      const cliBin = cliBinEntryOf(input.checkoutPath);
      const cliProblem = cliBin === null ? "" : await verifyCliBinaryContract(input.checkoutPath, cliBin);
      if (cliProblem !== "") {
        return [...all("not_tested", "the project has nothing that can be started"), { featureId: "cli-contract", title: "The command-line tool", status: "failed", detail: cliProblem }];
      }
      return planned.length === 0 ? results : all("not_tested", "the project has nothing that can be started");
    }
    if (planned.length === 0) return results;
    const day = input.firstDay ?? firstDayData(input.checkoutPath);
    firstDay = day;
    boot = createProjectAppBootPort({ worktreePath: input.checkoutPath, stateDir: input.stateDir, onBuilt: () => day.adopt() });
  } else if (planned.length === 0) {
    return results;
  }

  let browser: AuditBrowser | null = null;
  let app: BootedApp | null = null;
  // An app started from outside keeps its own data; ours starts every journey as on its first day.
  let used = false;
  try {
    try {
      firstDay?.restore();
      app = await boot.boot();
    } catch (error) {
      return all("failed", `the app did not start: ${firstLine(error)}`);
    }
    let anyBrowserJourneyPassed = false;
    for (const journey of planned) {
      try {
        if (browser === null && journey.steps.some(needsBrowser)) {
          try {
            browser = await (input.ports?.launch ?? launchAuditBrowser)();
          } catch (error) {
            results.push({ ...result(journey, "not_tested", firstLine(error)), couldNotRun: true });
            continue;
          }
        }
        if (used && firstDay !== null) {
          const running: BootedApp | null = app;
          app = null;
          input.onOutput?.(running?.output?.() ?? "");
          await running?.stop();
          firstDay.restore();
          try {
            app = await boot.boot();
          } catch (error) {
            results.push(result(journey, "failed", `the app did not start a second time: ${firstLine(error)}`));
            continue;
          }
        }
        used = true;
        const problem = await runSteps(journey.steps, app!.baseUrl!, browser, binPath);
        if (problem === "" && journey.steps.some(needsBrowser)) anyBrowserJourneyPassed = true;
        results.push(result(journey, problem === "" ? "passed" : "failed", problem));
      } catch (error) {
        results.push({ ...result(journey, "not_tested", `the test itself failed: ${firstLine(error)}`), couldNotRun: true });
      }
    }

    // Run lightweight negative empty-input probes when all planned journeys passed so empty/null crashes are not missed.
    if (!results.some((r) => r.status === "failed") && app?.baseUrl) {
      const apiPaths = discoverPostApiPaths(planned, input.checkoutPath);
      if (apiPaths.length > 0) {
        const apiProblem = await probeEmptyApiInputs(app.baseUrl, apiPaths);
        if (apiProblem !== "") {
          results.push({
            featureId: "probe:empty-api-input",
            title: "Empty API input handling",
            status: "failed",
            detail: apiProblem,
          });
        }
      }
      if (anyBrowserJourneyPassed && browser !== null) {
        const formProblem = await probeEmptyBrowserForm(app.baseUrl, browser);
        if (formProblem !== "") {
          results.push({
            featureId: "probe:empty-form-submit",
            title: "Empty form submission handling",
            status: "failed",
            detail: formProblem,
          });
        }
      }
    }

    return results;
  } finally {
    await browser?.close().catch(() => undefined);
    input.onOutput?.(app?.output?.() ?? "");
    await app?.stop().catch(() => undefined);
  }
}

/** Tasks left with nothing but `module_contract`: their behaviour was never run on its own. */
export function contractOnlyTasks(db: ProjectStateDb, tasks: readonly PlannedTaskRow[]): number {
  return tasks.filter((task) => {
    const plan = collectAcceptancePlan({
      stateDb: db,
      taskId: task.taskId,
      featureId: task.featureId,
      requirementIds: [...task.implementsRequirementIds],
      writeScope: [...task.writeScope],
    });
    return plan.checks.length > 0 && plan.checks.every((check) => check.assertion === "module_contract");
  }).length;
}

/** Tested, failed and not tested, for every feature. A feature with no result was never reached. */
export function behaviourReport(features: readonly FeatureJourney[], results: ReadonlyMap<string, JourneyResult>, contractOnly: number): BehaviourReport {
  const knownFeatureIds = new Set(features.map((f) => f.featureId));
  const rows = features.map(
    (feature) =>
      results.get(feature.featureId) ?? {
        featureId: feature.featureId,
        title: feature.title,
        status: "not_tested" as const,
        detail: feature.steps.length === 0 ? "no journey was planned for it" : "the build did not get far enough to try it",
      },
  );
  // Preserve failed negative-probe / CLI-contract results that are not tied to a single feature node.
  const extraFailed = [...results.values()].filter((r) => r.status === "failed" && !knownFeatureIds.has(r.featureId));
  return {
    tested: rows.filter((row) => row.status === "passed").map(({ featureId, title }) => ({ featureId, title })),
    failed: [...rows.filter((row) => row.status === "failed"), ...extraFailed].map(({ featureId, title, detail }) => ({
      featureId,
      title,
      detail,
    })),
    notTested: rows.filter((row) => row.status === "not_tested").map(({ featureId, title, detail }) => ({ featureId, title, reason: detail })),
    contractOnlyTasks: contractOnly,
  };
}
