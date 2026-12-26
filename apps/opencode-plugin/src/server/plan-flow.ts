import crypto from "node:crypto";
import { PLAN_ONLY_TEXT } from "../gui/view-model.js";
import type { HarnessdClient } from "./harnessd/client.js";

const rec = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});
const str = (value: unknown): string | undefined => (typeof value === "string" && value.length > 0 ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

export interface PlanSummary {
  readonly available: boolean;
  readonly approved: boolean;
  readonly planId: string | undefined;
  readonly preset: string | undefined;
  readonly taskCount: number | undefined;
  readonly peakWorkers: number | undefined;
  readonly cost: string | undefined;
  readonly wallClock: string | undefined;
  readonly message: string | undefined;
  /** "Estimated build: ~$X (spent $Y of $Z cap)", or undefined before a plan is priced. */
  readonly estimate: string | undefined;
  /** The cap to raise to before starting, when the estimate would not fit under the current one. */
  readonly raiseCapTo: number | undefined;
  /** No sandbox here can block the internet and the developer has not yet accepted that for this project. */
  readonly networkOpen: boolean;
  /** Version 1, what comes later, what was assumed and the weaker parts. Empty without any of them. */
  readonly details: string;
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

function planDetails(preview: Record<string, unknown>): string {
  const product = rec(preview.product);
  const notes = list(preview.reviewNotes).map(String);
  const part = (title: string, lines: readonly string[]): string => (lines.length === 0 ? "" : `\n\n${title}\n${lines.map((line) => `- ${line}`).join("\n")}`);
  const assumed = list(product.assumptions).map((item) => String(rec(item).text ?? ""));
  return [
    part("Version 1 does this:", list(product.version1).map(String)),
    part("This comes later:", list(product.later).map((item) => `${String(rec(item).title ?? "")}: ${String(rec(item).reason ?? "")}`)),
    part("I assumed:", assumed),
    assumed.length === 0 ? "" : "\nTell me if one of these is wrong.",
    part("Weaker parts of this plan:", [...notes.slice(0, 5), ...(notes.length > 5 ? [`${String(notes.length - 5)} more.`] : [])]),
  ].join("");
}

/** The one line about money, from `plan.get`'s forecast or the `pipeline.plan_preview` event. */
export function estimateLine(forecast: unknown): string | undefined {
  const body = rec(forecast);
  const cost = num(body.estimatedBuildCostUsd);
  const spent = num(body.spentSoFarUsd);
  const cap = num(body.projectCapUsd);
  if (cost === undefined || spent === undefined || cap === undefined) return undefined;
  const low = num(body.estimatedBuildCostLowUsd);
  const high = num(body.estimatedBuildCostHighUsd);
  const amount = low !== undefined && high !== undefined && high > low ? `$${low.toFixed(2)} to $${high.toFixed(2)}` : `~$${cost.toFixed(2)}`;
  const line = `Estimated build: ${amount} (spent $${spent.toFixed(2)} of $${cap.toFixed(2)} cap)`;
  return body.willExceedCap === true ? `${line}. That is more than the cap allows, so the build would stop part-way` : line;
}

export function readPlanSummary(planGet: unknown): PlanSummary {
  const body = rec(planGet);
  const preview = rec(body.planPreview);
  const plan = rec(body.plan);
  return {
    available: preview.available === true,
    approved: preview.approved === true,
    planId: str(plan.planId) ?? str(rec(rec(preview.preview).masterPlan).planId),
    preset: str(preview.preset),
    taskCount: num(preview.taskCount),
    peakWorkers: num(preview.peakWorkers),
    cost: str(preview.plannedCostLabel) ?? str(preview.estimatedCostMicroUsd),
    wallClock: str(preview.wallClockLabel),
    message: str(preview.message),
    estimate: estimateLine(body.forecast),
    raiseCapTo: rec(body.forecast).willExceedCap === true ? num(rec(body.forecast).recommendedCapUsd) : undefined,
    networkOpen: rec(body.network).blocked === false && rec(body.network).allowed !== true,
    details: preview.available === true ? planDetails(preview) : "",
  };
}

export function describePlan(summary: PlanSummary, planOnly = false): string {
  if (!summary.available) return "The plan is not ready yet. I'll post here when it is.";
  const bits = [
    summary.taskCount !== undefined ? `${summary.taskCount} tasks` : undefined,
    summary.peakWorkers !== undefined ? `up to ${summary.peakWorkers} workers at once` : undefined,
    // The planner's label ("~44 min with 5 parallel workers vs ~193 min sequential") is cut to the time itself.
    summary.wallClock ? `about ${summary.wallClock.replace(/^~/, "").replace(/ with .*$/, "")}` : undefined,
    summary.estimate === undefined && summary.cost ? `estimated cost ${summary.cost}` : undefined,
  ].filter((bit): bit is string => bit !== undefined);
  const opening = planOnly ? `${PLAN_ONLY_TEXT}. The plan` : "Plan ready";
  const head = bits.length > 0 ? `${opening}: ${bits.join(", ")}.` : `${opening}${planOnly ? " is ready to read" : ""}.`;
  const money = summary.estimate === undefined ? "" : ` ${summary.estimate}.`;
  return summary.approved ? `${head}${money} It is already approved.` : `${head}${money}`;
}

export interface StartResult {
  readonly started: boolean;
  readonly message: string;
}

/**
 * Runs planning again from where it stopped: harnessd reuses the saved spec, research, architecture and every feature or
 * task already done, so only the unfinished part is paid for. Used by the Retry form and by `/retry`.
 */
export async function retryPlanning(client: HarnessdClient): Promise<{ readonly triggered: boolean; readonly message: string }> {
  const result = rec(await client.call("plan.retry", { wait: false }, { timeoutMs: 120_000 }));
  if (result.alreadyRunning === true) return { triggered: false, message: "Planning is already running. I will post progress here." };
  return result.triggered === false
    ? { triggered: false, message: "Planning could not be restarted yet." }
    : { triggered: true, message: "Planning restarted from where it stopped. I will post progress here." };
}

/** The explicit "Start build" click: approve the plan preview, then ask the coordinator to run. */
export async function startBuild(client: HarnessdClient, crew = ""): Promise<StartResult> {
  const plan = readPlanSummary(await client.call("plan.get", {}, { timeoutMs: 120_000 }));
  if (!plan.available) return { started: false, message: describePlan(plan) };
  const approval = rec(
    await client.call("plan.approveStart", {
      explicitStartBuildClick: true,
      ...(plan.planId ? { planId: plan.planId } : {}),
      ...(plan.preset ? { preset: plan.preset } : {}),
    }),
  );
  if (approval.approved !== true) {
    const decision = rec(rec(approval.approval).decision);
    return { started: false, message: str(decision.message) ?? "The plan was not approved." };
  }
  const started = rec(
    await client.call("build.start", { wait: false, ...(crew.trim() ? { crew } : {}) }, { opId: `build-${crypto.randomUUID()}`, timeoutMs: 120_000 }),
  );
  return started.started === true
    ? { started: true, message: "Build started. I'll post progress here as the work moves." }
    : { started: false, message: "The plan is approved but the build did not start." };
}
