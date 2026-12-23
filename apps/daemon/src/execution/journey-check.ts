/**
 * The app is used like a person would use it. Each feature's planned journey (open a page, type, click, expect, reload;
 * or call the API) is run against the booted app, and every feature ends up tested, failed or not tested.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ProjectStateDb } from "@ef-harness/db";
import type { AppBootPort } from "@ef-harness/integrator";
import { parseJourneySteps, type JourneyStep } from "@ef-harness/planner";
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
import { launchAuditBrowser, type AuditBrowser } from "./playwright-browser-port.js";
import { collectAcceptancePlan } from "./acceptance-checks.js";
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
}
interface JourneyPage extends CheckPage {
  reload(options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", options: { timeout: number }): Promise<void>;
  waitForTimeout?(ms: number): Promise<void>;
}

const STEP_TIMEOUT_MS = 5_000;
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
  for (const row of sqlAll(db, "SELECT fields FROM nodes WHERE kind = 'check' AND status = 'active'")) {
    const fields = fieldsOf(row.fields);
    if (fields.gate !== "feature_journey" || typeof fields.feature !== "string") continue;
    const parsed = parseJourneySteps(fields.journey_steps);
    if (parsed.length > 0) steps.set(fields.feature, parsed);
  }
  return sqlAll(db, "SELECT id, title FROM nodes WHERE kind = 'feature' AND status = 'active' AND id <> 'phase0-foundation' ORDER BY id").map((row) => ({
    featureId: String(row.id),
    title: typeof row.title === "string" && row.title !== "" ? row.title : String(row.id),
    steps: steps.get(String(row.id)) ?? [],
  }));
}

export function describeStep(step: JourneyStep): string {
  if (step.do === "goto") return `open ${step.path}`;
  if (step.do === "fill") return `type "${step.value}" into ${step.target}`;
  if (step.do === "click") return `click ${step.target}`;
  if (step.do === "expectText") return `expect the text "${step.text}"`;
  if (step.do === "reload") return "reload the page";
  if (step.do === "request") return `call ${step.method} ${step.path}`;
  if (step.do === "expectStatus") return `expect status ${String(step.status)}`;
  return `expect "${step.contains}" in the answer`;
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

const needsBrowser = (step: JourneyStep): boolean => !["request", "expectStatus", "expectBody"].includes(step.do);
const firstLine = (error: unknown): string => (error instanceof Error ? error.message : String(error)).split("\n")[0]!;

function storeCookies(response: Response, jar: Map<string, string>): void {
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
    const expired = parts.some((p) => /^max-age=0$/i.test(p));
    if (expired || val === "") jar.delete(name);
    else jar.set(name, val);
  }
}

function cookieHeader(jar: ReadonlyMap<string, string>): string {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

/** Runs one journey; returns "" when every step held, else the failed step and why. */
async function runSteps(steps: readonly JourneyStep[], baseUrl: string, browser: AuditBrowser | null): Promise<string> {
  const context = browser && steps.some(needsBrowser) ? await browser.newContext({ viewport: { width: 1440, height: 900 } }) : null;
  try {
    const page = context === null ? null : ((await context.newPage()) as unknown as JourneyPage);
    const errors: string[] = [];
    page?.on("pageerror", (error) => errors.push(`Uncaught ${error.name}: ${error.message}`));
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
    const cookies = new Map<string, string>();
    let answer: { status: number; body: string } | null = null;
    const locate = (target: string): JourneyLocator => (findOnPage(page!, parseTarget(target)) as JourneyLocator).first();
    for (const [index, step] of steps.entries()) {
      try {
        if (step.do === "goto") {
          const response = await page!.goto(new URL(step.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
          if ((response?.status() ?? 0) >= 400) throw new Error(`the page answered HTTP ${String(response!.status())}`);
          await page!.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
          if (typeof page!.evaluate === "function") {
            const isBlank = await page!.evaluate<boolean>(BLANK_PAGE_CHECK_SCRIPT).catch(() => false);
            if (isBlank) throw new Error("the page rendered blank (no visible text or controls)");
          }
        } else if (step.do === "fill") {
          await locate(step.target).fill(step.value, { timeout: STEP_TIMEOUT_MS });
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
          const url = new URL(step.path, baseUrl);
          // The daemon sends this itself, outside any sandbox: only ever to the app being tried.
          if (url.origin !== new URL(baseUrl).origin) throw new Error("the step points outside the app");
          const headers: Record<string, string> = {};
          if (step.body !== undefined && step.method !== "GET") headers["content-type"] = "application/json";
          if (cookies.size > 0) headers.cookie = cookieHeader(cookies);
          const response = await fetch(url, {
            method: step.method,
            ...(Object.keys(headers).length > 0 ? { headers } : {}),
            ...(step.body === undefined || step.method === "GET" ? {} : { body: step.body }),
            signal: AbortSignal.timeout(30_000),
          });
          storeCookies(response, cookies);
          answer = { status: response.status, body: await response.text() };
        } else {
          if (answer === null) throw new Error("no request was made before this step");
          if (step.do === "expectStatus" && answer.status !== step.status) throw new Error(`the answer was ${String(answer.status)}`);
          if (step.do === "expectBody" && !answer.body.includes(step.contains)) throw new Error(`the answer was ${answer.body.slice(0, 200) || "empty"}`);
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
      if (step.do === "request" && step.method.toUpperCase() === "POST" && step.path.startsWith("/api/")) {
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
}): Promise<JourneyResult[]> {
  const result = (journey: FeatureJourney, status: JourneyResult["status"], detail: string): JourneyResult => ({
    featureId: journey.featureId,
    title: journey.title,
    status,
    detail,
  });
  const planned = input.journeys.filter((journey) => journey.steps.length > 0);
  const results = input.journeys.filter((journey) => journey.steps.length === 0).map((journey) => result(journey, "not_tested", "no journey was planned for it"));
  const all = (status: JourneyResult["status"], detail: string): JourneyResult[] => [...results, ...planned.map((journey) => result(journey, status, detail))];

  let boot = input.ports?.boot;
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
    boot = createProjectAppBootPort({ worktreePath: input.checkoutPath, stateDir: input.stateDir });
  } else if (planned.length === 0) {
    return results;
  }

  let browser: AuditBrowser | null = null;
  let app: Awaited<ReturnType<AppBootPort["boot"]>> | null = null;
  try {
    try {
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
        const problem = await runSteps(journey.steps, app.baseUrl!, browser);
        if (problem === "" && journey.steps.some(needsBrowser)) anyBrowserJourneyPassed = true;
        results.push(result(journey, problem === "" ? "passed" : "failed", problem));
      } catch (error) {
        results.push({ ...result(journey, "not_tested", `the test itself failed: ${firstLine(error)}`), couldNotRun: true });
      }
    }

    // Run lightweight negative empty-input probes when all planned journeys passed so empty/null crashes are not missed.
    if (!results.some((r) => r.status === "failed") && app.baseUrl) {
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
