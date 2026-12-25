/** What a model error during coding means, and what the person is told (B10, S12). */
import type { AttemptExecutionResult } from "@ef-harness/worker-loop";
import { failureKind } from "../pipeline/failure-kind.js";
import { isModelNotFound } from "../models/model-catalog.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";

export interface CodingStop {
  /** `build`: the connection cannot go on, so everything pauses. `task`: only this task is set aside. */
  readonly scope: "build" | "task";
  readonly reason: string;
  readonly message: string;
  /** A rate limit: how long the provider asked to be left alone. */
  readonly retryAfterMs?: number;
}

const TASK_REASONS = new Set(["refusal", "context_overflow", "task_too_large_for_model"]);
const CONNECTION_REASONS = new Set([
  "auth",
  "billing",
  "rate_limit",
  "usage_limit",
  "overloaded",
  "stream_stall",
  "stream_terminated",
  "unknown_timeout",
  "malformed_request",
  "unknown",
]);
const USAGE_LIMIT = /usage[_ ]limit|quota exceeded|weekly (limit|cap)|plan limit|out of (credits|premium)/i;
const BILLING = /insufficient[ _-](quota|credit|balance|funds)|out of credit|payment required|credit balance is too low|\b402\b/i;

export interface StopContext {
  /** How the connection is named to the person. */
  readonly connection: string;
  readonly model: string;
  readonly taskTitle: string;
}

/** Null when the attempt ended for a reason that is not the model's (it then goes on to the usual checks). */
export function codingStop(
  result: Pick<AttemptExecutionResult, "outcome" | "reason"> | null,
  error: unknown,
  context: StopContext,
): CodingStop | null {
  if (result === null ? error === null : result.outcome !== "parked") return null;
  const said = error instanceof Error ? error.message : "";
  const given = result?.reason ?? (error as { kind?: unknown } | null)?.kind;
  let reason = typeof given === "string" ? given : "unknown";
  if (result !== null && !TASK_REASONS.has(reason) && !CONNECTION_REASONS.has(reason)) return null;
  // A signed-in or app model answers in words, not in status codes.
  if (CONNECTION_REASONS.has(reason) || result === null) {
    if (USAGE_LIMIT.test(said)) reason = "usage_limit";
    else if (BILLING.test(said)) reason = "billing";
    else if (failureKind(said) === "account") reason = "auth";
  }
  const { connection, model, taskTitle } = context;
  const task = (message: string): CodingStop => ({ scope: "task", reason, message });
  const build = (message: string): CodingStop => ({ scope: "build", reason, message });
  if (reason === "refusal") {
    return task(`The model refused the coding step of "${taskTitle}". Try it again with another model, or leave it out.`);
  }
  if (reason === "context_overflow" || reason === "task_too_large_for_model") {
    return task(`"${taskTitle}" is too big for ${model}. Try it again with a model that has a larger context window, or leave it out.`);
  }
  if (isModelNotFound(error)) {
    return build(`The model ${model} is not available on ${connection}. Choose another model for Workers, then resume the build.`);
  }
  const Name = connection.charAt(0).toUpperCase() + connection.slice(1);
  if (reason === "usage_limit") return build(`${Name} has reached its usage limit. Resume the build when the limit resets, or choose another connection for Workers.`);
  if (reason === "auth") return build(`${Name} refused the sign-in or API key. Fix it under System, Connections, then resume the build.`);
  if (reason === "billing") return build(`${Name} has no credit left. Add credit or choose another connection, then resume the build.`);
  if (reason === "rate_limit") {
    const wait = (error as { retryAfterMs?: unknown } | null)?.retryAfterMs;
    const asked = typeof wait === "number" && wait > 0 ? ` It asks for about ${String(Math.ceil(wait / 60_000))} minute(s).` : "";
    const stop = build(`${Name} is limiting requests.${asked} Wait, then resume the build.`);
    return typeof wait === "number" && wait > 0 ? { ...stop, retryAfterMs: wait } : stop;
  }
  const detail = said ? ` (${said.slice(0, 200)})` : "";
  return build(`${Name} kept failing${detail}. Check the connection and your internet, then resume the build.`);
}

/** Pauses the whole build, once, with the reason. The task that hit it is kept, not failed. */
export function pauseForModel(self: BuildCoordinator, runtime: ActiveProjectRuntime, message: string, retryAfterMs?: number): void {
  self.modelNote = message;
  if (retryAfterMs !== undefined) self.retryAt = self.now() + retryAfterMs;
  if (self.paused) return;
  self.paused = true;
  self.persistControlMeta(runtime.stateDb, { paused: true, stopped: self.stopped });
  self.emit([{ type: "build.paused", payload: { reason: "model_error", message, retryAt: self.retryAt, timestamp: self.now() } }]);
}
