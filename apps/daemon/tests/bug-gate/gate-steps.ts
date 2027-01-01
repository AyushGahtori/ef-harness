// Test helper: the steps a person takes, each with a bounded wait. A step that never ends fails with what was last seen,
// so neither gate test can hang.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import type { GateRun } from "./scripted-host.js";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function waitFor<T>(what: string, ms: number, read: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${String(ms / 1000)} s`);
    await sleep(250);
  }
}

/** The snapshot sections the gate tests read. The tests assume these parts are present. */
export interface GateSections {
  readonly project: { readonly phase: string; readonly projectId?: string };
  readonly discovery?: {
    readonly readiness?: { readonly known?: { readonly settledTotal?: number } };
    readonly currentCard?: { readonly status: string; readonly batchId: string; readonly questions: readonly GateQuestion[] };
  };
  readonly planPreview: GatePlanPreview;
}

/** The plan preview the plan screen shows: the product view, and the review notes. */
export interface GatePlanPreview {
  readonly available: boolean;
  readonly reviewNotes?: readonly string[];
  readonly product: {
    readonly version1: readonly string[];
    readonly openPoints: readonly string[];
    readonly assumptions: readonly { readonly text: string }[];
    readonly later: readonly { readonly title: string; readonly reason: string }[];
    readonly changes: readonly string[];
  };
}

export interface GateQuestion {
  readonly questionId: string;
  readonly optionsVersion: unknown;
  readonly status: string;
  readonly options: readonly { readonly id: string }[];
}

/** One task of the plan, as plan.get lists it. */
export interface GatePlanTask {
  readonly taskId: string;
  readonly title: string;
  readonly featureId: string;
}

/** The plan.get reply the gate tests read. */
export interface GatePlanReply {
  readonly plan: { readonly status: string; readonly error: string | null; readonly tasks: GatePlanTask[] };
  readonly planPreview: { readonly available: boolean };
}

export const snapshot = async (run: GateRun): Promise<GateSections> => ((await run.call("snapshot.get")) as { sections: GateSections }).sections;

export const planNow = (run: GateRun) => run.call("plan.get", { noWait: true }) as Promise<GatePlanReply>;

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });

/** The folder of the app: the project's own folder inside the workspace. */
export function projectDir(run: GateRun): string {
  const found = fs.readdirSync(run.workspaceDir).find((name) => fs.existsSync(path.join(run.workspaceDir, name, ".git")));
  return found === undefined ? run.workspaceDir : path.join(run.workspaceDir, found);
}

/** A file the person already had. Nothing the backend does may remove or change it. */
export const OWN_FILE = "my-notes.txt";
export const OWN_TEXT = "my own notes, keep them\n";

/** Creates the project and sends the idea. Returns the reply, or the plain error the chat answered with. */
export async function sendIdea(run: GateRun): Promise<{ reply?: string; error?: string }> {
  fs.writeFileSync(path.join(run.workspaceDir, OWN_FILE), OWN_TEXT);
  await run.call("project.create", { workspaceDir: run.workspaceDir, title: "Standup" });
  // And one inside the app's folder, not saved in git.
  fs.writeFileSync(path.join(projectDir(run), OWN_FILE), OWN_TEXT);
  try {
    return { reply: String(((await run.call("chat.send", { text: run.idea })) as { reply?: string }).reply ?? "") };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** The ids of the decisions that have an answer. */
export async function settled(run: GateRun): Promise<number> {
  return Number((await snapshot(run)).discovery?.readiness?.known?.settledTotal ?? 0);
}

/** Answers every question card: the first question by hand, the rest with the recommendation. */
export async function answerQuestions(run: GateRun): Promise<void> {
  let answeredByHand = false;
  for (let round = 0; round < 12; round += 1) {
    const discovery = (await snapshot(run)).discovery;
    const card = discovery?.currentCard;
    if (!card || card.status !== "open") break;
    if (!answeredByHand) {
      const question = card.questions.find((item) => item.status === "open")!;
      await run.call("discovery.answer", {
        questionId: question.questionId,
        optionsVersion: question.optionsVersion,
        selectedOptionIds: [question.options[0]!.id],
      });
      answeredByHand = true;
      continue;
    }
    await run.call("discovery.acceptRecommended", { batchId: card.batchId, scope: "batch", includeMustAsk: true });
  }
  expect(answeredByHand, "the backend asked at least one question").toBe(true);
}

export interface PlanEnd {
  readonly status: string;
  readonly error: string | null;
  readonly available: boolean;
}

/** Waits until planning ends, either way. */
export function planEnd(run: GateRun, ms = 120_000): Promise<PlanEnd> {
  return waitFor("the end of planning", ms, async () => {
    const plan = await planNow(run);
    const status = String(plan.plan.status);
    if (plan.planPreview.available === true) return { status, error: null, available: true };
    if (["rejected", "stopped", "failed", "reopen_discovery"].includes(status)) {
      return { status, error: plan.plan.error === null ? null : String(plan.plan.error), available: false };
    }
    return undefined;
  });
}

/** The explicit Start build click, as the plugin does it. */
export async function approveAndStart(run: GateRun, crew = "allow-internet"): Promise<void> {
  const approval = (await run.call("plan.approveStart", { explicitStartBuildClick: true })) as { approved: boolean };
  expect(approval.approved).toBe(true);
  const started = (await run.call("build.start", { wait: false, crew }, `build-${String(Date.now())}`)) as { started: boolean };
  expect(started.started).toBe(true);
}

export interface BuildEnd {
  readonly type: string;
  readonly status: string;
  readonly message: string;
  readonly failedTaskIds: readonly string[];
  /** The whole event, for a failing assertion to print. */
  readonly detail: string;
}

/** Waits for the run that starts after event `from` to end. */
export function buildEnd(run: GateRun, from: number, ms: number): Promise<BuildEnd> {
  return waitFor("the end of the build", ms, async () => {
    const event = run.events.slice(from).find((item) => ["build.completed", "build.failed", "build.paused"].includes(item.type));
    if (!event) return undefined;
    return {
      type: event.type,
      status: String(event.payload.status ?? event.type.slice("build.".length)),
      message: String(event.payload.message ?? ""),
      failedTaskIds: (event.payload.failedTaskIds ?? []) as string[],
      detail: JSON.stringify({ unlanded: event.payload.unlandedFeatures, audit: event.payload.finalAudit, message: event.payload.message }),
    };
  });
}

/** A message a person can read: says something, and is not a stack trace or a program value. */
export function expectPlain(message: string | null | undefined): void {
  const text = String(message ?? "").trim();
  expect(text.length, `no message: ${JSON.stringify(message)}`).toBeGreaterThan(10);
  expect(text).not.toMatch(/\[object Object\]|TypeError|ReferenceError|Cannot read propert|\n\s+at |^undefined$|\bNaN\b/);
}

export function expectOwnFileKept(run: GateRun): void {
  for (const dir of [run.workspaceDir, projectDir(run)]) {
    expect(fs.readFileSync(path.join(dir, OWN_FILE), "utf8")).toBe(OWN_TEXT);
  }
}
