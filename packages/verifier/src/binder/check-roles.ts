import { BindingDefectError } from "./errors.js";
import type { AcceptanceCheck, CheckRole } from "./types.js";

/**
 * The role a check plays on a repo that already has working code.
 * `delta` checks describe behavior the task adds or changes, so they must be red on the baseline.
 * `preservation` checks describe behavior that must keep working, so they pass before and after.
 * A check with no role keeps the old meaning: `isPreservationRegression` picks preservation, else delta.
 */
export function checkRoleOf(check: Pick<AcceptanceCheck, "checkRole" | "isPreservationRegression">): CheckRole {
  if (check.checkRole) return check.checkRole;
  return check.isPreservationRegression === true ? "preservation" : "delta";
}

/** True when the red-before-green gate should expect this check to pass on the baseline. */
export function isPreservationCheck(check: Pick<AcceptanceCheck, "checkRole" | "isPreservationRegression">): boolean {
  return checkRoleOf(check) === "preservation";
}

/** A role that contradicts the preservation flag is an authoring defect, not a worker failure. */
export function assertCheckRoleConsistent(check: Pick<AcceptanceCheck, "checkId" | "checkRole" | "isPreservationRegression">): void {
  if (check.checkRole === "preservation" && check.isPreservationRegression === false) {
    throw new BindingDefectError(
      "non_behavioral",
      `check ${check.checkId} is marked preservation but isPreservationRegression is false`,
      "non_behavioral",
    );
  }
  if (check.checkRole === "delta" && check.isPreservationRegression === true) {
    throw new BindingDefectError(
      "non_behavioral",
      `check ${check.checkId} is marked delta but isPreservationRegression is true`,
      "non_behavioral",
    );
  }
}

export interface ModificationTaskChecks {
  readonly taskId: string;
  readonly checks: readonly Pick<AcceptanceCheck, "checkId" | "checkRole" | "isPreservationRegression">[];
}

export interface ModificationCheckViolation {
  readonly taskId: string;
  readonly reason: "no_delta_check" | "role_conflict";
  readonly message: string;
}

/**
 * Each task that modifies existing behavior needs at least one delta check, otherwise a task whose
 * checks all pass on the baseline would be "done" without changing anything.
 */
export function validateModificationTaskChecks(tasks: readonly ModificationTaskChecks[]): ModificationCheckViolation[] {
  const violations: ModificationCheckViolation[] = [];
  for (const task of tasks) {
    let conflicted = false;
    for (const check of task.checks) {
      try {
        assertCheckRoleConsistent(check);
      } catch (error) {
        conflicted = true;
        violations.push({
          taskId: task.taskId,
          reason: "role_conflict",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (!conflicted && !task.checks.some((check) => checkRoleOf(check) === "delta")) {
      violations.push({
        taskId: task.taskId,
        reason: "no_delta_check",
        message: `task ${task.taskId} modifies existing behavior but has no delta check; add one that fails before the change`,
      });
    }
  }
  return violations;
}
