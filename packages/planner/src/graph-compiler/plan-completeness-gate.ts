/**
 * WP8: the completeness gate. A pure check over the compiled plan. It finds the parts of a plan that
 * cannot be built as written: a contract nobody produces, a route with no file, a task still marked
 * LEAFGROUP, an export consumed without a dependency, a check that cannot run, a chosen capability with
 * no task. Every failure names the feature that owns the gap, so the repair loop can re-plan that feature.
 *
 * The gate runs only on what it is given. It does not read the database and makes no model call.
 */

export type RouteKind = "page_route" | "http_route";

/** A route a feature declares (from its `names` entries). */
export interface GateRoute {
  readonly featureId: string;
  readonly kind: RouteKind;
  readonly value: string;
}

/** A contract. `producer` is the feature that owns it; "" when no feature owns it (then G1 does not apply). */
export interface GateContract {
  readonly id: string;
  readonly producer: string;
}

/** One check of a task: where it runs (`entryPoint`) and what it expects (`expected`, as written). */
export interface GateCheck {
  readonly id: string;
  readonly entryPoint: string;
  readonly expected: string;
}

/** One task. `exports` are the names it provides; `consumedExports` the names it imports from upstream tasks. */
export interface GateTask {
  readonly id: string;
  /** The task number a "Task NNN" mention names (G7). Optional. */
  readonly number?: number;
  readonly title: string;
  readonly featureId: string;
  readonly writeScope: readonly string[];
  readonly contractIds: readonly string[];
  readonly dependsOn: readonly string[];
  readonly exports: readonly string[];
  readonly consumedExports: readonly string[];
  readonly behaviors?: readonly string[];
  readonly checks: readonly GateCheck[];
}

/** A capability the plan must cover (G6). `keywords` are matched case-insensitively against task id, title and write scope. */
export interface GateCapability {
  readonly id: string;
  readonly featureId: string;
  readonly keywords: readonly string[];
}

/**
 * A risk the plan records (G7): a tested task builds something it `covers`, or its `mitigation` names a task or test
 * that exists, or says that the risk is accepted. `ownerFeature` is the feature it cites.
 */
export interface GateRisk {
  readonly id: string;
  readonly mitigation?: string;
  /** The contracts it is about. The architect writes risks before there are tasks, so only these lead to one. */
  readonly covers?: readonly string[];
  readonly ownerFeature?: string;
}

/** A quality target (G7). `provedBy` must name a task or test that exists. */
export interface GateQualityTarget {
  readonly name: string;
  readonly provedBy: string;
}

/** The operations plan (G8). Every field must be filled in when the operations data exists. */
export interface GateOperations {
  readonly environments: readonly string[];
  readonly deploy: string;
  readonly logging: string;
  readonly backup: string;
  readonly rollback: string;
}

export interface PlanCompletenessInput {
  /** The stack's framework name, e.g. "Next.js". G2 maps routes to files only for Next.js. */
  readonly framework?: string;
  readonly contracts: readonly GateContract[];
  readonly tasks: readonly GateTask[];
  readonly routes: readonly GateRoute[];
  /** G6 runs only when this is passed. */
  readonly capabilities?: readonly GateCapability[];
  /** G7 runs only when these are passed: each risk mitigation and quality target names a task or test that exists. */
  readonly risks?: readonly GateRisk[];
  readonly qualityTargets?: readonly GateQualityTarget[];
  /** G8 runs only when this is passed: every operations field is filled in. */
  readonly operations?: GateOperations;
}

export interface CompletenessFailure {
  readonly rule: "G1" | "G2" | "G3" | "G4" | "G5" | "G6" | "G7" | "G8";
  /** The feature to re-plan. Never empty for a route, capability or task failure. */
  readonly featureId: string;
  /** The contract, route, task, check or capability that failed. */
  readonly subject: string;
  /** One sentence, starting with the feature id, for errorMessages. */
  readonly message: string;
}

