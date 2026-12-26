/**
 * A task that was built before and opened again can find its code already there. The worker then has nothing to change.
 * The checks decide: every one that can run here must pass on the code as it is.
 */
import type { GitWorkspace } from "@ef-harness/planner";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import type { BuildCoordinator } from "./build-coordinator.js";
import { randomHex, type PlannedTaskRow } from "./build-coordinator-support.js";
import { execGit } from "./git-exec.js";
import { checkoutForChecks } from "./project-setup.js";

export type Fit =
  /** Never built before: an empty answer is the failure it always was. */
  | { readonly kind: "not_built_before" }
  | { readonly kind: "fits"; readonly checks: readonly string[]; readonly sha: string }
  | { readonly kind: "no"; readonly why: string };

export async function alreadyFits(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  sandbox: Awaited<ReturnType<BuildCoordinator["createCheckSandbox"]>>,
  task: PlannedTaskRow,
  checks: ReturnType<BuildCoordinator["resolveAcceptancePlan"]>["checks"],
  base: string,
): Promise<Fit> {
  const built = await execGit(["-C", git.repo, "log", base, "-F", `--grep=EF-Task: ${task.taskId}`, "--format=%H%x00%B%x00"]);
  // `--grep` finds the words anywhere: the whole trailer line must be this task's.
  const earlier = built.stdout.split("\0").some((part) => part.split(/\r?\n/).includes(`EF-Task: ${task.taskId}`));
  if (built.status !== 0 || !earlier) return { kind: "not_built_before" };
  // What you asked to change has no check of its own, so passing checks would not show that it was done.
  if ((task.changes?.length ?? 0) > 0) return { kind: "no", why: "The worker changed nothing, so what you asked to change was not done." };
  const slot = await checkoutForChecks(self, runtime, git, base, `fits-${randomHex(4)}`);
  try {
    const passed: string[] = [];
    for (const spec of checks) {
      // Pages, addresses and journeys need the running app, which the final check starts.
      if (spec.surface === "browser" || spec.surface === "api" || spec.gate === "feature_journey") continue;
      const run = await sandbox.runner.run({ attemptId: `fits-${task.taskId}`, checkoutPath: slot, spec });
      if (run.status !== "pass") return { kind: "no", why: `The worker changed nothing, and the code that is there does not pass the check ${spec.exportName ?? spec.entryPoint}.` };
      passed.push(spec.checkId);
    }
    return passed.length === 0
      ? { kind: "no", why: "The worker changed nothing, and no check of this task can show that the code already does the work." }
      : { kind: "fits", checks: passed, sha: base };
  } finally {
    git.removeSlot(slot);
  }
}
