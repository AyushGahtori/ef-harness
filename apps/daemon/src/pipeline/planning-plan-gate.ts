/**
 * Plan completeness (WP8) and real dependencies (WP9) for one planning run. Pure functions over the plan documents and the
 * architecture rows, so the stage and the tests share one implementation.
 */
import {
  TASK_TEST_FILE,
  capabilitiesFromDecisions,
  type CapabilityNode,
  type CompletenessFailure,
  type FeaturePlanDocument,
  type GateCapability,
  type GateOperations,
  type GateQualityTarget,
  type GateRisk,
  type GateRoute,
  type GateTask,
  type PlanCompletenessInput,
} from "@ef-harness/planner";
import type { ParsedTask } from "@ef-harness/planner";

/**
 * G1, G2, G3 and feature-owned G6 stop the run when repairable. G4, G5, G7 and G8 are warnings.
 * G3 fires only when LEAFGROUP is in a task title or write scope (a stand-in), never for the planner-internal id.
 *
 * G7, G8, and any failure owned by `phase0` / `phase0-foundation` (or with no feature owner) are deliberately
 * warnings: no feature planner or repair pass can rewrite locked architecture/phase0 rows during planning, so
 * blocking on them would trap projects in an unrepairable `plan_incomplete` loop.
 */
const BLOCKING_RULES: ReadonlySet<CompletenessFailure["rule"]> = new Set(["G1", "G2", "G3", "G6"]);

/** Owners with no feature to re-plan (architect-level risks, quality targets, operations, foundation capabilities). */
const PHASE0_OWNERS: ReadonlySet<string> = new Set(["phase0", "phase0-foundation"]);

function hasNoFeatureOwner(featureId: string): boolean {
  return featureId.length === 0 || PHASE0_OWNERS.has(featureId);
}

/**
 * G5 for an entry point that is a bare name no task exports (not a route, not a page, not an export): a soft repair trigger.
 * Other G5 failures (a module check that expects prose) stay warnings.
 */
export const G5_UNKNOWN_ENTRY_HINT =
  "Each check's entry point must be a route (METHOD /path), a page path, or a name that one of your tasks lists in its exports; add the name to that task's exports or use the exported name.";

function isUnknownEntryPoint(failure: CompletenessFailure): boolean {
  return failure.rule === "G5" && failure.featureId.length > 0 && !PHASE0_OWNERS.has(failure.featureId) && /is not a module file, METHOD \/path, \/path, or an exported name/.test(failure.message);
}

export interface CompletenessSplit {
  readonly blocking: readonly CompletenessFailure[];
  /** Repairable on the normal repair rounds; warnings only on the final attempt. */
  readonly soft: readonly CompletenessFailure[];
  readonly warnings: readonly CompletenessFailure[];
}

/**
 * `standIn` holds the features whose plan is a deterministic stand-in (only with allowDeterministicFallback). A stand-in is
 * intentionally made of stand-in leaf tasks, so G3 does not block it. Every other G3 failure still blocks.
 */
export function splitCompleteness(
  failures: readonly CompletenessFailure[],
  standIn: ReadonlySet<string> = new Set(),
): CompletenessSplit {
  const counted = failures.filter((failure) => !(failure.rule === "G3" && standIn.has(failure.featureId)));
  const isBlocking = (failure: CompletenessFailure): boolean =>
    BLOCKING_RULES.has(failure.rule) && !hasNoFeatureOwner(failure.featureId);
  return {
    blocking: counted.filter(isBlocking),
    soft: counted.filter((failure) => isUnknownEntryPoint(failure)),
    warnings: counted.filter((failure) => !isBlocking(failure) && !isUnknownEntryPoint(failure)),
  };
}

