import type { FeaturePlanDocument, PlannedTask } from "@ef-harness/planner";

export interface OwnedRoute {
  readonly id: string;
  readonly featureId: string;
  readonly route: string;
}

export interface RouteDependencyResult {
  readonly plans: FeaturePlanDocument[];
  readonly added: readonly { readonly taskId: string; readonly dependsOn: string }[];
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A task that uses another feature's route (it lists the contract, or names the path) starts after the task that
 * writes that route. The edge is added by code; one that would close a cycle is left out.
 */
export function addRouteDependencies(plans: readonly FeaturePlanDocument[], routes: readonly OwnedRoute[]): RouteDependencyResult {
  const tasksOf = (plan: FeaturePlanDocument): readonly PlannedTask[] => [...plan.tasks, plan.integration];
  const deps = new Map(plans.flatMap(tasksOf).map((task) => [task.id, new Set(task.dependsOn)] as const));
  const reaches = (from: string, target: string, seen = new Set<string>()): boolean =>
    from === target || (!seen.has(from) && (seen.add(from), [...(deps.get(from) ?? [])].some((next) => reaches(next, target, seen))));
  // The route adapter when there is one, else the first task of the owning feature that lists the contract.
  const writerOf = new Map<string, string>();
  for (const route of routes) {
    const listing = (plans.find((plan) => plan.featureId === route.featureId)?.tasks ?? []).filter((task) => task.contractIds.includes(route.id));
    const writer = listing.find((task) => /-route$/.test(task.id)) ?? listing[0];
    if (writer !== undefined) writerOf.set(route.id, writer.id);
  }

  const added: { taskId: string; dependsOn: string }[] = [];
  for (const plan of plans) {
    for (const task of tasksOf(plan)) {
      const text = [task.goal, ...task.behaviors].join("\n");
      for (const route of routes) {
        const writer = writerOf.get(route.id);
        if (writer === undefined || route.featureId === plan.featureId) continue;
        const named = route.route.startsWith("/") && route.route.length > 1 && new RegExp(`${escaped(route.route)}(?![\\w/{:-])`).test(text);
        if (!named && !task.contractIds.includes(route.id)) continue;
        if (deps.get(task.id)!.has(writer) || reaches(writer, task.id)) continue;
        deps.get(task.id)!.add(writer);
        added.push({ taskId: task.id, dependsOn: writer });
      }
    }
  }
  if (added.length === 0) return { plans: [...plans], added };
  const changed = new Set(added.map((edge) => edge.taskId));
  const withDeps = (task: PlannedTask): PlannedTask => (changed.has(task.id) ? { ...task, dependsOn: [...deps.get(task.id)!].sort() } : task);
  return { plans: plans.map((plan) => ({ ...plan, tasks: plan.tasks.map(withDeps), integration: withDeps(plan.integration) })), added };
}
