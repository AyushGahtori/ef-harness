/**
 * Planning repair: patch the features already planned. Never deletes a completed feature and never
 * re-runs feature planning. A gap counts as fixed only when a recheck no longer reports its id.
 */
import {
  entryPointKind,
  expectsProse,
  isNextjs,
  nextRouteFile,
  nonNextRouteCovered,
  routeMatches,
  type CompletenessFailure,
  type FeaturePlanDocument,
  type GateCapability,
  type GateRoute,
  type PlannedCheck,
  type PlannedTask,
} from "@ef-harness/planner";
import type { DevCompletedFeature } from "../resume/checkpoint-store.js";
import { derivedContractId, derivedHttpContracts, type DerivedContract, type RouteName } from "./architecture-contracts.js";
import { createHash } from "node:crypto";
import { MAX_REPAIR_PASSES, REPAIR_SPEND_CAP_RATIO, REPAIR_SPEND_FLOOR_MICRO_USD } from "./planning-gate-repair.js";
import { addRealDependencies, plainGapLabel, type RealDependencyResult } from "./planning-plan-gate.js";
import { applyValidatedPatch, type PatchedFeature } from "./planning-repair-patch.js";
import { repairLeafGroupTasks } from "./planning-plan-normalize.js";
import type { PlanningContractSpec } from "./planning-stage.js";

const PHASE0 = new Set(["phase0", "phase0-foundation"]);
/**
 * G4, G5, G7 and G8 are warnings (matching planning-plan-gate.ts): architect-stage risks/targets/operations
 * and phase0-owned gaps have no feature owner to repair during planning.
 */
const BLOCKING = new Set(["G1", "G2", "G3", "G6"]);

export interface RepairGap {
  readonly gapId: string;
  readonly rule: string;
  readonly featureId: string;
  readonly subject: string;
  readonly message: string;
  readonly label: string;
  readonly phase0: boolean;
  readonly blocking: boolean;
  readonly rung: "auto" | "task" | "feature" | "stop";
}

export function gapIdOf(rule: string, featureId: string, subject: string): string {
  return `${rule}:${featureId}:${subject}`;
}

export function contradictionGapId(type: string, routeOrExport: string): string {
  return `C:${type}:${routeOrExport}`;
}

function phase0Owner(featureId: string): boolean {
  return featureId.length === 0 || PHASE0.has(featureId);
}

const QUOTED = /"([^"\n]+)"|'([^'\n]+)'/;

export function quotedLiteral(expected: string): string | null {
  if (!expectsProse(expected)) return null;
  const match = QUOTED.exec(expected);
  const literal = match?.[1] ?? match?.[2];
  if (literal === undefined || literal.trim().length === 0) return null;
  return literal;
}

export function classifyFailure(failure: CompletenessFailure, plans: readonly FeaturePlanDocument[] = []): RepairGap {
  const phase0 = phase0Owner(failure.featureId);
  let rung: RepairGap["rung"] = "stop";
  if (!phase0) {
    if (failure.rule === "G2" && /has no task writing /.test(failure.message)) rung = "auto";
    else if (failure.rule === "G2" || failure.rule === "G1" || failure.rule === "G6" || failure.rule === "G3") rung = "feature";
    else if (failure.rule === "G4") rung = "auto";
    else if (failure.rule === "G5" && g5Quoted(failure, plans)) rung = "auto";
    else if (failure.rule === "G5") rung = "task";
    else rung = "stop";
  }
  return {
    gapId: gapIdOf(failure.rule, failure.featureId, failure.subject),
    rule: failure.rule,
    featureId: failure.featureId,
    subject: failure.subject,
    message: failure.message,
    label: gapLabel(failure, plans),
    phase0,
    blocking: !phase0 && BLOCKING.has(failure.rule),
    rung,
  };
}

function g5Quoted(failure: CompletenessFailure, plans: readonly FeaturePlanDocument[]): boolean {
  const expected = checkExpected(plans, failure.subject);
  return expected !== null && quotedLiteral(expected) !== null;
}

function checkExpected(plans: readonly FeaturePlanDocument[], checkId: string): string | null {
  for (const plan of plans) {
    for (const task of [...plan.tasks, plan.integration]) {
      const check = task.checks.find((item) => item.id === checkId);
      if (check !== undefined) return check.example.expected;
    }
  }
  return null;
}

function gapLabel(failure: CompletenessFailure, plans: readonly FeaturePlanDocument[]): string {
  const plain = plainGapLabel(failure);
  if (plain.length > 0) return plain;
  if (failure.rule === "G4") {
    const edge = /^(\S+) <- (\S+)$/.exec(failure.subject);
    const consumer = edge?.[1] ?? "";
    const producer = edge?.[2] ?? "";
    const exportName = /consumes (\S+) from/.exec(failure.message)?.[1] ?? "export";
    const from = featureOfTask(plans, consumer) || failure.featureId;
    const to = featureOfTask(plans, producer);
    if (from.length > 0 && to.length > 0) return `the ${exportName} link from ${from} to ${to}`;
  }
  if (failure.rule === "G5") return "a check that needs a closer look";
  return failure.subject;
}

function featureOfTask(plans: readonly FeaturePlanDocument[], taskId: string): string {
  for (const plan of plans) {
    if ([...plan.tasks, plan.integration].some((task) => task.id === taskId)) return plan.featureId;
  }
  return "";
}

export function gapsFromPlanResult(
  result: {
    readonly completeness?: {
      readonly blocking: readonly CompletenessFailure[];
      readonly softFailures?: readonly CompletenessFailure[];
    } | null;
  },
  plans: readonly FeaturePlanDocument[] = [],
): RepairGap[] {
  const completeness = result.completeness;
  if (completeness === undefined || completeness === null) return [];
  return gapsFromCompleteness(completeness.blocking, completeness.softFailures ?? [], plans);
}

export function gapsFromCompleteness(
  blocking: readonly CompletenessFailure[],
  soft: readonly CompletenessFailure[] = [],
  plans: readonly FeaturePlanDocument[] = [],
): RepairGap[] {
  const seen = new Set<string>();
  const gaps: RepairGap[] = [];
  for (const failure of [...blocking, ...soft]) {
    const gap = classifyFailure(failure, plans);
    if (seen.has(gap.gapId)) continue;
    seen.add(gap.gapId);
    gaps.push(gap);
  }
  return gaps;
}