/** What a failed run hands back: the blocking failures, the features to re-plan, and the owner-facing list. */
export interface PlanCompletenessOutcome {
  readonly blocking: readonly CompletenessFailure[];
  readonly featureIds: readonly string[];
  readonly notesByFeature: Readonly<Record<string, readonly string[]>>;
  /** Plain words, no ids: "the onboarding profile contract, the /onboarding page and POST /api/waitlist endpoint". */
  readonly missing: string;
  /** Soft gate failures (unknown G5 entry points) that still fail a non-final run. */
  readonly softFailures?: readonly CompletenessFailure[];
}

/** The stack name the gate needs for G2 ("Next.js" selects the App Router file mapping). */
export function frameworkFromStack(stackNames: readonly string[]): string | undefined {
  return stackNames.find((name) => name.toLowerCase().replace(/[\s.]/g, "") === "nextjs");
}

/** plan-quality's `nextAppRouter` fact: true when the stack has Next.js. */
export function nextAppRouterFromStack(stackNames: readonly string[]): boolean {
  return frameworkFromStack(stackNames) !== undefined;
}

/** Every task of every feature plan, the integration task included, in the gate's shape. */
export function gateTasksOf(plans: readonly FeaturePlanDocument[]): GateTask[] {
  return plans.flatMap((plan) =>
    [...plan.tasks, plan.integration].map((task) => ({
      id: task.id,
      title: task.goal,
      featureId: plan.featureId,
      writeScope: task.writeScope,
      contractIds: task.contractIds,
      dependsOn: task.dependsOn,
      exports: task.exports ?? [],
      consumedExports: (task.consumes ?? []).map((consume) => consume.export),
      behaviors: task.behaviors ?? [],
      checks: task.checks.map((check) => ({ id: check.id, entryPoint: check.entryPoint, expected: check.example.expected })),
    })),
  );
}

/** Feature routes from the architecture: each active feature node's `names` entries of kind page_route or http_route. */
export function readFeatureRoutes(db: { readonly writer: { all: (sql: string) => readonly unknown[] } }): GateRoute[] {
  let rows: readonly Record<string, unknown>[] = [];
  try {
    rows = db.writer.all("SELECT id, fields FROM nodes WHERE kind = 'feature' AND status = 'active' ORDER BY id") as readonly Record<
      string,
      unknown
    >[];
  } catch {
    return [];
  }
  const routes: GateRoute[] = [];
  for (const row of rows) {
    const featureId = typeof row.id === "string" ? row.id : "";
    const fields = parseRecord(row.fields);
    const names = Array.isArray(fields?.names) ? (fields.names as unknown[]) : [];
    for (const entry of names) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const kind = record.kind;
      const value = record.value;
      if ((kind === "page_route" || kind === "http_route") && typeof value === "string" && featureId.length > 0) {
        routes.push({ featureId, kind, value });
      }
    }
  }
  return routes;
}

function parseRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "string") return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function completenessInputFor(args: {
  readonly plans: readonly FeaturePlanDocument[];
  readonly contracts: readonly { readonly id: string; readonly featureId: string }[];
  readonly routes: readonly GateRoute[];
  readonly framework?: string | undefined;
  readonly capabilities?: readonly GateCapability[];
  readonly risks?: readonly GateRisk[];
  readonly qualityTargets?: readonly GateQualityTarget[];
  readonly operations?: GateOperations;
}): PlanCompletenessInput {
  return {
    ...(args.framework !== undefined ? { framework: args.framework } : {}),
    contracts: args.contracts.map((contract) => ({ id: contract.id, producer: contract.featureId })),
    routes: [...args.routes],
    tasks: gateTasksOf(args.plans),
    // G6 runs whenever the capability list is passed (an empty list means no capability was settled).
    ...(args.capabilities !== undefined ? { capabilities: args.capabilities } : {}),
    // G7 and G8 run only when the architect data exists; absent data is silent.
    ...(args.risks !== undefined ? { risks: args.risks } : {}),
    ...(args.qualityTargets !== undefined ? { qualityTargets: args.qualityTargets } : {}),
    ...(args.operations !== undefined ? { operations: args.operations } : {}),
  };
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function stringListValue(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** The settled decisions, in the shape the capability derivation reads. `plannedFeatureIds` limits who may own one. */
export function readCapabilities(
  db: { readonly writer: { all: (sql: string) => readonly unknown[] } },
  plannedFeatureIds?: ReadonlySet<string>,
): GateCapability[] {
  let rows: readonly Record<string, unknown>[] = [];
  try {
    rows = db.writer.all("SELECT id, kind, status, title, text, fields FROM nodes WHERE kind = 'decision' AND status = 'active' ORDER BY id") as readonly Record<
      string,
      unknown
    >[];
  } catch {
    return [];
  }
  const nodes: CapabilityNode[] = rows.map((row) => ({
    kind: textValue(row.kind),
    status: textValue(row.status),
    title: textValue(row.title),
    text: textValue(row.text),
    fields: parseRecord(row.fields) ?? {},
  }));
  return capabilitiesFromDecisions(nodes, plannedFeatureIds);
}

/**
 * The architect's risks, quality targets and operations, from the state nodes the gold-plan assembler reads. Each part is
 * undefined when its node is absent, so its rule does not run.
 */
export function readArchitectGate(db: { readonly writer: { all: (sql: string) => readonly unknown[] } }): {
  risks?: GateRisk[];
  qualityTargets?: GateQualityTarget[];
  operations?: GateOperations;
} {
  let rows: readonly Record<string, unknown>[] = [];
  try {
    rows = db.writer.all("SELECT id, kind, status, title, text, fields FROM nodes WHERE status = 'active' ORDER BY id") as readonly Record<
      string,
      unknown
    >[];
  } catch {
    return {};
  }
  const fieldsOf = (row: Record<string, unknown>) => parseRecord(row.fields) ?? {};
  const risksNode = rows.find((row) => row.id === "arch:risks");
  const risks: GateRisk[] | undefined = risksNode
    ? (Array.isArray(fieldsOf(risksNode).risks) ? (fieldsOf(risksNode).risks as unknown[]) : []).flatMap((item) => {
        if (!item || typeof item !== "object") return [];
        const record = item as Record<string, unknown>;
        if (typeof record.id !== "string") return [];
        return [
          {
            id: record.id,
            ...(typeof record.mitigation === "string" ? { mitigation: record.mitigation } : {}),
            ...(Array.isArray(record.covers) ? { covers: stringListValue(record.covers) } : {}),
            ...(typeof record.owner_feature === "string" ? { ownerFeature: record.owner_feature } : {}),
          },
        ];
      })
    : undefined;
  const qualityTargets: GateQualityTarget[] = rows
    .filter((row) => fieldsOf(row).arch_role === "quality_target")
    .map((row) => ({ name: textValue(row.title), provedBy: textValue(fieldsOf(row).proved_by) }));
  const opsNode = rows.find((row) => fieldsOf(row).arch_role === "operations");
  const operations: GateOperations | undefined = opsNode
    ? {
        environments: stringListValue(fieldsOf(opsNode).environments),
        deploy: textValue(fieldsOf(opsNode).deploy),
        logging: textValue(fieldsOf(opsNode).logging),
        backup: textValue(fieldsOf(opsNode).backup),
        rollback: textValue(fieldsOf(opsNode).rollback),
      }
    : undefined;
  return {
    ...(risks !== undefined ? { risks } : {}),
    ...(qualityTargets.length > 0 ? { qualityTargets } : {}),
    ...(operations !== undefined ? { operations } : {}),
  };
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"] as const;

/**
 * Every "METHOD /path" the design knows, in the shape `findContradictions` reads. A contract keeps its method beside its path;
 * without one any method fits. A page is opened with GET, and is no contract.
 */
export function routesForContradictions(
  contracts: readonly { readonly id: string; readonly route?: string; readonly method?: string }[],
  routes: readonly GateRoute[],
): { readonly contracts: { id: string; route: string }[]; readonly phase0Routes: string[] } {
  const colon = (path: string): string => path.trim().replace(/\[(?:\.\.\.)?([A-Za-z_]\w*)\]/g, ":$1");
  const withMethod = (path: string, method?: string): string => {
    if (!path.startsWith("/")) return path;
    return method === undefined || method === "" ? METHODS.map((name) => `${name} ${path}`).join("\n") : `${method.toUpperCase()} ${path}`;
  };
  return {
    contracts: contracts.map((contract) => ({ id: contract.id, route: withMethod(colon(contract.route ?? ""), contract.method) })),
    phase0Routes: routes.filter((route) => route.kind === "page_route").map((route) => withMethod(colon(route.value), "GET")),
  };
}

/** Such a task calls the routes of others: it answers none itself. */
const onlyTests = (writeScope: readonly string[]): boolean => writeScope.length > 0 && writeScope.every((file) => TASK_TEST_FILE.test(file));

/**
 * The plan's tasks in the shape `findContradictions` reads. Each check's entry point is a step the task implements, and its
 * expected result is a verification line; `featureOf` maps a task number back to its feature.
 */
export function plannedTasksForContradictions(plans: readonly FeaturePlanDocument[]): {
  readonly tasks: ParsedTask[];
  readonly featureOf: (task: ParsedTask) => string | undefined;
} {
  const flat = plans.flatMap((plan) => [...plan.tasks, plan.integration].map((task) => ({ featureId: plan.featureId, task })));
  const featureByNumber = new Map<number, string>();
  const tasks: ParsedTask[] = flat.map((item, index) => {
    const number = index + 1;
    featureByNumber.set(number, item.featureId);
    const checks = item.task.checks;
    return {
      number,
      title: item.task.goal,
      fields: { "owned write scope": item.task.writeScope.join(", ") },
      // An ownership verb makes a route count as this task's: the checker reads owners from steps that say "implement".
      steps: onlyTests(item.task.writeScope) ? [] : checks.map((check) => `Implement ${check.entryPoint}`),
      edgeCases: onlyTests(item.task.writeScope) ? checks.map((check) => check.entryPoint) : [],
      invariants: [],
      harmony: [],
      verification: checks.map((check) => check.example.expected),
      dependsOn: [],
      unresolvedDependencies: false,
      writeScope: [...item.task.writeScope],
      lines: [],
      raw: "",
    };
  });
  return { tasks, featureOf: (task) => featureByNumber.get(task.number) };
}

function humanize(subject: string): string {
  return subject.replace(/^(contract|capability|cap):/, "").replace(/[-_]+/g, " ").trim();
}

/** One gap in plain words. No ids: the owner reads this. Shared with the repair events. */
export function plainGapLabel(failure: CompletenessFailure): string {
  return plainItem(failure);
}

/** One blocking failure in plain words. No ids: the owner reads this. */
function plainItem(failure: CompletenessFailure): string {
  switch (failure.rule) {
    case "G1":
      return `the ${humanize(failure.subject)} contract`;
    case "G2": {
      const match = /(page_route|http_route) (.+?) (?:has|is) /.exec(failure.message);
      const kind = match?.[1];
      const value = match?.[2] ?? failure.subject;
      return kind === "http_route" ? `${value} endpoint` : `the ${value} page`;
    }
    case "G6":
      return `the ${humanize(failure.subject)} capability`;
    case "G3":
      return "a task that still needs splitting into leaf tasks";
    case "G7":
      return "a risk or quality target that no task or test covers";
    case "G8": {
      const missing = /missing (.+?)\.?$/.exec(failure.message)?.[1];
      return missing !== undefined ? `operations details (${missing})` : "operations details";
    }
    default:
      return "";
  }
}

/** "the onboarding profile contract, the /onboarding page and POST /api/waitlist endpoint" */
export function plainMissingList(blocking: readonly CompletenessFailure[]): string {
  const items = [...new Set(blocking.map(plainItem).filter((item) => item.length > 0))];
  if (items.length === 0) return "";
  if (items.length === 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1] ?? ""}`;
}

/** The stop message after the repair attempts are used up. Ends with the Retry instruction. */
export function incompleteMessage(missing: string): string {
  return `Missing: ${missing}. Press Retry to plan those features again.`;
}

/** Builds the outcome a failed run returns: blocking failures grouped by the feature that owns them, with a repair note each. */
/** A repair the normal rounds can make: the feature to re-plan, the message, and the hint the re-plan gets. */
export interface SoftRepair {
  readonly featureId: string;
  readonly message: string;
  readonly hint: string;
}

export function softRepairsOf(failures: readonly CompletenessFailure[]): SoftRepair[] {
  return failures.map((failure) => ({ featureId: failure.featureId, message: failure.message, hint: G5_UNKNOWN_ENTRY_HINT }));
}

export function completenessOutcomeOf(
  blocking: readonly CompletenessFailure[],
  soft: readonly SoftRepair[] = [],
  softFailures: readonly CompletenessFailure[] = [],
): PlanCompletenessOutcome {
  const notes: Record<string, string[]> = {};
  for (const failure of blocking) {
    // A failure with no feature to re-plan stays in the plain list; it is not a repair target and is not sent as a hint.
    if (failure.featureId.length === 0 || PHASE0_OWNERS.has(failure.featureId)) continue;
    (notes[failure.featureId] ??= []).push(failure.message);
  }
  for (const failure of soft) {
    if (failure.featureId.length === 0 || PHASE0_OWNERS.has(failure.featureId)) continue;
    (notes[failure.featureId] ??= []).push(`${failure.hint} ${failure.message}`);
  }
  return {
    blocking,
    featureIds: Object.keys(notes),
    notesByFeature: notes,
    missing: plainMissingList(blocking),
    ...(softFailures.length > 0 ? { softFailures } : {}),
  };
}

/** One owner-facing line per warning rule, counted. Never names an id. */
export function completenessWarningText(rule: CompletenessFailure["rule"], count: number): string {
  const plural = count === 1 ? "" : "s";
  if (rule === "G4") {
    return `${String(count)} task${plural} ${count === 1 ? "uses" : "use"} work another task has not been ordered after yet`;
  }
  if (rule === "G5") {
    return `${String(count)} check${plural} ${count === 1 ? "needs" : "need"} a closer look at the entry point or expected result`;
  }
  if (rule === "G6") {
    return `${String(count)} project-wide capability note${plural} to review`;
  }
  if (rule === "G7") {
    return `${String(count)} risk or quality target note${plural} to review`;
  }
  if (rule === "G8") {
    return `${String(count)} operations note${plural} to review`;
  }
  return `${String(count)} plan note${plural} to review`;
}

export interface RealDependencyResult {
  readonly plans: FeaturePlanDocument[];
  /** Edges added: `taskId` now depends on `dependsOn`, because it consumes an export `dependsOn` owns. */
  readonly added: readonly { readonly taskId: string; readonly dependsOn: string; readonly exportName: string }[];
  /** Edges skipped because adding them would make a cycle. Both tasks are reported. */
  readonly cycles: readonly { readonly taskId: string; readonly dependsOn: string; readonly exportName: string }[];
  /** A consumed export that no task owns: a warning (G4), not a failure. */
  readonly unowned: readonly { readonly taskId: string; readonly featureId: string; readonly exportName: string }[];
}

/**
 * WP9: every `consumes` entry becomes a dependency on the task that exports it. An edge that would close a cycle is skipped
 * and reported. The whole run's plans compile together, so cross-feature edges are kept.
 * Contract and entity producers are not mapped here: a planned task lists only contract and entity ids, not which side it is on.
 */
export function addRealDependencies(plans: readonly FeaturePlanDocument[]): RealDependencyResult {
  const owners = new Map<string, string>();
  for (const plan of plans) {
    for (const task of [...plan.tasks, plan.integration]) {
      for (const name of task.exports ?? []) {
        const key = `${plan.featureId}\u0000${name}`;
        if (!owners.has(key)) owners.set(key, task.id);
      }
    }
  }
  const deps = new Map<string, Set<string>>();
  for (const plan of plans) {
    for (const task of [...plan.tasks, plan.integration]) deps.set(task.id, new Set(task.dependsOn));
  }
  // True when `target` is reachable from `from` by following dependsOn edges.
  const reaches = (from: string, target: string): boolean => {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length > 0) {
      const current = stack.pop() as string;
      if (current === target) return true;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const next of deps.get(current) ?? []) stack.push(next);
    }
    return false;
  };

  const added: { taskId: string; dependsOn: string; exportName: string }[] = [];
  const cycles: { taskId: string; dependsOn: string; exportName: string }[] = [];
  const unowned: { taskId: string; featureId: string; exportName: string }[] = [];
  for (const plan of plans) {
    for (const task of [...plan.tasks, plan.integration]) {
      for (const consume of task.consumes ?? []) {
        const owner = owners.get(`${consume.feature}\u0000${consume.export}`);
        if (owner === undefined) {
          unowned.push({ taskId: task.id, featureId: plan.featureId, exportName: consume.export });
          continue;
        }
        if (owner === task.id || deps.get(task.id)?.has(owner)) continue;
        // Adding task -> owner closes a cycle exactly when the owner already reaches the task.
        if (reaches(owner, task.id)) {
          cycles.push({ taskId: task.id, dependsOn: owner, exportName: consume.export });
          continue;
        }
        deps.get(task.id)?.add(owner);
        added.push({ taskId: task.id, dependsOn: owner, exportName: consume.export });
      }
    }
  }

  const withDeps = <T extends { readonly id: string }>(task: T): T & { dependsOn: string[] } => ({
    ...task,
    dependsOn: [...(deps.get(task.id) ?? new Set<string>())].sort(),
  });
  const next = plans.map((plan) => ({
    ...plan,
    tasks: plan.tasks.map(withDeps),
    integration: withDeps(plan.integration),
  })) as FeaturePlanDocument[];
  return { plans: next, added, cycles, unowned };
}

/**
 * Reserved Phase-0 / FI-APP root paths that parallel leaf tasks must never claim in their writeScope.
 * Claiming them in sibling leaf tasks causes `scopesOverlap` to serialize the entire build wave.
 */
export const RESERVED_PHASE0_OR_FIAPP_PATHS: ReadonlySet<string> = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "package-lock.json",
  "tsconfig.json",
  "next.config.mjs",
  "next.config.ts",
  "next.config.js",
  "vite.config.ts",
  "db/schema.sql",
  "src/app/layout.tsx",
  "src/app/globals.css",
  "app/layout.tsx",
  "app/globals.css",
  "src/features/registry.ts",
  "src/server.ts",
  "src/App.tsx",
  "src/main.tsx",
  "index.html",
]);

/** Of these, the files the last task of the app writes: it lists every feature's pages and handlers in them. */
const WRITTEN_BY_LAST_TASK: ReadonlySet<string> = new Set(["src/server.ts", "src/App.tsx", "src/main.tsx", "src/features/registry.ts", "src/app/layout.tsx", "app/layout.tsx"]);

const OVERBROAD_LEAF_SCOPES: ReadonlySet<string> = new Set([
  "*",
  "**",
  "**/*",
  "src/**",
  "src/*",
  "src/app/**",
  "src/app/*",
  "app/**",
  "app/*",
]);

function normalizeScopePath(raw: string): string {
  return raw.replaceAll("\\", "/").replace(/^\.\//, "").trim();
}

export interface SharedLeafIsolationResult {
  readonly plans: FeaturePlanDocument[];
  readonly stripped: readonly { readonly taskId: string; readonly featureId: string; readonly removed: readonly string[] }[];
  /** Tasks that only wrote such files: the last task of the app does that work, so they are gone. */
  readonly dropped: readonly { readonly taskId: string; readonly featureId: string }[];
}

/**
 * W1.2 Shared-File Isolation: strips reserved Phase-0 / FI-APP root files and overly broad root globs
 * from parallel leaf tasks whenever the task still retains at least one feature-specific writeScope entry.
 * Integration tasks keep their scopes untouched so they can wire root entry points safely.
 * A task left with nothing but its test would be asked for an edit it may not make: it is dropped, its requirements and
 * checks go to the feature's integration task, and who waited for it waits for what it waited for.
 */
export function isolateSharedLeafScopes(plans: readonly FeaturePlanDocument[]): SharedLeafIsolationResult {
  const stripped: { taskId: string; featureId: string; removed: string[] }[] = [];
  const gone = new Map<string, { featureId: string; dependsOn: readonly string[] }>();
  const isolated = plans.map((plan) => ({
    ...plan,
    tasks: plan.tasks.map((task) => {
      if (task.id === "FI-APP" || task.id === plan.integration.id || String(task.taskType ?? "") === "integration") {
        return task;
      }
      const kept: string[] = [];
      const removed: string[] = [];
      for (const scope of task.writeScope) {
        const norm = normalizeScopePath(scope);
        if (RESERVED_PHASE0_OR_FIAPP_PATHS.has(norm) || OVERBROAD_LEAF_SCOPES.has(norm)) {
          removed.push(scope);
        } else {
          kept.push(scope);
        }
      }
      // Never strip a task down to an empty writeScope.
      if (kept.length === 0) return task;
      // A plan taken up again has the file out of its scope already; what the task says it edits still names it.
      const edits = [...removed, ...task.files].map(normalizeScopePath).filter((file) => !TASK_TEST_FILE.test(file));
      if (onlyTests(kept) && edits.length > 0 && edits.every((file) => WRITTEN_BY_LAST_TASK.has(file))) gone.set(task.id, { featureId: plan.featureId, dependsOn: task.dependsOn });
      if (removed.length === 0) return task;
      stripped.push({ taskId: task.id, featureId: plan.featureId, removed });
      const files = task.files.filter((file) => !removed.some((scope) => normalizeScopePath(scope) === normalizeScopePath(file)));
      return { ...task, writeScope: kept, files };
    }),
  })) as FeaturePlanDocument[];
  const waitsFor = (id: string, seen: ReadonlySet<string> = new Set()): string[] => {
    const task = gone.get(id);
    if (task === undefined) return [id];
    return seen.has(id) ? [] : task.dependsOn.flatMap((next) => waitsFor(next, new Set([...seen, id])));
  };
  const rewired = <T extends { readonly id: string; readonly dependsOn: readonly string[] }>(task: T): T =>
    task.dependsOn.some((id) => gone.has(id)) ? { ...task, dependsOn: [...new Set(task.dependsOn.flatMap((id) => waitsFor(id)))].filter((id) => id !== task.id) } : task;
  const next = isolated.map((plan) => {
    const left = plan.tasks.filter((task) => gone.has(task.id));
    const integration = rewired(plan.integration);
    return {
      ...plan,
      tasks: plan.tasks.filter((task) => !gone.has(task.id)).map(rewired),
      integration:
        left.length === 0
          ? integration
          : {
              ...integration,
              requirementIds: [...new Set([...integration.requirementIds, ...left.flatMap((task) => task.requirementIds)])],
              ...(left.some((task) => task.delivers !== undefined) ? { delivers: [...new Set([...(integration.delivers ?? []), ...left.flatMap((task) => task.delivers ?? [])])] } : {}),
              checks: [...integration.checks, ...left.flatMap((task) => task.checks)],
            },
    };
  }) as FeaturePlanDocument[];
  return { plans: next, stripped, dropped: [...gone].map(([taskId, { featureId }]) => ({ taskId, featureId })) };
}

/** The ten plan checks the second-model review reads the plan against (the scorecard's checks 1 to 10). */
export const REVIEW_CHECKS: readonly string[] = [
  "Clear idea",
  "Complete",
  "Consistent",
  "Buildable",
  "Safe data",
  "Full API",
  "Quality targets",
  "Risks and operations",
  "Real tests",
  "Readable",
];

export interface ReviewBlocker {
  readonly check: string;
  readonly file: string;
  readonly line: number;
  readonly problem: string;
  readonly fix: string;
}

/** The review's answer: `{blockers:[{check,file,line,problem,fix}]}`. Anything that does not fit is dropped, never guessed. */
export function parseReviewBlockers(raw: unknown): ReviewBlocker[] {
  const list = raw !== null && typeof raw === "object" && Array.isArray((raw as { blockers?: unknown }).blockers) ? (raw as { blockers: unknown[] }).blockers : [];
  const out: ReviewBlocker[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    if (typeof record.check !== "string" || typeof record.problem !== "string") continue;
    const line = typeof record.line === "number" ? record.line : Number(record.line);
    out.push({
      check: record.check,
      file: typeof record.file === "string" ? record.file.replace(/\\/g, "/") : "",
      line: Number.isFinite(line) ? line : 0,
      problem: record.problem,
      fix: typeof record.fix === "string" ? record.fix : "",
    });
  }
  return out;
}

/** The feature whose task writes this file, by exact path or a glob prefix; undefined when no task writes it. */
function featureWritingFile(file: string, plans: readonly FeaturePlanDocument[]): string | undefined {
  if (file.length === 0) return undefined;
  for (const plan of plans) {
    for (const task of [...plan.tasks, plan.integration]) {
      for (const scope of task.writeScope) {
        const normal = scope.replace(/\\/g, "/");
        const prefix = normal.replace(/\/?\*+.*$/, "");
        if (file === normal || (prefix.length > 0 && (file === prefix || file.startsWith(`${prefix}/`)))) return plan.featureId;
      }
    }
  }
  return undefined;
}

/** Blockers the plan can repair (their file belongs to a feature) and the ones it cannot (shown to the owner as notes). */
export function reviewRepairsOf(
  blockers: readonly ReviewBlocker[],
  plans: readonly FeaturePlanDocument[],
): { readonly repairs: SoftRepair[]; readonly leftovers: ReviewBlocker[] } {
  const repairs: SoftRepair[] = [];
  const leftovers: ReviewBlocker[] = [];
  for (const blocker of blockers) {
    const featureId = featureWritingFile(blocker.file, plans);
    if (featureId === undefined) {
      leftovers.push(blocker);
      continue;
    }
    repairs.push({
      featureId,
      message: `${blocker.check} (${blocker.file}:${String(blocker.line)}): ${blocker.problem}`,
      hint: `The plan review found this in your feature. Fix it: ${blocker.fix || blocker.problem}`,
    });
  }
  return { repairs, leftovers };
}

/** The review prompt: the brief, the requirements, the tasks with what they write, and the ten checks. */
export function reviewPromptFor(args: {
  readonly plans: readonly FeaturePlanDocument[];
  readonly brief: string;
  readonly requirementTitles: readonly string[];
}): { readonly system: string; readonly user: string } {
  const system =
    'You review a software implementation plan against ten checks. Name only real blockers, each with the check, the file, the line, the problem and the fix. Return only JSON: {"blockers":[{"check":"...","file":"...","line":1,"problem":"...","fix":"..."}]}. Return {"blockers":[]} when the plan is sound.';
  const tasks = args.plans.flatMap((plan) =>
    [...plan.tasks, plan.integration].map(
      (task) =>
        `- Task ${task.id} (feature ${plan.featureId}): ${task.goal}. Writes: ${task.writeScope.join(", ") || "nothing"}. Checks: ${task.checks.map((check) => check.entryPoint).join(", ") || "none"}`,
    ),
  );
  const user = [
    `Brief:\n${args.brief}`,
    `Requirements:\n${args.requirementTitles.slice(0, 40).map((title) => `- ${title}`).join("\n")}`,
    `Tasks:\n${tasks.join("\n")}`,
    `The ten checks:\n${REVIEW_CHECKS.map((name, index) => `${String(index + 1)}. ${name}`).join("\n")}`,
  ].join("\n\n");
  return { system, user };
}
