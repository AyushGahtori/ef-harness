import { PROVIDER_DEFAULTS } from "../models/model-catalog.js";
import { providerRoute } from "../models/provider-relay.js";
import { resolveDeepSeekTaskPolicy, taskProfileForWorkerBand } from "../models/task-model-policy.js";
import { taskBandForPlannedTask, type PlannedTaskRow } from "./build-coordinator-support.js";

/** The model used when no provider key is saved. Matches the no-key branch of the provider connection. */
const NO_KEY_FALLBACK_MODEL = PROVIDER_DEFAULTS.openai.strong;

/**
 * The model a builder attempt runs with, decided the same way the attempt decides it: the DeepSeek task policy
 * when that provider is configured, otherwise the provider route's model, otherwise the no-key fallback.
 * It reads only the in-memory key and static tables. Unlike the provider connection it starts no relay, so the
 * coordinator can call it for a task that is not running yet.
 */
export function plannedWorkerModel(
  keyInfo: { readonly provider: string } | null,
  task: PlannedTaskRow,
  attemptNumber: number,
): string {
  if (keyInfo?.provider === "deepseek") {
    return resolveDeepSeekTaskPolicy(taskProfileForWorkerBand(taskBandForPlannedTask(task), attemptNumber)).model;
  }
  return keyInfo ? providerRoute(keyInfo.provider).model : NO_KEY_FALLBACK_MODEL;
}

/** The graph nodes a task's brief is compiled from: the task itself and the requirements it implements. */
export function briefSourceIds(task: PlannedTaskRow): string[] {
  return [...new Set([task.taskId, ...task.implementsRequirementIds])];
}

/** Why a task was held, as the coordinator sees it. Pause and stop are user actions; a user hold is `hold`. */
export function holdReasonFor(flags: { readonly paused: boolean; readonly stopped: boolean }): "paused" | "stopped" | "hold" {
  if (flags.paused) return "paused";
  if (flags.stopped) return "stopped";
  return "hold";
}
