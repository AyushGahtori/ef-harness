/**
 * The app is used like a person would use it. Each feature's planned journey (open a page, type, click, expect, reload;
 * or call the API) is run against the booted app, and every feature ends up tested, failed or not tested.
 */
import type { ProjectStateDb } from "@ef-harness/db";
import type { AppBootPort } from "@ef-harness/integrator";
import { parseJourneySteps, type JourneyStep } from "@ef-harness/planner";
import { createProjectAppBootPort, runScriptsOf, staticRootOf } from "./app-boot-port.js";
import { findOnPage, packagesMissing, type CheckLocator, type CheckPage, type UiLocator } from "./browser-check.js";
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
}
interface JourneyPage extends CheckPage {
  reload(options: { waitUntil: "domcontentloaded"; timeout: number }): Promise<unknown>;
  waitForLoadState(state: "networkidle", options: { timeout: number }): Promise<void>;
  waitForTimeout?(ms: number): Promise<void>;
}

const STEP_TIMEOUT_MS = 5_000;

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

/** Runs one journey; returns "" when every step held, else the failed step and why. */
async function runSteps(steps: readonly JourneyStep[], baseUrl: string, browser: AuditBrowser | null): Promise<string> {
  const context = browser && steps.some(needsBrowser) ? await browser.newContext({ viewport: { width: 1440, height: 900 } }) : null;
  try {
    const page = context === null ? null : ((await context.newPage()) as unknown as JourneyPage);
    const errors: string[] = [];
    page?.on("pageerror", (error) => errors.push(`Uncaught ${error.name}: ${error.message}`));
    let answer: { status: number; body: string } | null = null;
    const locate = (target: string): JourneyLocator => (findOnPage(page!, parseTarget(target)) as JourneyLocator).first();
    for (const [index, step] of steps.entries()) {
      try {
        if (step.do === "goto") {
          const response = await page!.goto(new URL(step.path, baseUrl).toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
          if ((response?.status() ?? 0) >= 400) throw new Error(`the page answered HTTP ${String(response!.status())}`);
          await page!.waitForLoadState("networkidle", { timeout: 4_000 }).catch(() => undefined);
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
        } else if (step.do === "request") {
          const url = new URL(step.path, baseUrl);
          // The daemon sends this itself, outside any sandbox: only ever to the app being tried.
          if (url.origin !== new URL(baseUrl).origin) throw new Error("the step points outside the app");
          const response = await fetch(url, {
            method: step.method,
            ...(step.body === undefined || step.method === "GET" ? {} : { headers: { "content-type": "application/json" }, body: step.body }),
            signal: AbortSignal.timeout(30_000),
          });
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
    return "";
  } finally {
    await context?.close();
  }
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
  if (planned.length === 0) return results;
  let boot = input.ports?.boot;
  if (boot === undefined) {
    if (packagesMissing(input.checkoutPath)) return all("not_tested", "the app's packages are not installed, so it could not be started");
    const scripts = runScriptsOf(input.checkoutPath);
    if (scripts.dev === null && scripts.start === null && staticRootOf(input.checkoutPath) === null) {
      return all("not_tested", "the project has nothing that can be started");
    }
    boot = createProjectAppBootPort({ worktreePath: input.checkoutPath, stateDir: input.stateDir });
  }
  let browser: AuditBrowser | null = null;
  let app: Awaited<ReturnType<AppBootPort["boot"]>> | null = null;
  try {
    try {
      app = await boot.boot();
    } catch (error) {
      return all("failed", `the app did not start: ${firstLine(error)}`);
    }
    for (const journey of planned) {
      try {
        if (browser === null && journey.steps.some(needsBrowser)) {
          try {
            browser = await (input.ports?.launch ?? launchAuditBrowser)();
          } catch (error) {
            results.push(result(journey, "not_tested", firstLine(error)));
            continue;
          }
        }
        const problem = await runSteps(journey.steps, app.baseUrl!, browser);
        results.push(result(journey, problem === "" ? "passed" : "failed", problem));
      } catch (error) {
        results.push(result(journey, "not_tested", `the test itself failed: ${firstLine(error)}`));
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
  const rows = features.map(
    (feature) =>
      results.get(feature.featureId) ?? {
        featureId: feature.featureId,
        title: feature.title,
        status: "not_tested" as const,
        detail: feature.steps.length === 0 ? "no journey was planned for it" : "the build did not get far enough to try it",
      },
  );
  return {
    tested: rows.filter((row) => row.status === "passed").map(({ featureId, title }) => ({ featureId, title })),
    failed: rows.filter((row) => row.status === "failed").map(({ featureId, title, detail }) => ({ featureId, title, detail })),
    notTested: rows.filter((row) => row.status === "not_tested").map(({ featureId, title, detail }) => ({ featureId, title, reason: detail })),
    contractOnlyTasks: contractOnly,
  };
}
