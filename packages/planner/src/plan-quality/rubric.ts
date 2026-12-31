import { TASK_TEST_FILE } from "../feature-plan/task-tests.js";
import { fieldOf, globToPrefix, parseTaskMarkdown, scopesOverlap, type ParsedTask } from "./parse.js";
import type { ContradictionIssue } from "./contradictions.js";

export { parseTaskMarkdown };
export type { ParsedTask };

export const RUBRIC_CRITERIA = [
  "scope",
  "edge_cases",
  "invariants",
  "dependencies",
  "interfaces",
  "paths",
  "verification",
  "consistency",
  "specificity",
  "handoff",
] as const;
export type RubricCriterion = (typeof RUBRIC_CRITERIA)[number];

/** Generic phrases that mark boilerplate, not a task-specific requirement. */
export const GENERIC_PHRASE_BLOCKLIST: readonly string[] = [
  "Reject invalid input before any write",
  "Keep write scope disjoint",
  "apply the settled rule",
  "confirmation status",
  "the target app foundation",
];

/**
 * What the plan knows about itself. Every field is optional: with none of them the rubric still
 * scores the task, using only the text, and checks that need plan knowledge pass loosely.
 */
export interface RubricContext {
  readonly contracts?: readonly { readonly id: string; readonly producerTask?: number }[];
  readonly entities?: readonly string[];
  /** Rule, ADR and contract IDs an invariant may cite. When given, citations must be in it. */
  readonly ruleIds?: readonly string[];
  /** Feature root a task's write scope must sit under. */
  readonly featureRootOf?: (task: ParsedTask) => string | undefined;
  readonly waveOf?: (task: ParsedTask) => number | undefined;
  readonly contradictions?: readonly ContradictionIssue[];
  /** Filled by {@link scorePlan}. */
  readonly lineShare?: ReadonlyMap<string, number>;
  readonly dependenciesOf?: ReadonlyMap<number, readonly number[]>;
  readonly overlapsOf?: ReadonlyMap<number, readonly number[]>;
  readonly consumersOf?: ReadonlyMap<number, readonly number[]>;
}

export interface TaskScore {
  readonly number: number;
  readonly title: string;
  readonly score: number;
  readonly failures: string[];
  readonly passed: Readonly<Record<RubricCriterion, boolean>>;
}

export interface PlanScore {
  readonly mean: number;
  readonly min: number;
  readonly tasks: TaskScore[];
}

const FILE_TOKEN =
  /(?:[\w@.~-]+\/)+[\w@.*~-]+|[\w-]+\.(?:ts|tsx|js|mjs|cjs|json|md|sql|css|html|ya?ml|sh|ps1|rs|toml)\b/g;
const COMMAND = /`[^`]*\b(?:pnpm|npm|npx|node|vitest|tsc|bash|python3?|cargo|go test|make|sqlite3)\b[^`]*`/;
const STATUS_CODE = /\b[1-5]\d\d\b/;
const CONSTRAINT = /\b(?:UNIQUE|NOT NULL|CHECK|FOREIGN KEY|REFERENCES|PRIMARY KEY|constraint|append-only|idempotent|unique)\b/;
const BACKTICKED = /`[^`\n]{2,}`/;
const ID_TOKEN = /\b(?:ADR-\d+|R\d{1,3}|SI-\d+|INV-[\w-]+|C-[\w-]+|F-[A-Za-z0-9]+|[A-Z]{2,}-\d+)\b/g;
const TASK_REF = /\bTasks?\s+\d{2,}/;

function mentions(text: string, name: string): boolean {
  if (name.trim() === "") return false;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^A-Za-z0-9_])${escaped}(?:$|[^A-Za-z0-9_])`, "i").test(text);
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

