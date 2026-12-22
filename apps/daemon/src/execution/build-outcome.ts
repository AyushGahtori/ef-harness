/**
 * What a build run leaves behind (N8, N9): a project that is never "building" with no build, and a `build.failed`
 * event with a plain reason whenever a run ends before it could report itself.
 */
import type { ProjectStateDb } from "@ef-harness/db";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator, BuildRunResult } from "./build-coordinator.js";
import { BuildBlockedError } from "./build-preflight.js";

export type BuildStep = "checks" | "first_setup" | "coding" | "adding_to_folder" | "final_check";

const STEP_WORDS: Record<BuildStep, string> = {
  checks: "before any code was written",
  first_setup: "during the first setup",
  coding: "while coding",
  adding_to_folder: "while putting the finished parts together",
  final_check: "during the final check",
};

/** Called when the run returns a result. */
export function settleBuild(self: BuildCoordinator, runtime: ActiveProjectRuntime, result: BuildRunResult): BuildRunResult {
  if (result.status === "failed") {
    setPhaseSafely(self, "stopped");
    // The normal path ends with `build.completed`. A first setup that did not pass returns before it.
    if (result.gate0Result && result.gate0Result.status !== "gate0_pass") {
      emitFailed(self, runtime, "first_setup", "The first setup of the project did not pass its checks.", true);
    }
  } else if (result.status === "stopped") {
    // Closing EF is not the owner stopping the work: it comes back as paused, with Resume.
    setPhaseSafely(self, self.stopReason === "daemon_shutdown" ? "paused" : "stopped");
  }
  return result;
}

/** Called when the run threw. */
export function settleBuildFailure(self: BuildCoordinator, runtime: ActiveProjectRuntime, error: unknown): void {
  setPhaseSafely(self, "stopped");
  const blocked = error instanceof BuildBlockedError ? error : null;
  const reason = blocked ? blocked.message : plainReason(error);
  emitFailed(self, runtime, self.step, reason, true, blocked?.action);
}

function emitFailed(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  step: BuildStep,
  reason: string,
  retryHelps: boolean,
  action?: string,
): void {
  const finished = finishedTaskCount(runtime.stateDb);
  const where = finished > 0 ? `after ${String(finished)} finished task${finished === 1 ? "" : "s"}, ${STEP_WORDS[step]}` : STEP_WORDS[step];
  const untouched = finished === 0 && (step === "checks" || step === "first_setup") ? " Nothing in your folder changed." : "";
  self.emit([
    {
      type: "build.failed",
      payload: {
        projectId: runtime.projectId,
        step,
        reason,
        retryHelps,
        ...(action ? { action } : {}),
        message: `The build stopped ${where}. Reason: ${reason.replace(/\.?$/, ".")}${untouched}${retryHelps ? " You can start it again." : ""}`,
      },
    },
  ]);
}

/** The first line of the error, without the stack or a flood of command output. */
function plainReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const first = text.split(/\r?\n/).find((line) => line.trim().length > 0) ?? "unknown error";
  if (/EBUSY|EPERM|EACCES/.test(first)) return `A file is open in another program (${first.slice(0, 200)}). Close it and try again`;
  if (/ENOSPC/.test(first)) return "The disk is full";
  return first.slice(0, 300);
}

function finishedTaskCount(db: ProjectStateDb): number {
  try {
    const row = db.writer.prepare("SELECT COUNT(*) AS n FROM task_runtime WHERE state IN ('ACCEPTED', 'MERGED_TO_FEATURE')").get() as { n?: unknown } | undefined;
    return Number(row?.n ?? 0);
  } catch {
    return 0;
  }
}

function setPhaseSafely(self: BuildCoordinator, phase: "stopped" | "paused"): void {
  try {
    self.opts.projectRuntime.setPhase(phase);
  } catch {
    // The project was closed while the run ended. Opening it corrects the phase.
  }
}

/** Resume, or a new start, means the owner no longer wants anything paused (N9). Other holds stay. */
export function releasePauseHolds(db: ProjectStateDb): void {
  try {
    db.writer.prepare("DELETE FROM task_holds WHERE reason = 'user_pause'").run();
  } catch {
    // A database without the table has no holds.
  }
}
