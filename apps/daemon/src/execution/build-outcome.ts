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

/**
 * Every task passed but the merge check refused a feature: which feature, which step, and what to do. `refused` maps a
 * feature to the queue trace, whose first line names the failing check (`<step or feature>:<command or script>: ...`).
 */
export function mergeRefusedMessage(refused: Readonly<Record<string, string>>): string {
  const [featureId, trace] = Object.entries(refused)[0] ?? ["", ""];
  const lines = trace.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  const first = lines[0] ?? "no reason was reported";
  const script = /\bfeatures\/[\w./-]+\.(?:test|spec)\.[cm]?[jt]s\b/.exec(first)?.[0];
  const named = /^(typecheck|lint|build|migrations|static-audit|combined:budget)\b/.exec(first)?.[1];
  const step =
    script !== undefined
      ? `the script ${script}`
      : named === undefined
        ? "the merge"
        : ({ "static-audit": "the safety scan", "combined:budget": "the time limit" }[named] ?? `the ${named} step`);
  // The line that says what broke, not the stack around it.
  const error = lines.find((line) => /^(?:[A-Za-z]*Error\b|error\b)/.test(line)) ?? first;
  const others = Object.keys(refused).length - 1;
  const more = others > 0 ? ` (and ${String(others)} more feature${others === 1 ? "" : "s"})` : "";
  return `All tasks passed, but ${featureId}${more} could not be added to your app: ${step} failed. ${error.slice(0, 400)} Build again to retry it (finished tasks are kept), or ask in the chat to fix this error.`;
}

/** Called when the run returns a result. */
export function settleBuild(self: BuildCoordinator, runtime: ActiveProjectRuntime, result: BuildRunResult): BuildRunResult {
  if (result.status === "failed") {
    releaseRemainingInFlightTasks(runtime.stateDb, result.failedTaskIds);
    setPhaseSafely(self, "stopped");
    // The normal path ends with `build.completed`. A first setup that did not pass returns before it.
    if (result.gate0Result && result.gate0Result.status !== "gate0_pass") {
      emitFailed(self, runtime, "first_setup", "The first setup of the project did not pass its checks.", true);
    }
  } else if (result.status === "stopped") {
    freeOrphanedTasks(runtime.stateDb);
    // Closing EF is not the owner stopping the work: it comes back as paused, with Resume.
    setPhaseSafely(self, self.stopReason === "daemon_shutdown" ? "paused" : "stopped");
  }
  return result;
}

/** Called when the run threw. */
export function settleBuildFailure(self: BuildCoordinator, runtime: ActiveProjectRuntime, error: unknown): void {
  freeOrphanedTasks(runtime.stateDb);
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
    const row = db.writer.prepare("SELECT COUNT(*) AS n FROM task_runtime WHERE state IN ('ACCEPTED', 'MERGED_TO_FEATURE') AND task NOT IN (SELECT id FROM nodes WHERE json_extract(fields, '$.band') = 'phase0')").get() as { n?: unknown } | undefined;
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

/**
 * A build that is only now starting has nobody working on a task: one still marked as being built is left over from a
 * backend that died, and would be reported as waiting for ever. Quick changes are built elsewhere and keep theirs.
 */
export function freeOrphanedTasks(db: ProjectStateDb): void {
  try {
    db.writer.prepare("UPDATE task_runtime SET state = 'READY', holder_attempt = NULL, submission_pending = 0 WHERE state IN ('LEASED', 'CODING', 'STATIC_AUDIT', 'CLEAN_VERIFY') AND feature <> 'quick'").run();
  } catch {
    // A database without the table has no tasks.
  }
}

/**
 * Ensures a failed build never leaves tasks stranded in active worker states (`live=1, failed=0`):
 * failed task IDs are transitioned to `EXHAUSTED` and any remaining in-flight rows return to `READY`.
 */
export function releaseRemainingInFlightTasks(db: ProjectStateDb, failedTaskIds: readonly string[]): void {
  try {
    if (failedTaskIds.length > 0) {
      const markExhausted = db.writer.prepare(
        "UPDATE task_runtime SET state = 'EXHAUSTED', holder_attempt = NULL, submission_pending = 0, updated_rev = updated_rev + 1 WHERE task = ? AND state IN ('LEASED', 'CODING', 'STATIC_AUDIT', 'CLEAN_VERIFY')",
      );
      for (const taskId of failedTaskIds) {
        markExhausted.run([taskId]);
      }
    }
  } catch {
    // A database without the table has no tasks.
  }
  freeOrphanedTasks(db);
}

/** The words name what is on the screen: EF Center, its System group, the Models & Budget page, the Project limit box and its Save. */
export function capReachedMessage(spentMicroUsd: number, capMicroUsd: number): string {
  const dollars = (micro: number): string => "$" + (micro / 1_000_000).toFixed(2);
  const used = `${dollars(spentMicroUsd)} of ${dollars(capMicroUsd)} used`;
  return `Build paused: spending cap reached (${used}). Raise it in EF Center, under System, Models & Budget: type a new Project limit and press Save. Then say /resume.`;
}