function inScope(token: string, scope: readonly string[]): boolean {
  if (!token.includes("/")) return true;
  if (scope.length === 0) return true;
  const path = token.replace(/^\.\//, "");
  return scope.some((entry) => {
    const prefix = globToPrefix(entry);
    return prefix === "" ? false : path === prefix || path.startsWith(`${prefix}/`) || prefix.startsWith(path.replace(/\/?\*.*$/, ""));
  });
}

function checkScope(task: ParsedTask): string | null {
  const floor = task.writeScope.filter((file) => !file.startsWith("tests/") && !TASK_TEST_FILE.test(file)).length <= 1 ? 3 : 5;
  if (task.steps.length < floor) return `scope: ${String(task.steps.length)} steps, need at least ${String(floor)}`;
  const named = task.steps.filter((step) => (step.match(FILE_TOKEN) ?? []).some((token) => inScope(token, task.writeScope)));
  const needed = Math.ceil(task.steps.length / 4);
  return named.length >= needed ? null : `scope: ${String(named.length)} of ${String(task.steps.length)} steps name a file in the write scope, need ${String(needed)}`;
}

function checkEdgeCases(task: ParsedTask, context: RubricContext): string | null {
  const handled = task.edgeCases.filter((item) => wordCount(item) >= 12 && /:\s*\S/.test(item.replace(/\*\*/g, "")) || wordCount(item) >= 18);
  if (handled.length < 4) return `edge_cases: ${String(handled.length)} edge cases with handling, need at least 4`;
  const entities = context.entities ?? [];
  const anchored = handled.filter(
    (item) =>
      STATUS_CODE.test(item) ||
      CONSTRAINT.test(item) ||
      BACKTICKED.test(item) ||
      entities.some((entity) => mentions(item, entity)),
  );
  return anchored.length >= 2 ? null : "edge_cases: fewer than 2 edge cases tied to a status code, constraint or named entity";
}

function checkInvariants(task: ParsedTask, context: RubricContext): string | null {
  const known = context.ruleIds === undefined ? undefined : new Set(context.ruleIds.map((id) => id.toLowerCase()));
  const cited = task.invariants.filter((item) => {
    if (known !== undefined) {
      return (item.match(ID_TOKEN) ?? []).some((id) => known.has(id.toLowerCase())) || [...known].some((id) => mentions(item, id));
    }
    return (item.match(ID_TOKEN) ?? []).length > 0 || /\]\([^)]+\.md\)/.test(item) || BACKTICKED.test(item);
  });
  if (task.invariants.length < 3) return `invariants: ${String(task.invariants.length)} invariants, need at least 3`;
  const needed = Math.max(2, Math.ceil(task.invariants.length / 3));
  return cited.length >= needed ? null : `invariants: ${String(cited.length)} of ${String(task.invariants.length)} cite an existing rule, ADR or contract ID, need ${String(needed)}`;
}

function transitiveDependencies(number: number, direct: ReadonlyMap<number, readonly number[]> | undefined, seed: readonly number[]): Set<number> {
  const seen = new Set<number>();
  const queue = [...seed];
  while (queue.length > 0) {
    const next = queue.pop() as number;
    if (seen.has(next)) continue;
    seen.add(next);
    for (const dep of direct?.get(next) ?? []) queue.push(dep);
  }
  seen.delete(number);
  return seen;
}

