/**
 * `task-detail@1`: the part of a task the author writes. Code adds the rest at render time
 * (reference sections, consumed exports with task numbers, verification commands, branch and harmony text).
 */
export const TASK_DETAIL_SCHEMA = "task-detail@1" as const;

/** Five steps is what the author aims for; a small task honestly has fewer (a sign-out route has four). */
export const SMALL_TASK_MIN_STEPS = 3;

export const TASK_DETAIL_LIMITS = {
  steps: { min: 5, max: 9 },
  edgeCases: { min: 4, max: 8 },
  invariants: { min: 3, max: 6 },
} as const;

/** The writer aims at the numbers above. One item more or less is no reason to pay for the text again; this far off is. */
const TOO_MANY = { steps: 12, edgeCases: 12, invariants: 10 } as const;
/** Fewer items than this is too thin: one below the goal, and never below what a small task may have. */
export const tooFew = (goal: number, floor = 1): number => Math.max(floor, goal - 1);

export interface ScopeStep {
  readonly title: string;
  /** A concrete file inside the task's write scope. */
  readonly file: string;
  readonly detail: string;
}

export interface EdgeCaseItem {
  readonly case: string;
  readonly handling: string;
}

export interface InvariantItem {
  readonly name: string;
  readonly rule: string;
  /** A rule, ADR, decision, contract, entity or requirement id that exists in the plan. */
  readonly source_id: string;
}

export interface ExportItem {
  readonly name: string;
  readonly kind: string;
  readonly signature: string;
}

export interface HandoffItem {
  /** Id of a downstream task. */
  readonly task: string;
  readonly what: string;
}

export interface TaskDetail {
  readonly schema: typeof TASK_DETAIL_SCHEMA;
  /** `derived` when the deterministic author wrote it, `model` when a model did. */
  readonly basis: "derived" | "model";
  readonly scope_steps: readonly ScopeStep[];
  readonly edge_cases: readonly EdgeCaseItem[];
  readonly invariants: readonly InvariantItem[];
  readonly exports: readonly ExportItem[];
  readonly handoff_to: readonly HandoffItem[];
  readonly acceptance: string;
}

export interface ParsedTaskDetail {
  readonly detail: TaskDetail | null;
  readonly errors: readonly string[];
}

const KEYS = ["schema", "basis", "scope_steps", "edge_cases", "invariants", "exports", "handoff_to", "acceptance"] as const;

/**
 * Strict parse: exact keys, string fields, and the 3-9 / 4-8 / 3-6 ranges. A stored text is read with the lowest
 * floor; the author passes the floor of the task it writes (see `validationContextFor`).
 */
export function parseTaskDetail(raw: unknown, goalSteps: number = SMALL_TASK_MIN_STEPS): ParsedTaskDetail {
  const errors: string[] = [];
  if (!isRecord(raw)) return { detail: null, errors: ["task-detail@1 must be a JSON object"] };
  for (const key of Object.keys(raw)) {
    if (!(KEYS as readonly string[]).includes(key)) errors.push(`unknown key ${key}`);
  }
  if (raw.schema !== TASK_DETAIL_SCHEMA) errors.push(`schema must be ${TASK_DETAIL_SCHEMA}`);
  const steps = list(raw.scope_steps, "scope_steps", errors, (item, at) => ({
    title: text(item, "title", at, errors),
    file: text(item, "file", at, errors),
    detail: text(item, "detail", at, errors),
  }));
  const edgeCases = list(raw.edge_cases, "edge_cases", errors, (item, at) => ({
    case: text(item, "case", at, errors),
    handling: text(item, "handling", at, errors),
  }));
  const invariants = list(raw.invariants, "invariants", errors, (item, at) => ({
    name: text(item, "name", at, errors),
    rule: text(item, "rule", at, errors),
    source_id: text(item, "source_id", at, errors),
  }));
  const exportsList = list(raw.exports, "exports", errors, (item, at) => ({
    name: text(item, "name", at, errors),
    kind: text(item, "kind", at, errors),
    signature: text(item, "signature", at, errors),
  }));
  const handoffs = list(raw.handoff_to, "handoff_to", errors, (item, at) => ({
    task: text(item, "task", at, errors),
    what: text(item, "what", at, errors),
  }));
  const acceptance = typeof raw.acceptance === "string" ? raw.acceptance.trim() : "";
  if (acceptance === "") errors.push("acceptance must be a non-empty sentence");
  const fewest = tooFew(goalSteps, SMALL_TASK_MIN_STEPS);
  if (steps.length < fewest || steps.length > TOO_MANY.steps) errors.push(`scope_steps has ${String(steps.length)} items, need ${String(goalSteps)} to ${String(TASK_DETAIL_LIMITS.steps.max)}`);
  range(edgeCases.length, TASK_DETAIL_LIMITS.edgeCases, TOO_MANY.edgeCases, "edge_cases", errors);
  range(invariants.length, TASK_DETAIL_LIMITS.invariants, TOO_MANY.invariants, "invariants", errors);
  if (errors.length > 0) return { detail: null, errors };
  return {
    detail: {
      schema: TASK_DETAIL_SCHEMA,
      basis: raw.basis === "model" ? "model" : "derived",
      scope_steps: steps,
      edge_cases: edgeCases,
      invariants,
      exports: exportsList,
      handoff_to: handoffs,
      acceptance,
    },
    errors,
  };
}

function range(count: number, limit: { readonly min: number; readonly max: number }, tooMany: number, label: string, errors: string[]): void {
  if (count < tooFew(limit.min) || count > tooMany) errors.push(`${label} has ${String(count)} items, need ${String(limit.min)} to ${String(limit.max)}`);
}

function list<T>(value: unknown, label: string, errors: string[], read: (item: Record<string, unknown>, at: string) => T): T[] {
  if (!Array.isArray(value)) {
    errors.push(`${label} must be an array`);
    return [];
  }
  const out: T[] = [];
  value.forEach((item, index) => {
    if (!isRecord(item)) {
      errors.push(`${label}[${String(index)}] must be an object`);
      return;
    }
    out.push(read(item, `${label}[${String(index)}]`));
  });
  return out;
}

function text(item: Record<string, unknown>, key: string, at: string, errors: string[]): string {
  const value = item[key];
  if (typeof value !== "string" || value.trim() === "") {
    errors.push(`${at}.${key} must be a non-empty string`);
    return "";
  }
  return value.trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
