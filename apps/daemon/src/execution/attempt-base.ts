import { resolveManifestConflicts } from "@ef-harness/integrator";
import { execGit } from "./git-exec.js";

const IDENTITY = {
  GIT_AUTHOR_NAME: "Harness",
  GIT_AUTHOR_EMAIL: "harness@local.invalid",
  GIT_COMMITTER_NAME: "Harness",
  GIT_COMMITTER_EMAIL: "harness@local.invalid",
};

export type AttemptBase =
  | { readonly ok: true; readonly sha: string }
  /** `partialSha` is the base composed so far; `conflictWith` is the ref that does not merge into it. */
  | { readonly ok: false; readonly conflictWith: string; readonly partialSha: string };

export async function git(repo: string, args: readonly string[]): Promise<{ readonly status: number; readonly out: string }> {
  const result = await execGit(args, {
    cwd: repo,
    env: { ...process.env, ...IDENTITY },
  });
  return { status: result.status ?? 1, out: result.stdout.trim() };
}

/**
 * The commit a task attempt starts from. It holds everything the task depends on: the merged leaves of its own feature,
 * `harness/integration`, and the feature branches of dependencies that have not landed yet. No branch is moved; when the
 * histories have diverged a merge commit is written directly to the object store.
 */
export async function composeAttemptBase(input: {
  readonly repo: string;
  readonly featureId: string;
  readonly dependencyFeatureIds: readonly string[];
}): Promise<AttemptBase> {
  const featureRef = `refs/heads/harness/f/${input.featureId}`;
  let current = (await git(input.repo, ["rev-parse", "--verify", `${featureRef}^{commit}`])).out;
  const others = [
    "refs/heads/harness/integration",
    ...[...new Set(input.dependencyFeatureIds)]
      .filter((id) => id !== input.featureId)
      .sort()
      .map((id) => `refs/heads/harness/f/${id}`),
  ];
  for (const ref of others) {
    const other = await git(input.repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (other.status !== 0 || other.out === current) continue;
    if ((await git(input.repo, ["merge-base", "--is-ancestor", other.out, current])).status === 0) continue;
    if ((await git(input.repo, ["merge-base", "--is-ancestor", current, other.out])).status === 0) {
      current = other.out;
      continue;
    }
    const tree = await git(input.repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", current, other.out]);
    const lines = tree.out.split(/\r?\n/).filter((line) => line !== "");
    let treeSha = lines[0] ?? "";
    const conflicts = lines.slice(1);
    if (tree.status !== 0) {
      // Packages both sides added are no conflict worth a model call: the lists are joined.
      if (tree.status !== 1) return { ok: false, conflictWith: ref, partialSha: current };
      const manifests = await resolveManifestConflicts(input.repo, { ours: current, theirs: other.out, tree: treeSha, paths: conflicts });
      if (manifests.remaining.length > 0) return { ok: false, conflictWith: ref, partialSha: current };
      treeSha = manifests.tree;
    }
    const commit = await git(input.repo, ["commit-tree", treeSha, "-p", current, "-p", other.out, "-m", `base: merge ${ref}`]);
    if (commit.status !== 0) return { ok: false, conflictWith: ref, partialSha: current };
    current = commit.out;
  }
  return { ok: true, sha: current };
}

/** The features whose tasks a task of this feature depends on. */
export function featuresBefore(
  tasks: readonly { readonly taskId: string; readonly featureId: string; readonly dependsOn: readonly string[] }[],
  featureId: string,
): string[] {
  const featureOfTask = new Map(tasks.map((task) => [task.taskId, task.featureId]));
  const before = tasks.filter((task) => task.featureId === featureId).flatMap((task) => task.dependsOn.map((id) => featureOfTask.get(id)));
  return [...new Set(before.filter((id): id is string => id !== undefined && id !== featureId))];
}

/**
 * Features that may land now, dependencies first. A feature lands only when its own tasks and every feature it depends
 * on (directly or through others) are fully accepted, because its branch carries their commits into integration.
 */
export function landingOrder(
  tasks: readonly { readonly taskId: string; readonly featureId: string; readonly dependsOn: readonly string[] }[],
  acceptedTaskIds: ReadonlySet<string>,
): string[] {
  const featureOfTask = new Map(tasks.map((task) => [task.taskId, task.featureId]));
  const needs = new Map<string, Set<string>>();
  const incomplete = new Set<string>();
  for (const task of tasks) {
    const set = needs.get(task.featureId) ?? new Set<string>();
    needs.set(task.featureId, set);
    if (!acceptedTaskIds.has(task.taskId)) incomplete.add(task.featureId);
    for (const dependency of task.dependsOn) {
      const feature = featureOfTask.get(dependency);
      if (feature !== undefined && feature !== task.featureId) set.add(feature);
    }
  }
  const order: string[] = [];
  const state = new Map<string, "visiting" | "landable" | "blocked">();
  const visit = (feature: string): boolean => {
    const seen = state.get(feature);
    // A cycle between features is allowed to resolve: its members land together through the first one.
    if (seen === "visiting") return true;
    if (seen !== undefined) return seen === "landable";
    state.set(feature, "visiting");
    let ok = !incomplete.has(feature);
    for (const other of needs.get(feature) ?? []) if (!visit(other)) ok = false;
    state.set(feature, ok ? "landable" : "blocked");
    if (ok) order.push(feature);
    return ok;
  };
  for (const feature of needs.keys()) visit(feature);
  return order;
}