function checkDependencies(task: ParsedTask, context: RubricContext): string | null {
  if (task.unresolvedDependencies) return "dependencies: an unresolved dependency";
  const higher = task.dependsOn.filter((dep) => dep >= task.number);
  if (higher.length > 0) return `dependencies: depends on non-lower Task ${higher.map((n) => String(n).padStart(3, "0")).join(", ")}`;
  const consumed = fieldOf(task, "contracts consumed", "shared contracts");
  const closure = transitiveDependencies(task.number, context.dependenciesOf, task.dependsOn);
  for (const contract of context.contracts ?? []) {
    if (contract.producerTask === undefined || contract.producerTask === task.number) continue;
    const consumes = new RegExp(`consum\\w*[^.;]*${contract.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(consumed);
    if (consumes && !closure.has(contract.producerTask)) {
      return `dependencies: consumes ${contract.id} but does not depend on its producer Task ${String(contract.producerTask).padStart(3, "0")}`;
    }
  }
  return null;
}

function checkInterfaces(task: ParsedTask, context: RubricContext): string | null {
  const header = fieldOf(task, "contracts consumed", "shared contracts");
  if (header.trim() === "") return "interfaces: no `Shared Contracts Consumed / Produced` header";
  const known = new Set([...(context.contracts ?? []).map((c) => c.id), ...(context.entities ?? [])].map((name) => name.toLowerCase()));
  if (known.size > 0) {
    const ticked = [...header.matchAll(/`([^`]+)`/g)].map((match) => (match[1] ?? "").trim());
    const unknown = ticked.filter((name) => /^[A-Z][\w-]*$/.test(name) && /(?:Dto|Request|Response|Contract|Envelope|-)/.test(name) && !known.has(name.toLowerCase()));
    if (unknown.length > 0) return `interfaces: header names ${unknown.join(", ")} which are not in the architecture`;
  }
  if (/produc/i.test(header)) {
    const consumers = context.consumersOf?.get(task.number) ?? [];
    if (consumers.length === 0 && !TASK_REF.test(header) && !/\b(?:final|terminal|no downstream|no consumers?)\b/i.test(header)) {
      return "interfaces: produced exports have no named consumer and are not marked final";
    }
  }
  return null;
}

function checkPaths(task: ParsedTask, context: RubricContext): string | null {
  if (task.writeScope.length === 0) return "paths: no owned write scope";
  const broad = task.writeScope.filter((entry) => globToPrefix(entry) === "" || /^(?:src|\*\*|\*)\/?\**$/.test(entry));
  if (broad.length > 0) return `paths: scope ${broad.join(", ")} is too broad`;
  const root = context.featureRootOf?.(task);
  if (root !== undefined) {
    const prefix = globToPrefix(root);
    const outside = task.writeScope.filter(
      (entry) => !(entry.startsWith(".agent-handoffs/") || TASK_TEST_FILE.test(entry) || globToPrefix(entry) === prefix || globToPrefix(entry).startsWith(`${prefix}/`)),
    );
    if (outside.length > 0) return `paths: ${outside.join(", ")} is outside the feature root ${root}`;
  }
  const overlaps = context.overlapsOf?.get(task.number) ?? [];
  return overlaps.length === 0 ? null : `paths: write scope overlaps Task ${overlaps.map((n) => String(n).padStart(3, "0")).join(", ")} in the same wave`;
}

function checkVerification(task: ParsedTask): string | null {
  const text = task.verification.join("\n");
  const visible =
    /expect\(/.test(text) ||
    task.verification.some((item) => /^(?:confirm|assert|verify|check|prove)\b/i.test(item) && (BACKTICKED.test(item) || /\d/.test(item)));
  if (!visible) return "verification: no visible check (`expect(...)` or a concrete confirm/assert line)";
  if (!COMMAND.test(text)) return "verification: no runnable command";
  return /acceptance/i.test(text) ? null : "verification: no acceptance sentence";
}

function checkConsistency(task: ParsedTask, context: RubricContext): string | null {
  const own = (context.contradictions ?? []).filter((issue) => issue.taskNumber === task.number);
  return own.length === 0 ? null : `consistency: ${own.map((issue) => issue.type).join(", ")}`;
}

function normalizeLine(line: string): string {
  return line.toLowerCase().replace(/\s+/g, " ").trim();
}

/** The link back to the task list. EF writes the same one into every task file; it says nothing about the task. */
const INDEX_LINK = /^Index: \[IMPLEMENTATION_TASKS\.md\]\([^)]*\)\.?$/;

/** Lines worth comparing across tasks: bullets and prose, not headings, short fragments or the link to the index. */
export function comparableLines(task: ParsedTask): string[] {
  return task.lines
    .filter((line) => !line.startsWith("#") && line.length >= 24 && !INDEX_LINK.test(line))
    .map(normalizeLine);
}

function checkSpecificity(task: ParsedTask, context: RubricContext): string | null {
  for (const phrase of GENERIC_PHRASE_BLOCKLIST) {
    if (task.raw.toLowerCase().includes(phrase.toLowerCase())) return `specificity: generic phrase "${phrase}"`;
  }
  const names = [...(context.entities ?? []), ...(context.contracts ?? []).map((c) => c.id)];
  const body = task.raw;
  let named = names.filter((name) => mentions(body, name)).length;
  if (names.length === 0) {
    named = new Set([...body.matchAll(/`([A-Za-z_][\w.:-]{3,})`|\b([A-Z][a-z]+(?:[A-Z][a-z0-9]+)+)\b/g)].map((m) => m[1] ?? m[2])).size;
  }
  if (named < 2) return "specificity: names fewer than 2 domain entities or contracts";
  if (context.lineShare !== undefined) {
    const shared = comparableLines(task).filter((line) => (context.lineShare?.get(line) ?? 0) > 4);
    if (shared.length > 0) return `specificity: ${String(shared.length)} line(s) shared with more than 3 other tasks, for example "${(shared[0] ?? "").slice(0, 60)}"`;
  }
  return null;
}

function checkHandoff(task: ParsedTask): string | null {
  const item =
    task.harmony.find((entry) => /^\W*hand-?\s?off/i.test(entry)) ??
    task.harmony.find((entry) => /downstream|consumers?|unblock/i.test(entry));
  if (item === undefined) return "handoff: no handoff item naming downstream consumers";
  const tail = item.replace(/^\*\*[^*]*\*\*:?\s*/, "").replace(/^[^:]*:\s*/, "");
  const names = TASK_REF.test(item) || /\b(?:no downstream|no consumers?|none|nothing depends|terminal|final)\b/i.test(item);
  return names && wordCount(tail) >= 6 ? null : "handoff: does not say who consumes this task or what they get";
}

const CHECKS: Record<RubricCriterion, (task: ParsedTask, context: RubricContext) => string | null> = {
  scope: (task) => checkScope(task),
  edge_cases: checkEdgeCases,
  invariants: checkInvariants,
  dependencies: checkDependencies,
  interfaces: checkInterfaces,
  paths: checkPaths,
  verification: (task) => checkVerification(task),
  consistency: checkConsistency,
  specificity: checkSpecificity,
  handoff: (task) => checkHandoff(task),
};

export function scoreTask(task: ParsedTask, context: RubricContext = {}): TaskScore {
  const failures: string[] = [];
  const passed = {} as Record<RubricCriterion, boolean>;
  for (const criterion of RUBRIC_CRITERIA) {
    const failure = CHECKS[criterion](task, context);
    passed[criterion] = failure === null;
    if (failure !== null) failures.push(failure);
  }
  return { number: task.number, title: task.title, score: RUBRIC_CRITERIA.length - failures.length, failures, passed };
}

/** Builds the cross-task context (line sharing, overlaps, consumers) and scores every task. */
export function scorePlan(markdown: string, context: RubricContext = {}): PlanScore {
  const tasks = parseTaskMarkdown(markdown);
  const lineShare = new Map<string, number>();
  for (const task of tasks) for (const line of new Set(comparableLines(task))) lineShare.set(line, (lineShare.get(line) ?? 0) + 1);
  const dependenciesOf = new Map(tasks.map((task) => [task.number, task.dependsOn] as const));
  const consumers = new Map<number, number[]>();
  for (const task of tasks) for (const dep of task.dependsOn) consumers.set(dep, [...(consumers.get(dep) ?? []), task.number]);
  const waveOf =
    context.waveOf ??
    ((task: ParsedTask): number | undefined => {
      const match = /wave\s+(\d+)/i.exec(fieldOf(task, "task id"));
      return match === null ? undefined : Number(match[1]);
    });
  const overlaps = new Map<number, number[]>();
  for (const task of tasks) {
    const wave = waveOf(task);
    overlaps.set(
      task.number,
      tasks
        .filter((other) => other.number !== task.number && waveOf(other) === wave)
        .filter((other) => task.writeScope.some((a) => other.writeScope.some((b) => scopesOverlap(a, b))))
        .map((other) => other.number),
    );
  }
  const full: RubricContext = {
    ...context,
    lineShare,
    dependenciesOf,
    overlapsOf: context.overlapsOf ?? overlaps,
    consumersOf: context.consumersOf ?? consumers,
  };
  const scored = tasks.map((task) => scoreTask(task, full));
  const scores = scored.map((entry) => entry.score);
  return {
    mean: scores.length === 0 ? 0 : scores.reduce((sum, value) => sum + value, 0) / scores.length,
    min: scores.length === 0 ? 0 : Math.min(...scores),
    tasks: scored,
  };
}