const PROSE_MIN_WORDS = 5;
/** Characters that make an expected value code rather than prose. */
const CODE_LIKE = /[{}[\]()<>;=:"'`\\/_$|]/;

/**
 * G5 heuristic. An expected value is prose when it is a string of at least five words with none of the
 * characters in CODE_LIKE (brackets, quotes, operators, path separators, underscores).
 */
export function expectsProse(expected: string): boolean {
  const words = expected.trim().split(/\s+/).filter((word) => word.length > 0);
  return words.length >= PROSE_MIN_WORDS && !CODE_LIKE.test(expected);
}

/** How a check's entry point is written: a module file, `METHOD /path`, `/path`, or none of those. */
export function entryPointKind(entryPoint: string): "module" | "route" | "page" | "other" {
  const value = entryPoint.trim();
  // A Playwright selector (`role=button[name=Buy]`), alone or after a page path (`/checkout role=...`), is a page check.
  if (/^(\/\S*\s+)?role=[a-z]+(\[name=[^\]]+\])?$/i.test(value)) return "page";
  if (/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.test(value)) return "route";
  if (/^\/\S*$/.test(value)) return "route";
  if (/^\S+\.[a-z0-9]+$/i.test(value) && !/^\/|\s/.test(value)) return "module";
  return "other";
}

