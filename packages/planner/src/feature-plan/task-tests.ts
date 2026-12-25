/**
 * Every feature task that writes logic gets one test file of its own. Decided by code: the path follows from the
 * task's id, so no two tasks share a file. It is added to the write scope only, so it counts against no file limit.
 */
import { featureSlugFromRoot, normalizePath } from "./scope.js";
import { isSharedRegistryFile, type FeaturePlanDocument, type PlannedTask } from "./types.js";

/** The script the build puts into a new app: it runs one test file the way the merge gate does. Under tests/, so no audit reads it as app code. */
export const TEST_RUNNER = "tests/ef-run.cjs";

export const TASK_TEST_FILE = /^tests\/.+\.(?:test|spec)\.[cm]?[jt]sx?$/i;

export function testFileOf(writeScope: readonly string[]): string | null {
  return writeScope.find((file) => TASK_TEST_FILE.test(file)) ?? null;
}

/** Code with something to test: not a re-export file, not a file of types, not a test. */
export function writesLogic(files: readonly string[]): boolean {
  return files.some((file) => {
    const path = normalizePath(file);
    const name = path.slice(path.lastIndexOf("/") + 1);
    return path.startsWith("src/") && /\.[cm]?[jt]sx?$/.test(name) && !/^(?:index\.|types?\.|main\.)|\.d\.ts$|\.types\./.test(name) && !isSharedRegistryFile(file);
  });
}

export function addTaskTests(plans: readonly FeaturePlanDocument[]): { readonly plans: FeaturePlanDocument[]; readonly added: number } {
  const all = plans.flatMap((plan) => [...plan.tasks, plan.integration]);
  // A test file that one of EF's own checks runs is the judge, and no worker writes it.
  const checked = new Set(all.flatMap((task) => task.checks.map((check) => normalizePath(check.entryPoint ?? ""))));
  let added = 0;
  const out = plans.map((plan) => {
    const slug = plan.featureId.replace(/^F-/i, "").toLowerCase().replace(/[^a-z0-9-]+/g, "-");
    const give = (task: PlannedTask): PlannedTask => {
      if (testFileOf(task.writeScope) !== null || !writesLogic(task.files)) return task;
      const root = task.files.find((file) => /^src\/features\/[^/]+\//i.test(file));
      const file = `tests/${root ? featureSlugFromRoot(root.split("/").slice(0, 3).join("/")) : slug}/${task.id.replace(/[^A-Za-z0-9._-]+/g, "-").toLowerCase()}.test.ts`;
      if (checked.has(normalizePath(file))) return task;
      added += 1;
      return { ...task, writeScope: [...task.writeScope, file] };
    };
    return { ...plan, tasks: plan.tasks.map(give), integration: give(plan.integration) };
  });
  return { plans: out, added };
}
