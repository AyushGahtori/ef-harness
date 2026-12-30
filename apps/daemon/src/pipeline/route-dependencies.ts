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

export interface ScreenCalls {
  readonly route: string;
  /** Contract ids the design says this page calls. */
  readonly calls: readonly string[];
}

/** The contracts a page task calls by the design and does not list. */
function missingCalls(task: PlannedTask, screens: readonly ScreenCalls[], routes: readonly OwnedRoute[]): string[] {
  const pages = new Set((task.wiringNeeds ?? []).filter((need) => need.kind === "route").map((need) => need.path));
  const called = screens.filter((screen) => pages.has(screen.route)).flatMap((screen) => screen.calls);
  return [...new Set(called)].filter((id) => !task.contractIds.includes(id) && routes.some((route) => route.id === id));
}

export interface RouteDependencyOptions {
  /**
   * Contracts whose types/stubs are already frozen in Phase 0. UI page tasks consuming a frozen
   * contract can run in parallel with backend route-handler tasks instead of waiting behind them;
   * the feature integration task still depends on both.
   */
  readonly frozenContractIds?: ReadonlySet<string>;
}

function isUiPageTask(task: PlannedTask): boolean {
  const hasPageWiring = (task.wiringNeeds ?? []).some((need) => need.kind === "route");
  const scopes = (task.writeScope ?? []).map((s) => s.replaceAll("\\", "/").toLowerCase());
  const writesApi = scopes.some((s) => s.includes("/api/") || s.includes("route.ts") || s.includes("handler"));
  if (writesApi) return false;
  if (hasPageWiring) return true;
  return scopes.some((s) => s.endsWith("/page.tsx") || s.endsWith("/page.jsx") || s.includes("/components/") || s.includes("/pages/"));
}

/**
 * A task that uses another feature's route (it lists the contract, or names the path) starts after the task that
 * writes that route. The edge is added by code; one that would close a cycle is left out.
 * When `options.frozenContractIds` includes a route's contract id, UI page tasks run in parallel against the
 * frozen contract stub while feature integration verifies end-to-end wiring.
 */
export function addRouteDependencies(
  plans: readonly FeaturePlanDocument[],
  routes: readonly OwnedRoute[],
  screens: readonly ScreenCalls[] = [],
  options: RouteDependencyOptions = {},
): RouteDependencyResult {
  const tasksOf = (plan: FeaturePlanDocument): readonly PlannedTask[] => [...plan.tasks, plan.integration];
  const integrationIds = new Set(plans.map((plan) => plan.integration.id));
  const frozen = options.frozenContractIds;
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
  const called = new Map<string, string[]>();
  for (const plan of plans) {
    for (const task of tasksOf(plan)) {
      const text = [task.goal, ...task.behaviors].join("\n");
      const calls = missingCalls(task, screens, routes);
      if (calls.length > 0) called.set(task.id, calls);
      // A page starts after every route it calls, its own feature's too — unless that contract is frozen in Phase 0.
      const uses = new Set((task.wiringNeeds ?? []).some((need) => need.kind === "route") ? [...task.contractIds, ...calls] : calls);
      const parallelViaStub = !integrationIds.has(task.id) && isUiPageTask(task);
      for (const route of routes) {
        const writer = writerOf.get(route.id);
        if (writer === undefined || writer === task.id || (route.featureId === plan.featureId && !uses.has(route.id))) continue;
        const named = route.route.startsWith("/") && route.route.length > 1 && new RegExp(`${escaped(route.route)}(?![\\w/{:-])`).test(text);
        if (!named && !task.contractIds.includes(route.id) && !calls.includes(route.id)) continue;
        if (parallelViaStub && frozen?.has(route.id)) continue;
        if (deps.get(task.id)!.has(writer) || reaches(writer, task.id)) continue;
        deps.get(task.id)!.add(writer);
        added.push({ taskId: task.id, dependsOn: writer });
      }
    }
  }
  if (added.length === 0 && called.size === 0) return { plans: [...plans], added };
  const changed = new Set(added.map((edge) => edge.taskId));
  const withDeps = (task: PlannedTask): PlannedTask => {
    const calls = called.get(task.id);
    if (calls === undefined && !changed.has(task.id)) return task;
    return { ...task, dependsOn: [...deps.get(task.id)!].sort(), ...(calls ? { contractIds: [...task.contractIds, ...calls] } : {}) };
  };
  return { plans: plans.map((plan) => ({ ...plan, tasks: plan.tasks.map(withDeps), integration: withDeps(plan.integration) })), added };
}