/** Next.js App Router file for a route: `/reveal/:matchId` page, `/api/x/:id` route handler. */
export function nextRouteFile(route: GateRoute): string {
  const path = routePathOf(route.value).split(/[?#]/)[0] ?? "";
  const segments = path
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => (segment.startsWith(":") ? `[${segment.slice(1)}]` : segment));
  const dir = ["src", "app", ...segments].join("/");
  return route.kind === "page_route" ? `${dir}/page.tsx` : `${dir}/route.ts`;
}

export function isNextjs(framework: string | undefined): boolean {
  return framework !== undefined && framework.toLowerCase().replace(/[\s.]/g, "") === "nextjs";
}

/** The path part of a route value (`GET /api/x` becomes `/api/x`, `#/list` becomes `/list`). */
function routePathOf(value: string): string {
  const trimmed = value.trim().replace(/^#(?=\/)/, "");
  const embedded = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)$/i.exec(trimmed);
  return embedded?.[1] ?? trimmed;
}

/** The path a check calls, from `GET /api/x`, `/page role=button[name=Save]`, or `#/list role=main`. */
function entryPointRoutePath(entryPoint: string): string | null {
  const text = entryPoint.trim().replace(/^#(?=\/)/, "");
  const method = /^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+(\/\S*)/i.exec(text);
  if (method !== null) return method[1] ?? null;
  const page = /^(\/[^\s?#]*)/.exec(text);
  return page?.[1] ?? null;
}

function routeSegments(path: string): string[] {
  return (path.split(/[?#]/)[0] ?? "")
    .split("/")
    .filter((part) => part.length > 0)
    .map((part) => (part.startsWith(":") || (part.startsWith("{") && part.endsWith("}")) || (part.startsWith("[") && part.endsWith("]")) ? ":" : part.toLowerCase()));
}

/** True when two route paths address the same endpoint, treating `:id`, `{id}` and `[id]` alike. */
function routePathsMatch(pattern: string, actual: string): boolean {
  const left = routeSegments(routePathOf(pattern));
  const right = routeSegments(actual);
  return left.length === right.length && left.every((part, index) => part === ":" || right[index] === ":" || part === right[index]);
}

/**
 * G2 on stacks without a route file convention: a task names the route in a write scope, or has a check
 * that calls it. The gate and the daemon's $0 repair both use this, so they can never disagree.
 */
export function nonNextRouteCovered(
  tasks: readonly { readonly writeScope: readonly string[]; readonly checks: readonly { readonly entryPoint: string }[] }[],
  routeValue: string,
): boolean {
  const path = routePathOf(routeValue);
  return tasks.some(
    (task) =>
      task.writeScope.some((scope) => scope.includes(routeValue) || (path !== "/" && scope.includes(path))) ||
      task.checks.some((check) => {
        const called = entryPointRoutePath(check.entryPoint);
        return called !== null && routePathsMatch(routeValue, called);
      }),
  );
}

/** A write-scope entry covers a file when it names it, or is a `dir/**` glob over its folder. */
function scopeCovers(scope: string, file: string): boolean {
  if (scope === file) return true;
  if (scope.endsWith("/**")) return file.startsWith(scope.slice(0, -2));
  return false;
}

function escapeForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True when `id` appears in `lower` as a whole token (so `P0.1` does not match inside `P0.10`). */
function mentionsId(lower: string, id: string): boolean {
  if (id.length === 0) return false;
  return new RegExp(`(^|[^a-z0-9_.-])${escapeForRegExp(id.toLowerCase())}($|[^a-z0-9_.-])`).test(lower);
}

/** G7: a text names a task or test when it names a task id, a "Task NNN" number, or a check id of some task. */
function namesTaskOrTest(text: string, tasks: readonly GateTask[]): boolean {
  const lower = text.toLowerCase();
  const numbers = [...lower.matchAll(/\btask\s+0*(\d+)\b/g)].map((match) => Number(match[1]));
  return tasks.some(
    (task) =>
      mentionsId(lower, task.id) ||
      (task.number !== undefined && numbers.includes(task.number)) ||
      task.checks.some((check) => mentionsId(lower, check.id)),
  );
}

/** The words the architect is asked to open with when nothing is built against a risk. */
const ACCEPTED_RISK = /^\s*(?:accepted\b|the owner\b)/i;

function riskIsMet(risk: GateRisk, tasks: readonly GateTask[]): boolean {
  if (risk.mitigation === undefined) return false;
  if (ACCEPTED_RISK.test(risk.mitigation) || namesTaskOrTest(risk.mitigation, tasks)) return true;
  return tasks.some((task) => task.checks.length > 0 && task.contractIds.some((id) => risk.covers?.includes(id) === true));
}

/** Every task id reachable through `dependsOn` from `from`; a cycle does not loop forever. */
function dependencyClosure(tasks: ReadonlyMap<string, GateTask>, from: string): Set<string> {
  const seen = new Set<string>();
  const stack = [...(tasks.get(from)?.dependsOn ?? [])];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(tasks.get(id)?.dependsOn ?? []));
  }
  return seen;
}

export function checkPlanCompleteness(input: PlanCompletenessInput): CompletenessFailure[] {
  const failures: CompletenessFailure[] = [];
  const byId = new Map(input.tasks.map((task) => [task.id, task] as const));
  const add = (rule: CompletenessFailure["rule"], featureId: string, subject: string, detail: string): void => {
    failures.push({ rule, featureId, subject, message: `${featureId || "(no feature)"} ${rule}: ${detail}` });
  };

  // G1: a contract with a producer feature needs a task of that feature that lists it.
  for (const contract of input.contracts) {
    if (contract.producer.length === 0) continue;
    const produced = input.tasks.some((task) => task.featureId === contract.producer && task.contractIds.includes(contract.id));
    if (!produced) add("G1", contract.producer, contract.id, `contract ${contract.id} is produced by no task.`);
  }

  // G2: every route has a task that writes its file (Next.js) or names it in a write scope (other stacks).
  // A non-Next route is also covered when a task of the owning feature has a check that calls it: that is
  // how a screen route is exercised in a Vite/React plan, where there is no framework route file to write.
  const nextjs = isNextjs(input.framework);
  for (const route of input.routes) {
    if (nextjs) {
      const file = nextRouteFile(route);
      const written = input.tasks.some((task) => task.writeScope.some((scope) => scopeCovers(scope, file)));
      if (!written) add("G2", route.featureId, route.value, `${route.kind} ${route.value} has no task writing ${file}.`);
    } else {
      const owned = input.tasks.filter((task) => task.featureId === route.featureId);
      if (!nonNextRouteCovered(owned, route.value)) add("G2", route.featureId, route.value, `${route.kind} ${route.value} is named in no task's write scope.`);
    }
  }

  // G3: no task may still stand for a group of leaves.
  for (const task of input.tasks) {
    if (task.title.includes("LEAFGROUP") || task.writeScope.some((scope) => scope.includes("LEAFGROUP"))) {
      add("G3", task.featureId, task.id, `task ${task.id} is still a LEAFGROUP and must be split into leaf tasks.`);
    }
  }

  // G4: a task that consumes another task's export must depend on that task (directly or through others).
  for (const task of input.tasks) {
    if (task.consumedExports.length === 0) continue;
    const reachable = dependencyClosure(byId, task.id);
    for (const name of task.consumedExports) {
      for (const producer of input.tasks) {
        if (producer.id === task.id || !producer.exports.includes(name) || reachable.has(producer.id)) continue;
        add("G4", task.featureId, `${task.id} <- ${producer.id}`, `task ${task.id} consumes ${name} from ${producer.id} but does not depend on it.`);
      }
    }
  }

  // G5: an entry point is a module file, METHOD /path, /path, or a bare name that some task exports (a module
  // call). A bare name no task exports fails. A module check must not expect a prose sentence.
  const exported = new Set(input.tasks.flatMap((task) => task.exports));
  for (const task of input.tasks) {
    for (const check of task.checks) {
      const kind = entryPointKind(check.entryPoint);
      const moduleCall = kind === "other" && exported.has(check.entryPoint.trim());
      if (kind === "other" && !moduleCall) {
        add("G5", task.featureId, check.id, `check ${check.id} entry point "${check.entryPoint}" is not a module file, METHOD /path, /path, or an exported name.`);
      } else if ((kind === "module" || moduleCall) && expectsProse(check.expected)) {
        add("G5", task.featureId, check.id, `check ${check.id} is a module check but expects a prose sentence.`);
      }
    }
  }

  // G6: each chosen capability needs a task whose id, title, write scope, behaviors or checks name it.
  for (const capability of input.capabilities ?? []) {
    const words = capability.keywords.map((word) => word.toLowerCase());
    const covered = input.tasks.some((task) => {
      const checkText = task.checks.map((check) => `${check.id} ${check.entryPoint}`).join(" ");
      const behaviorText = (task.behaviors ?? []).join(" ");
      const text = `${task.id} ${task.title} ${task.writeScope.join(" ")} ${behaviorText} ${checkText}`.toLowerCase();
      return words.some((word) => text.includes(word));
    });
    if (!covered) add("G6", capability.featureId, capability.id, `capability ${capability.id} has no task (looked for ${capability.keywords.join(", ")}).`);
  }

  // G7: each risk mitigation and each quality target names a task or test that exists. A risk's owner is the
  // feature it cites; a gap that no feature owns goes to phase0.
  for (const risk of input.risks ?? []) {
    if (!riskIsMet(risk, input.tasks)) {
      const owner = risk.ownerFeature !== undefined && risk.ownerFeature.length > 0 ? risk.ownerFeature : "phase0";
      add("G7", owner, risk.id, `risk ${risk.id} has no mitigation that names a task or test that exists, and no tested task builds what it covers.`);
    }
  }
  for (const target of input.qualityTargets ?? []) {
    if (!namesTaskOrTest(target.provedBy, input.tasks)) {
      add("G7", "phase0", target.name, `quality target ${target.name} is proved by no task or test that exists.`);
    }
  }

  // G8: when the operations data exists, every field of it is filled in.
  if (input.operations !== undefined) {
    const ops = input.operations;
    const missing = [
      ...(ops.environments.some((item) => item.trim().length > 0) ? [] : ["environments"]),
      ...(["deploy", "logging", "backup", "rollback"] as const).filter((key) => ops[key].trim().length === 0),
    ];
    if (missing.length > 0) add("G8", "phase0", "operations", `operations is missing ${missing.join(", ")}.`);
  }

  return failures;
}
