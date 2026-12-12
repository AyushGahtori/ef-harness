import crypto from "node:crypto";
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
  };
}

export function describePlan(summary: PlanSummary): string {
  if (!summary.available) return "The plan is not ready yet. I'll post here when it is.";
  const bits = [
    summary.taskCount !== undefined ? `${summary.taskCount} tasks` : undefined,
    summary.peakWorkers !== undefined ? `up to ${summary.peakWorkers} workers at once` : undefined,
    summary.wallClock ? `about ${summary.wallClock}` : undefined,
    summary.cost ? `estimated cost ${summary.cost}` : undefined,
  ].filter((bit): bit is string => bit !== undefined);
  const head = bits.length > 0 ? `Plan ready: ${bits.join(", ")}.` : "Plan ready.";
  return summary.approved ? `${head} It is already approved.` : head;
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