export function plansOf(completed: Readonly<Record<string, { readonly featurePlan: FeaturePlanDocument }>>): FeaturePlanDocument[] {
  return Object.values(completed).map((feature) => feature.featurePlan);
}

function routeSlug(route: string): string {
  const slug = route.replace(/^\//, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "root";
}

function pathOf(value: string): string {
  const trimmed = value.trim().replace(/^#(?=\/)/, "");
  const embedded = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S+)$/i.exec(trimmed);
  return embedded?.[1] ?? trimmed;
}

function methodOf(route: GateRoute, explicit?: string | null): string {
  if (route.kind === "page_route") return "GET";
  if (typeof explicit === "string" && explicit.trim().length > 0) return explicit.trim().toUpperCase();
  const embedded = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.exec(route.value.trim());
  return embedded?.[1]?.toUpperCase() ?? "GET";
}

function taskExportsName(task: PlannedTask, route: string): boolean {
  const slug = routeSlug(route).replace(/-/g, "").toLowerCase();
  if (slug.length === 0) return false;
  return (task.exports ?? []).some((name) => {
    const normalized = name.toLowerCase();
    return normalized.includes(slug) || slug.includes(normalized);
  });
}

function taskOwnsContract(task: PlannedTask, route: string, contracts: readonly { readonly id: string; readonly route: string }[]): boolean {
  const path = pathOf(route);
  return task.contractIds.some((id) => {
    const contract = contracts.find((item) => item.id === id);
    if (contract === undefined) return false;
    return pathOf(contract.route) === path || contract.route.includes(path);
  });
}

/** The leaf that exports the handler or component, else the feature integration task. */
export function routeProducerId(
  plan: FeaturePlanDocument,
  route: string,
  contracts: readonly { readonly id: string; readonly route: string }[] = [],
): string {
  for (const task of plan.tasks) {
    if (taskOwnsContract(task, route, contracts) || taskExportsName(task, route)) return task.id;
  }
  return plan.integration.id;
}

export function routeAdapterTask(args: {
  readonly featureId: string;
  readonly route: GateRoute;
  readonly file: string;
  readonly plan: FeaturePlanDocument;
  readonly method?: string | null;
  readonly contracts?: readonly { readonly id: string; readonly route: string }[];
}): PlannedTask {
  const path = pathOf(args.route.value);
  const method = methodOf(args.route, args.method);
  const id = `${args.featureId}-route-${routeSlug(path)}`;
  const dependsOn = routeProducerId(args.plan, path, args.contracts ?? []);
  const owner = [...args.plan.tasks, args.plan.integration].find((task) => task.id === dependsOn);
  const entry = args.route.kind === "page_route" ? `GET ${path}` : `${method} ${path}`;
  const check: PlannedCheck = {
    id: `${id}-check`,
    kind: args.route.kind === "page_route" ? "ui" : "api",
    requirementIds: owner?.requirementIds ?? [],
    visibility: "visible",
    entryPoint: entry,
    example: { input: entry, expected: "200", assertion: "status is 200" },
  };
  return {
    id,
    goal: args.route.kind === "page_route" ? `Add the ${path} page file` : `Add the ${method} ${path} route file`,
    writeScope: [args.file],
    files: [args.file],
    touches: ["route"],
    requirementIds: owner?.requirementIds ?? [],
    dependsOn: [dependsOn],
    level: "Junior",
    behaviors: [args.route.kind === "page_route" ? `GET ${path} responds` : `${method} ${path} responds`],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: [],
    entityIds: [],
    exports: [],
    consumes: [],
    checks: [check],
  };
}

function scopeCovers(scope: string, file: string): boolean {
  if (scope === file) return true;
  if (scope.endsWith("/**")) return file.startsWith(scope.slice(0, -2));
  return false;
}

function routeFileWritten(plan: FeaturePlanDocument, file: string): boolean {
  return [...plan.tasks, plan.integration].some((task) => task.writeScope.some((scope) => scopeCovers(scope, file)));
}

export interface RouteAdapterAdded {
  readonly featureId: string;
  readonly taskId: string;
  readonly file: string;
  readonly route: string;
}

/** G2 route-file adapters. No model call. Non-Next stacks are left unchanged. */
export function applyRouteAdapters(
  plans: readonly FeaturePlanDocument[],
  routes: readonly GateRoute[],
  framework: string | undefined,
): { readonly plans: FeaturePlanDocument[]; readonly added: RouteAdapterAdded[] } {
  if (!isNextjs(framework)) return { plans: [...plans], added: [] };
  const added: RouteAdapterAdded[] = [];
  const nextPlans = plans.map((plan) => {
    const mine = routes.filter((route) => route.featureId === plan.featureId);
    const extras: PlannedTask[] = [];
    for (const route of mine) {
      const file = nextRouteFile({ ...route, value: pathOf(route.value) });
      // Any feature that already writes the file covers the route (as the gate sees it): a second writer would collide.
      if (plans.some((other) => routeFileWritten(other, file)) || added.some((item) => item.file === file)) continue;
      const task = routeAdapterTask({ featureId: plan.featureId, route, file, plan });
      extras.push(task);
      added.push({ featureId: plan.featureId, taskId: task.id, file, route: pathOf(route.value) });
    }
    if (extras.length === 0) return plan;
    // The integration slot must depend on every leaf, or the plan fails its own validator on the next full check.
    const integration = {
      ...plan.integration,
      dependsOn: [...new Set([...plan.integration.dependsOn, ...extras.map((task) => task.id)])],
    };
    return { ...plan, tasks: [...plan.tasks, ...extras], integration };
  });
  return { plans: nextPlans, added };
}

export interface NonNextRouteBound {
  readonly featureId: string;
  readonly taskId: string;
  readonly route: string;
}

/**
 * G2 without a model call for non-Next stacks (Vite, React, Express, Fastify, SPA hash routes, etc.).
 * When a feature declares a route that no task's writeScope or check covers yet, binds a runnable check
 * for that route onto the most relevant task in the feature so G2 passes cleanly without extra files.
 */
export function applyNonNextRouteCoverage(
  plans: readonly FeaturePlanDocument[],
  routes: readonly GateRoute[],
  framework: string | undefined,
): { readonly plans: FeaturePlanDocument[]; readonly bound: NonNextRouteBound[] } {
  if (isNextjs(framework)) return { plans: [...plans], bound: [] };
  const usedCheckIds = new Set(
    plans.flatMap((plan) => [...plan.tasks, plan.integration].flatMap((task) => task.checks.map((check) => check.id))),
  );
  const bound: NonNextRouteBound[] = [];
  const nextPlans = plans.map((original) => {
    let plan = original;
    const mine = routes.filter((route) => route.featureId === plan.featureId);
    for (const route of mine) {
      if (nonNextRouteCovered([...plan.tasks, plan.integration], route.value)) continue;
      const path = pathOf(route.value);
      if (!path.startsWith("/")) continue;
      const method = methodOf(route);
      const entry = route.kind === "page_route" ? `GET ${path}` : `${method} ${path}`;
      const targetId = routeProducerId(plan, path);
      const slug = routeSlug(path);
      let checkId = `${targetId}-route-${slug}-check`;
      let suffix = 2;
      while (usedCheckIds.has(checkId)) {
        checkId = `${targetId}-route-${slug}-check-${String(suffix)}`;
        suffix += 1;
      }
      usedCheckIds.add(checkId);
      const attach = (task: PlannedTask): PlannedTask => ({
        ...task,
        checks: [
          ...task.checks,
          {
            id: checkId,
            kind: route.kind === "page_route" ? "ui" : "api",
            requirementIds: [...task.requirementIds],
            visibility: "visible",
            entryPoint: entry,
            example: { input: entry, expected: "200", assertion: "expect(res.status).toBe(200);" },
          },
        ],
      });
      const isLeaf = plan.tasks.some((task) => task.id === targetId);
      if (isLeaf) {
        plan = { ...plan, tasks: plan.tasks.map((task) => (task.id === targetId ? attach(task) : task)) };
      } else {
        plan = { ...plan, integration: attach(plan.integration) };
      }
      bound.push({ featureId: plan.featureId, taskId: targetId, route: path });
    }
    return plan;
  });
  return { plans: nextPlans, bound };
}

function routeMethodFromEntryPoint(entryPoint: string): string | null {
  const match = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.exec(entryPoint.trim());
  return match?.[1]?.toUpperCase() ?? null;
}

function routePathFromEntryPoint(entryPoint: string): string {
  const text = entryPoint.trim().replace(/^#(?=\/)/, "").replace(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/i, "");
  return text.split(/[\s?#]/)[0] ?? text;
}

function contractSlug(contract: ContractProducerInput): string {
  let text = contract.id.replace(/^contract:/i, "");
  if (text.toLowerCase().startsWith(contract.featureId.toLowerCase())) {
    text = text.slice(contract.featureId.length).replace(/^[:_-]+/, "");
  }
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "contract";
}

function contractMethod(contract: ContractProducerInput): string {
  const embedded = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.exec(contract.route.trim());
  return (contract.method ?? embedded?.[1] ?? "GET").toUpperCase();
}

/** The common directory of the feature's files, else `src/<feature-slug>`. */
function featureRootOfPlan(plan: FeaturePlanDocument): string {
  const files = plan.tasks
    .flatMap((task) => [...task.files])
    .map((file) => file.replaceAll("\\", "/").replace(/^\.\//, ""))
    .filter((file) => file.includes("/"));
  if (files.length === 0) {
    const slug = plan.featureId.replace(/^F-/, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return `src/${slug.length > 0 ? slug : "feature"}`;
  }
  let common = segmentsOfDir(files[0] ?? "");
  for (const file of files.slice(1)) {
    const parts = segmentsOfDir(file);
    let kept = 0;
    while (kept < common.length && kept < parts.length && common[kept] === parts[kept]) kept += 1;
    common = common.slice(0, kept);
  }
  return common.length > 0 ? common.join("/") : "src";
}

function segmentsOfDir(file: string): string[] {
  return file.split("/").slice(0, -1);
}

function uniqueFile(file: string, used: Set<string>): string {
  let candidate = file;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = file.replace(/(\.[a-z0-9]+)$/i, `-${suffix}$1`);
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export interface AddedContractTask {
  readonly featureId: string;
  readonly taskId: string;
  readonly contractId: string;
  readonly file: string;
}

/** The part of a contract a repair needs; a derived stub and a full PlanningContractSpec both satisfy it. */
export interface ContractProducerInput {
  readonly id: string;
  readonly featureId: string;
  readonly route: string;
  readonly method?: string;
  readonly statuses?: readonly { readonly code: number; readonly errorCode?: string; readonly when: string }[];
}

/**
 * G1 without a model call. A contract produced by a feature must be listed by one of that feature's
 * tasks. If a task already exercises the contract's route, bind it; otherwise add the smallest leaf
 * task that produces the contract, under the feature root, with a runnable route check. The new task
 * is wired into the integration slot. Already-covered contracts are left untouched.
 */
export function applyContractProducers(
  plans: readonly FeaturePlanDocument[],
  contracts: readonly ContractProducerInput[],
): { readonly plans: FeaturePlanDocument[]; readonly added: AddedContractTask[] } {
  const added: AddedContractTask[] = [];
  const usedTaskIds = new Set(plans.flatMap((plan) => [...plan.tasks, plan.integration].map((task) => task.id)));
  const usedFiles = new Set(
    plans.flatMap((plan) => [...plan.tasks, plan.integration].flatMap((task) => [...task.files, ...task.writeScope])).map((file) => file.replaceAll("\\", "/").toLowerCase()),
  );
  const usedCheckIds = new Set(plans.flatMap((plan) => [...plan.tasks, plan.integration].flatMap((task) => task.checks.map((check) => check.id))));

  const out = plans.map((original) => {
    let plan = original;
    for (const contract of contracts) {
      if (contract.featureId !== plan.featureId) continue;
      if (plan.tasks.some((task) => task.contractIds.includes(contract.id)) || plan.integration.contractIds.includes(contract.id)) continue;
      const hasRoute = contract.route.trim().length > 0;
      const slug = contractSlug(contract);
      const featureLabel = plan.featureId.replace(/^F-/, "");
      let owner: PlannedTask | undefined;
      if (hasRoute) {
        const path = pathOf(contract.route);
        const method = contractMethod(contract);
        // Prefer a task whose check matches both HTTP method and path; fall back to path-only only when the check has no method.
        owner =
          plan.tasks.find((task) =>
            task.checks.some(
              (check) =>
                routeMethodFromEntryPoint(check.entryPoint) === method &&
                routeMatches(path, routePathFromEntryPoint(check.entryPoint)),
            ),
          ) ??
          plan.tasks.find((task) =>
            task.checks.some(
              (check) =>
                routeMethodFromEntryPoint(check.entryPoint) === null &&
                routeMatches(path, routePathFromEntryPoint(check.entryPoint)),
            ),
          );
      } else {
        // Route-less contract (CLI, library, local store, internal service): match an existing leaf task by slug.
        const compactSlug = slug.replace(/-/g, "").toLowerCase();
        owner = plan.tasks.find((task) => {
          const hay = `${task.id} ${task.goal} ${task.files.join(" ")} ${(task.exports ?? []).join(" ")}`.toLowerCase().replace(/[^a-z0-9]+/g, "");
          return compactSlug.length >= 3 && hay.includes(compactSlug);
        });
      }
      if (owner !== undefined) {
        plan = {
          ...plan,
          tasks: plan.tasks.map((task) => (task === owner ? { ...task, contractIds: [...new Set([...task.contractIds, contract.id])] } : task)),
        };
        continue;
      }
      const baseId = `${featureLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "feature"}-${slug}`;
      let taskId = baseId;
      let idSuffix = 2;
      while (usedTaskIds.has(taskId)) {
        taskId = `${baseId}-${idSuffix}`;
        idSuffix += 1;
      }
      usedTaskIds.add(taskId);
      const file = uniqueFile(`${featureRootOfPlan(plan)}/contracts/${slug}.ts`, usedFiles);
      const success = contract.statuses?.find((status) => status.code >= 200 && status.code < 300)?.code ?? 200;
      let checkId = `${taskId}-check`;
      let checkSuffix = 2;
      while (usedCheckIds.has(checkId)) {
        checkId = `${taskId}-check-${checkSuffix}`;
        checkSuffix += 1;
      }
      usedCheckIds.add(checkId);
      const firstFeatureReq = plan.tasks.find((item) => item.requirementIds.length > 0)?.requirementIds[0];
      const requirementIds =
        plan.integration.requirementIds.length > 0
          ? [...plan.integration.requirementIds]
          : firstFeatureReq !== undefined
            ? [firstFeatureReq]
            : [];
      const path = hasRoute ? pathOf(contract.route) : "";
      const method = hasRoute ? contractMethod(contract) : "";
      const humanSlug = slug.replace(/-/g, " ");
      const task: PlannedTask = {
        id: taskId,
        goal: hasRoute ? `Handle ${method} ${path} for ${featureLabel}` : `Implement ${humanSlug} contract for ${featureLabel}`,
        writeScope: [file],
        files: [file],
        touches: hasRoute ? ["route"] : [],
        requirementIds,
        dependsOn: [],
        level: "Junior",
        behaviors: [hasRoute ? `${method} ${path} returns ${String(success)}` : `${humanSlug} contract validates and returns expected output`],
        taskType: "leaf",
        integrationSlot: null,
        contractIds: [contract.id],
        entityIds: [],
        exports: [],
        consumes: [],
        checks: [
          hasRoute
            ? {
                id: checkId,
                kind: "api",
                requirementIds,
                visibility: "visible",
                entryPoint: `${method} ${path}`,
                example: { input: "{}", expected: String(success), assertion: `expect(res.status).toBe(${String(success)});` },
              }
            : {
                id: checkId,
                kind: "unit",
                requirementIds,
                visibility: "visible",
                entryPoint: file,
                example: { input: "{}", expected: "ok", assertion: "expect(result).toBeDefined();" },
              },
        ],
      };
      plan = {
        ...plan,
        tasks: [...plan.tasks, task],
        integration: {
          ...plan.integration,
          dependsOn: [...new Set([...plan.integration.dependsOn, taskId])],
        },
      };
      added.push({ featureId: plan.featureId, taskId, contractId: contract.id, file });
    }
    return plan;
  });
  return { plans: out, added };
}

function applyTrivialG5(plans: readonly FeaturePlanDocument[], gaps: readonly RepairGap[]): FeaturePlanDocument[] {
  const checks = new Set(gaps.filter((gap) => gap.rule === "G5" && gap.rung === "auto").map((gap) => gap.subject));
  if (checks.size === 0) return [...plans];
  return plans.map((plan) => {
    let changed = false;
    const fix = (task: PlannedTask): PlannedTask => {
      const checksNext = task.checks.map((check) => {
        if (!checks.has(check.id)) return check;
        const literal = quotedLiteral(check.example.expected);
        if (literal === null || literal === check.example.expected) return check;
        changed = true;
        return { ...check, example: { ...check.example, expected: literal } };
      });
      if (checksNext.every((check, index) => check === task.checks[index])) return task;
      return { ...task, checks: checksNext };
    };
    const tasks = plan.tasks.map(fix);
    const integration = fix(plan.integration);
    if (!changed) return plan;
    return { ...plan, tasks, integration };
  });
}

/**
 * G5 without a model call: fixes unknown bare entry points (binding to a matching export or the task's
 * primary module file) and trims quoted prose expectations on module checks.
 */
export function applyDeterministicG5Fixes(plans: readonly FeaturePlanDocument[]): {
  readonly plans: FeaturePlanDocument[];
  readonly fixedCount: number;
} {
  const exportedExact = new Set<string>();
  const exportedLower = new Map<string, string>();
  for (const plan of plans) {
    for (const task of [...plan.tasks, plan.integration]) {
      for (const name of task.exports ?? []) {
        exportedExact.add(name);
        const lower = name.toLowerCase();
        if (!exportedLower.has(lower)) exportedLower.set(lower, name);
      }
    }
  }
  let fixedCount = 0;
  const nextPlans = plans.map((plan) => {
    let changed = false;
    const fixTask = (task: PlannedTask): PlannedTask => {
      const primaryModule = task.files.find((file) => entryPointKind(file) === "module");
      const checksNext = task.checks.map((check) => {
        let nextEntry = check.entryPoint;
        let nextExpected = check.example.expected;
        const trimmed = nextEntry.trim();
        const kind = entryPointKind(trimmed);
        if (kind === "other" && !exportedExact.has(trimmed)) {
          const matchedExport = exportedLower.get(trimmed.toLowerCase());
          if (matchedExport !== undefined) {
            nextEntry = matchedExport;
          } else if (primaryModule !== undefined) {
            nextEntry = primaryModule;
          }
        }
        const finalKind = entryPointKind(nextEntry);
        const isModule = finalKind === "module" || (finalKind === "other" && exportedExact.has(nextEntry.trim()));
        if (isModule && expectsProse(nextExpected)) {
          const literal = quotedLiteral(nextExpected);
          if (literal !== null) nextExpected = literal;
        }
        if (nextEntry === check.entryPoint && nextExpected === check.example.expected) return check;
        changed = true;
        fixedCount += 1;
        return { ...check, entryPoint: nextEntry, example: { ...check.example, expected: nextExpected } };
      });
      if (checksNext.every((check, index) => check === task.checks[index])) return task;
      return { ...task, checks: checksNext };
    };
    const tasks = plan.tasks.map(fixTask);
    const integration = fixTask(plan.integration);
    return changed ? { ...plan, tasks, integration } : plan;
  });
  return { plans: nextPlans, fixedCount };
}

export interface AddedCapabilityTask {
  readonly featureId: string;
  readonly taskId: string;
  readonly capabilityId: string;
  readonly file: string;
}

function capabilityCovered(plans: readonly FeaturePlanDocument[], capability: GateCapability): boolean {
  const words = capability.keywords.map((word) => word.toLowerCase());
  return plans.some((plan) =>
    [...plan.tasks, plan.integration].some((task) => {
      const checkText = task.checks.map((check) => `${check.id} ${check.entryPoint}`).join(" ");
      const text = `${task.id} ${task.goal} ${task.writeScope.join(" ")} ${task.behaviors.join(" ")} ${checkText}`.toLowerCase();
      return words.some((word) => text.includes(word));
    }),
  );
}

/**
 * G6 without a model call for feature-owned capabilities. When an active feature owns a capability that
 * no task mentions yet, adds a focused leaf task under that feature's root and wires it into the
 * integration slot. Phase0-owned capabilities are left alone (non-blocking warnings).
 */
export function applyCapabilityCoverage(
  plans: readonly FeaturePlanDocument[],
  capabilities: readonly GateCapability[],
): { readonly plans: FeaturePlanDocument[]; readonly added: AddedCapabilityTask[] } {
  if (capabilities.length === 0) return { plans: [...plans], added: [] };
  const usedTaskIds = new Set(plans.flatMap((plan) => [...plan.tasks, plan.integration].map((task) => task.id)));
  const usedFiles = new Set(
    plans
      .flatMap((plan) => [...plan.tasks, plan.integration].flatMap((task) => [...task.files, ...task.writeScope]))
      .map((file) => file.replaceAll("\\", "/").toLowerCase()),
  );
  const usedCheckIds = new Set(
    plans.flatMap((plan) => [...plan.tasks, plan.integration].flatMap((task) => task.checks.map((check) => check.id))),
  );
  const added: AddedCapabilityTask[] = [];
  const current = [...plans];

  for (const capability of capabilities) {
    if (phase0Owner(capability.featureId)) continue;
    if (capabilityCovered(current, capability)) continue;
    const planIndex = current.findIndex((plan) => plan.featureId === capability.featureId);
    if (planIndex === -1) continue;
    const plan = current[planIndex]!;
    const featureLabel = plan.featureId.replace(/^F-/, "");
    const rawSlug = capability.id.replace(/^(?:cap|capability):/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "capability";
    const keyword = capability.keywords[0] ?? rawSlug.replace(/-/g, " ");
    const baseId = `${featureLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "feature"}-${rawSlug}`;
    let taskId = baseId;
    let suffix = 2;
    while (usedTaskIds.has(taskId)) {
      taskId = `${baseId}-${String(suffix)}`;
      suffix += 1;
    }
    usedTaskIds.add(taskId);
    const file = uniqueFile(`${featureRootOfPlan(plan)}/${rawSlug}.ts`, usedFiles);
    let checkId = `${taskId}-check`;
    let checkSuffix = 2;
    while (usedCheckIds.has(checkId)) {
      checkId = `${taskId}-check-${String(checkSuffix)}`;
      checkSuffix += 1;
    }
    usedCheckIds.add(checkId);
    const firstFeatureReq = plan.tasks.find((item) => item.requirementIds.length > 0)?.requirementIds[0];
    const requirementIds =
      plan.integration.requirementIds.length > 0
        ? [...plan.integration.requirementIds]
        : firstFeatureReq !== undefined
          ? [firstFeatureReq]
          : [];
    const task: PlannedTask = {
      id: taskId,
      goal: `Implement ${keyword} support for ${featureLabel}`,
      writeScope: [file],
      files: [file],
      touches: [],
      requirementIds,
      dependsOn: [],
      level: "Junior",
      behaviors: [`Handles ${keyword} behavior for ${featureLabel}`],
      taskType: "leaf",
      integrationSlot: null,
      contractIds: [],
      entityIds: [],
      exports: [],
      consumes: [],
      checks: [
        {
          id: checkId,
          kind: "unit",
          requirementIds,
          visibility: "visible",
          entryPoint: file,
          example: { input: "{}", expected: "ok", assertion: "expect(result).toBeDefined();" },
        },
      ],
    };
    current[planIndex] = {
      ...plan,
      tasks: [...plan.tasks, task],
      integration: {
        ...plan.integration,
        dependsOn: [...new Set([...plan.integration.dependsOn, taskId])],
      },
    };
    added.push({ featureId: plan.featureId, taskId, capabilityId: capability.id, file });
  }
  return { plans: current, added };
}

export interface DeterministicRepair {
  readonly plans: FeaturePlanDocument[];
  readonly added: RouteAdapterAdded[];
  readonly routesBound: readonly NonNextRouteBound[];
  readonly dependencies: RealDependencyResult;
  readonly contracts: DerivedContract[];
  /** Leaf-group tasks whose internal id, goal and paths were replaced with descriptive ones. */
  readonly leafGroupRenames: readonly { readonly featureId: string; readonly from: string; readonly to: string }[];
  /** Contract producer tasks or bindings added without a model call. */
  readonly contractsAdded: readonly AddedContractTask[];
  /** Feature-owned capability tasks added without a model call. */
  readonly capabilitiesAdded: readonly AddedCapabilityTask[];
  /** Cycle edges that were not added. The feature gap goes to R2. */
  readonly cycleGaps: RepairGap[];
}

export function applyDeterministicRepairs(args: {
  readonly plans: readonly FeaturePlanDocument[];
  readonly gaps: readonly RepairGap[];
  readonly routes: readonly GateRoute[];
  readonly framework: string | undefined;
  readonly namesByFeature?: ReadonlyMap<string, readonly RouteName[]>;
  readonly contracts?: readonly { readonly id: string; readonly featureId: string; readonly route: string; readonly method?: string }[];
  readonly capabilities?: readonly GateCapability[];
}): DeterministicRepair {
  // G3: internal leaf-group ids are planner bookkeeping, not task names. Repair them before routing or the
  // chain's route adapters/contract tasks are named from the old ids.
  const leafGroup = repairLeafGroupTasks(args.plans);
  const routed = applyRouteAdapters(leafGroup.plans, args.routes, args.framework);
  const nonNextRouted = applyNonNextRouteCoverage(routed.plans, args.routes, args.framework);
  const trivial = applyTrivialG5(nonNextRouted.plans, args.gaps);
  const g5Fixed = applyDeterministicG5Fixes(trivial);
  const dependencies = addRealDependencies(g5Fixed.plans);
  const cycleGaps = dependencies.cycles.map((cycle) => {
    const featureId = featureOfTask(dependencies.plans, cycle.taskId);
    const to = featureOfTask(dependencies.plans, cycle.dependsOn);
    const message = `${featureId} G4: task ${cycle.taskId} consumes ${cycle.exportName} from ${cycle.dependsOn} but adding the edge would cycle.`;
    return {
      gapId: gapIdOf("G4", featureId, `${cycle.taskId} <- ${cycle.dependsOn}`),
      rule: "G4",
      featureId,
      subject: `${cycle.taskId} <- ${cycle.dependsOn}`,
      message,
      label: `the ${cycle.exportName} link from ${featureId} to ${to}`,
      phase0: phase0Owner(featureId),
      blocking: false,
      rung: "feature" as const,
    };
  });
  const features = [...new Set(args.plans.map((plan) => plan.featureId))].map((id) => ({
    id,
    names: args.namesByFeature?.get(id) ?? namesFromRoutes(id, args.routes),
  }));
  // Architectures saved before contract completion existed never got their stubs, so a resumed run derives them here.
  const contracts = derivedHttpContracts({
    features,
    existing: (args.contracts ?? []).map((contract) => ({
      id: contract.id,
      route: contract.route,
      ...(contract.method !== undefined ? { method: contract.method } : {}),
    })),
  });
  // G1: a contract whose producer feature has no task listing it gets a small producer task. Include the
  // contracts derived above, so a stub added in this pass is covered in the same pass.
  const contractInputs: ContractProducerInput[] = [
    ...(args.contracts ?? []),
    ...contracts.map((contract) => planningContractFromDerived(contract)),
  ];
  const produced = applyContractProducers(dependencies.plans, contractInputs);
  // G6: cover feature-owned capabilities deterministically when passed in.
  const capCovered = applyCapabilityCoverage(produced.plans, args.capabilities ?? []);
  return {
    plans: capCovered.plans,
    added: routed.added,
    routesBound: nonNextRouted.bound,
    dependencies,
    contracts,
    leafGroupRenames: leafGroup.renames,
    contractsAdded: produced.added,
    capabilitiesAdded: capCovered.added,
    cycleGaps,
  };
}

function namesFromRoutes(featureId: string, routes: readonly GateRoute[]): RouteName[] {
  return routes
    .filter((route) => route.featureId === featureId)
    .map((route) => ({ kind: route.kind, value: pathOf(route.value), method: route.kind === "page_route" ? "GET" : null }));
}

export function removableTaskIds(gaps: readonly RepairGap[], plan: FeaturePlanDocument): string[] {
  const ids = new Set<string>();
  const tasks = [...plan.tasks, plan.integration];
  for (const gap of gaps) {
    if (tasks.some((task) => task.id === gap.subject)) ids.add(gap.subject);
    const edge = /^(\S+) <- (\S+)$/.exec(gap.subject);
    if (edge?.[1] !== undefined && tasks.some((task) => task.id === edge[1])) ids.add(edge[1]);
    if (edge?.[2] !== undefined && tasks.some((task) => task.id === edge[2])) ids.add(edge[2]);
    for (const task of tasks) {
      if (task.checks.some((check) => check.id === gap.subject)) ids.add(task.id);
    }
  }
  return [...ids];
}

/** Applies an R1/R2 patch and checks it. Rejects a whole-plan reply and any removal of a task the gaps did not name. */
export function applyFeatureRepairPatch(
  plan: FeaturePlanDocument,
  response: Record<string, unknown> | undefined,
  gaps: readonly RepairGap[],
  knownTaskIds?: ReadonlySet<string>,
): PatchedFeature | string {
  return applyValidatedPatch(plan, response, removableTaskIds(gaps, plan), knownTaskIds);
}

export function changedTaskIds(before: FeaturePlanDocument, after: FeaturePlanDocument): string[] {
  const previous = new Map([...before.tasks, before.integration].map((task) => [task.id, JSON.stringify(task)] as const));
  const changed: string[] = [];
  for (const task of [...after.tasks, after.integration]) {
    const old = previous.get(task.id);
    if (old === undefined || old !== JSON.stringify(task)) changed.push(task.id);
  }
  return changed;
}

export function readPlanningSpend(read: (() => number) | undefined): { readonly known: boolean; readonly value: number | null } {
  if (read === undefined) return { known: false, value: null };
  try {
    const value = read();
    if (typeof value !== "number" || !Number.isFinite(value)) return { known: false, value: null };
    return { known: true, value };
  } catch {
    return { known: false, value: null };
  }
}

export interface RepairSpend {
  /** False when the ledger cannot be read. Never treat that as zero. */
  readonly known: boolean;
  readonly firstPassMicroUsd: number | null;
  readonly repairMicroUsd: number | null;
}

export interface RepairPassResult {
  readonly blocking: readonly RepairGap[];
  readonly all: readonly RepairGap[];
}

export interface RepairHooks {
  readonly recheck: () => Promise<RepairPassResult>;
  readonly patchTask: (featureId: string, taskId: string, gap: RepairGap) => Promise<{ readonly authorCalls: number }>;
  readonly patchFeature: (featureId: string, gaps: readonly RepairGap[]) => Promise<{ readonly plannerCalls: number; readonly authorCalls: number }>;
  readonly spend: () => RepairSpend;
  readonly emit: (name: string, payload: Record<string, unknown>) => void;
  readonly signal?: AbortSignal;
}

export interface RepairOutcome {
  readonly stop: "clear" | "no_progress" | "spend_cap" | "pass_budget" | "aborted";
  readonly left: readonly RepairGap[];
  readonly plannerCalls: number;
  readonly authorCalls: number;
  readonly passes: readonly number[];
  readonly spendUnknown: boolean;
}

export function joinRepairLabels(labels: readonly string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1] ?? ""}`;
}

function blockingCount(gaps: readonly RepairGap[]): number {
  return gaps.filter((gap) => gap.blocking).length;
}

function taskIdForGap(gap: RepairGap, plan: FeaturePlanDocument | undefined): string | null {
  if (plan === undefined) return null;
  const tasks = [...plan.tasks, plan.integration];
  if (tasks.some((task) => task.id === gap.subject)) return gap.subject;
  const owner = tasks.find((task) => task.checks.some((check) => check.id === gap.subject));
  return owner?.id ?? null;
}

function replacePlan(
  completed: Record<string, DevCompletedFeature>,
  featureId: string,
  plan: FeaturePlanDocument,
): void {
  const current = completed[featureId];
  if (current === undefined) return;
  const liveIds = new Set([...plan.tasks, plan.integration].map((task) => task.id));
  completed[featureId] = {
    ...current,
    featurePlan: plan,
    workerBriefs: current.workerBriefs.filter(([taskId]) => liveIds.has(taskId)),
  };
}

/** True when the deterministic repair pass already fixed this gap, so we must not spend a model call re-patching it. */
function isGapResolvedDeterministically(
  gap: RepairGap,
  completed: Readonly<Record<string, DevCompletedFeature>>,
  deterministic: DeterministicRepair,
): boolean {
  const plan = completed[gap.featureId]?.featurePlan;
  if (plan === undefined) return false;
  const tasks = [...plan.tasks, plan.integration];
  if (gap.rule === "G1") {
    return tasks.some((task) => task.contractIds.includes(gap.subject));
  }
  if (gap.rule === "G2") {
    const targetPath = pathOf(gap.subject);
    return (
      deterministic.added.some((item) => item.featureId === gap.featureId && item.route === targetPath) ||
      deterministic.routesBound.some((item) => item.featureId === gap.featureId && item.route === targetPath)
    );
  }
  if (gap.rule === "G3") {
    if (deterministic.leafGroupRenames.some((rename) => rename.featureId === gap.featureId && rename.from === gap.subject)) {
      return true;
    }
    const target = tasks.find((task) => task.id === gap.subject);
    if (target === undefined) return false;
    return (
      !/leafgroup/i.test(target.id) &&
      !/leafgroup/i.test(target.goal) &&
      !target.writeScope.some((scope) => /leafgroup/i.test(scope))
    );
  }
  if (gap.rule === "G6") {
    return deterministic.capabilitiesAdded.some(
      (item) => item.featureId === gap.featureId && item.capabilityId === gap.subject,
    );
  }
  if (gap.rule === "G5" && gap.rung === "auto") {
    for (const task of tasks) {
      const check = task.checks.find((item) => item.id === gap.subject);
      if (check !== undefined) return !expectsProse(check.example.expected);
    }
  }
  return false;
}

/**
 * Patch loop. Two passes that do not shrink the blocking list stop with `planning.repair.no_progress`
 * and do not start a third. Completed features are updated in place and never deleted.
 */
export async function repairPlanning(args: {
  readonly completedFeatures: Record<string, DevCompletedFeature>;
  readonly initialGaps: readonly RepairGap[];
  readonly routes: readonly GateRoute[];
  readonly framework: string | undefined;
  readonly contracts: PlanningContractSpec[];
  readonly capabilities?: readonly GateCapability[];
  readonly namesByFeature?: ReadonlyMap<string, readonly RouteName[]>;
  readonly hooks: RepairHooks;
}): Promise<RepairOutcome> {
  let gaps = [...args.initialGaps];
  let stagnant = false;
  let plannerCalls = 0;
  let authorCalls = 0;
  let spendUnknown = false;
  const passes: number[] = [];
  const open = (): boolean => gaps.some((gap) => gap.blocking);
  // A call whose input (the feature plan and its gaps) was already sent and changed nothing is never sent again.
  const attempted = new Set<string>();
  const firstAttempt = (kind: string, id: string, list: readonly RepairGap[]): boolean => {
    const plan = args.completedFeatures[list[0]?.featureId ?? id]?.featurePlan;
    const key = createHash("sha1")
      .update(JSON.stringify([kind, id, list.map((gap) => gap.gapId).sort(), plan]))
      .digest("hex");
    if (attempted.has(key)) return false;
    attempted.add(key);
    return true;
  };

  for (let pass = 1; pass <= MAX_REPAIR_PASSES && open(); pass += 1) {
    if (args.hooks.signal?.aborted) {
      return { stop: "aborted", left: gaps, plannerCalls, authorCalls, passes, spendUnknown };
    }
    const spend = args.hooks.spend();
    if (!spend.known || spend.firstPassMicroUsd === null || spend.repairMicroUsd === null) {
      spendUnknown = true;
      args.hooks.emit("planning.repair.spend_unknown", { pass });
    } else if (spend.repairMicroUsd > Math.max(spend.firstPassMicroUsd * REPAIR_SPEND_CAP_RATIO, REPAIR_SPEND_FLOOR_MICRO_USD)) {
      for (const gap of gaps) args.hooks.emit("planning.gap", { ...publicGap(gap), state: "left" });
      return { stop: "spend_cap", left: gaps, plannerCalls, authorCalls, passes, spendUnknown };
    }
    passes.push(pass);
    const before = blockingCount(gaps);
    for (const gap of gaps) args.hooks.emit("planning.gap", { ...publicGap(gap), state: "found" });

    const deterministic = applyDeterministicRepairs({
      plans: plansOf(args.completedFeatures),
      gaps,
      routes: args.routes,
      framework: args.framework,
      ...(args.namesByFeature !== undefined ? { namesByFeature: args.namesByFeature } : {}),
      contracts: args.contracts,
      ...(args.capabilities !== undefined ? { capabilities: args.capabilities } : {}),
    });
    for (const plan of deterministic.plans) replacePlan(args.completedFeatures, plan.featureId, plan);
    for (const contract of deterministic.contracts) {
      if (args.contracts.some((item) => item.id === contract.id)) continue;
      args.contracts.push(planningContractFromDerived(contract));
    }
    for (const item of deterministic.added) {
      const payload: Record<string, unknown> = {
        featureId: item.featureId,
        taskId: item.taskId,
        file: item.file,
        route: item.route,
      };
      args.hooks.emit("planning.repair.route_adapter_added", payload);
      args.hooks.emit("planning.gap", {
        gapId: gapIdOf("G2", item.featureId, item.route),
        rule: "G2",
        featureId: item.featureId,
        label: item.route.startsWith("/api") ? `${item.route} endpoint` : `the ${item.route} page`,
        state: "fixing",
        rung: "auto",
      });
    }
    for (const rename of deterministic.leafGroupRenames) {
      args.hooks.emit("planning.repair.leaf_group_renamed", {
        featureId: rename.featureId,
        from: rename.from,
        to: rename.to,
      });
    }
    for (const item of deterministic.contractsAdded) {
      args.hooks.emit("planning.repair.contract_task_added", {
        featureId: item.featureId,
        taskId: item.taskId,
        contractId: item.contractId,
        file: item.file,
      });
    }
    const files = deterministic.added.map((item) => item.file).slice(0, 20);
    if (files.length > 0) args.hooks.emit("planning.files_changed", { files });

    // Filter out gaps already resolved by applyDeterministicRepairs so we never spend expensive model repair
    // calls re-patching a G1/G2/G3/G5 gap that deterministic code already fixed in this pass.
    const remainingGaps = gaps.filter((gap) => !isGapResolvedDeterministically(gap, args.completedFeatures, deterministic));
    const r2FromCycles = deterministic.cycleGaps.filter((gap) => !gap.phase0);
    const taskGaps = remainingGaps.filter((gap) => gap.rung === "task" && !gap.phase0);
    for (const gap of taskGaps) {
      const plan = args.completedFeatures[gap.featureId]?.featurePlan;
      const taskId = taskIdForGap(gap, plan);
      if (taskId === null) continue;
      if (!firstAttempt("task", taskId, [gap])) continue;
      args.hooks.emit("planning.gap", { ...publicGap(gap), state: "fixing", rung: "task" });
      const patched = await args.hooks.patchTask(gap.featureId, taskId, gap);
      authorCalls += patched.authorCalls;
    }
    const featureGaps = new Map<string, RepairGap[]>();
    for (const gap of remainingGaps) {
      if (gap.phase0 || gap.rung !== "feature") continue;
      const list = featureGaps.get(gap.featureId) ?? [];
      list.push(gap);
      featureGaps.set(gap.featureId, list);
    }
    for (const gap of r2FromCycles) {
      const list = featureGaps.get(gap.featureId) ?? [];
      if (!list.some((item) => item.gapId === gap.gapId)) list.push(gap);
      featureGaps.set(gap.featureId, list);
    }
    for (const [featureId, list] of featureGaps) {
      if (args.completedFeatures[featureId] === undefined) continue;
      if (!firstAttempt("feature", featureId, list)) continue;
      for (const gap of list) args.hooks.emit("planning.gap", { ...publicGap(gap), state: "fixing", rung: "feature" });
      const patched = await args.hooks.patchFeature(featureId, list);
      plannerCalls += patched.plannerCalls;
      authorCalls += patched.authorCalls;
    }

    const checked = await args.hooks.recheck();
    const after = blockingCount(checked.blocking);
    args.hooks.emit("planning.repair.pass", { pass, max: MAX_REPAIR_PASSES, gapsBefore: before, gapsAfter: after });
    const afterIds = new Set(checked.all.map((gap) => gap.gapId));
    for (const gap of gaps) {
      if (!afterIds.has(gap.gapId)) args.hooks.emit("planning.gap", { ...publicGap(gap), state: "fixed" });
    }
    gaps = [...checked.all];
    if (after >= before) {
      if (stagnant) {
        args.hooks.emit("planning.repair.no_progress", { pass, blocking: after });
        for (const gap of gaps) args.hooks.emit("planning.gap", { ...publicGap(gap), state: "left" });
        return { stop: "no_progress", left: gaps, plannerCalls, authorCalls, passes, spendUnknown };
      }
      stagnant = true;
    } else {
      stagnant = false;
    }
  }

  if (open()) {
    for (const gap of gaps) args.hooks.emit("planning.gap", { ...publicGap(gap), state: "left" });
    return { stop: "pass_budget", left: gaps, plannerCalls, authorCalls, passes, spendUnknown };
  }
  return { stop: "clear", left: [], plannerCalls, authorCalls, passes, spendUnknown };
}

function publicGap(gap: RepairGap): { gapId: string; rule: string; featureId: string; label: string; rung: RepairGap["rung"] } {
  return { gapId: gap.gapId, rule: gap.rule, featureId: gap.featureId, label: gap.label, rung: gap.rung };
}

export function planningContractFromDerived(contract: DerivedContract): PlanningContractSpec {
  const slug = contractPathSlug(contract);
  return {
    id: contract.id,
    featureId: contract.featureId,
    title: contract.route,
    entryPoint: `src/contracts/${slug}.ts`,
    schemaName: "Unknown",
    route: contract.route,
    method: contract.method,
    requestType: contract.requestType,
    responseType: contract.responseType,
    consumers: [],
    origin: "derived",
  };
}

function contractPathSlug(contract: DerivedContract): string {
  return derivedContractId(contract.featureId, contract.method, contract.path).split(":").pop() ?? "contract";
}

const WARNING_RULES: ReadonlySet<string> = new Set(["G4", "G5", "G7", "G8"]);

export function acceptAllowed(gaps: readonly RepairGap[]): boolean {
  return gaps.length > 0 && gaps.every((gap) => !gap.blocking || WARNING_RULES.has(gap.rule));
}

/** A stop may be accepted when the flag says so, or when every stored gap is a warning (G4/G5/G7/G8). Any other rule rejects. */
export function warningsAcceptable(
  gaps: readonly { readonly rule: string }[],
  acceptAllowedFlag: boolean | undefined,
): boolean {
  if (gaps.some((gap) => !WARNING_RULES.has(gap.rule))) return false;
  if (acceptAllowedFlag === true) return true;
  return gaps.length > 0 && gaps.every((gap) => WARNING_RULES.has(gap.rule));
}

