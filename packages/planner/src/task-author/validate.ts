import { TASK_TEST_FILE, testFileOf } from "../feature-plan/task-tests.js";
import { knownSourceIds, type AuthorWorld } from "./context-packet.js";
import { SMALL_TASK_MIN_STEPS, TASK_DETAIL_LIMITS, tooFew, type TaskDetail } from "./schema.js";

/**
 * Phrases that mark boilerplate. A task that says any of these has not said anything about itself.
 * Also strings that must never reach a target app's plan pack.
 */
export const AUTHOR_BLOCKLIST: readonly string[] = [
  "Reject invalid input before any write",
  "apply the settled rule",
  "confirmation status",
  "Keep write scope disjoint",
  "the target app foundation",
  "LEAFGROUP-",
  "not_applicable",
];

function prefixOf(glob: string): string {
  return glob.trim().replace(/^\.\//, "").replace(/\/?\*\*.*$/, "").replace(/\/?\*.*$/, "");
}

function inScope(file: string, scope: readonly string[]): boolean {
  const path = file.replace(/^\.\//, "");
  return scope.some((entry) => {
    const prefix = prefixOf(entry);
    if (prefix === "") return false;
    return entry.includes("*") ? path === prefix || path.startsWith(`${prefix}/`) : path === prefix;
  });
}

const ASKS_FOR_TESTS = /\b(?:cover|write|add)\b[^.]{0,60}\b(?:tests?|specs?)\b|\b(?:unit|integration) tests?\b|\btest file\b|\bone test\b/i;

export const asksForTests = (step: TaskDetail["scope_steps"][number]): boolean =>
  TASK_TEST_FILE.test(step.file) || ASKS_FOR_TESTS.test(`${step.title}. ${step.detail}`);

/**
 * Tests go in the task's own test file, so a step that asks for them is pointed there, and one is added when none
 * does. A task without a test file is asked for no tests, as long as enough other steps stay.
 */
export function correctTestSteps(detail: TaskDetail, writeScope: readonly string[], efRunner = true, minSteps: number = TASK_DETAIL_LIMITS.steps.min): TaskDetail {
  // An existing repository keeps its own tests, where it keeps them.
  if (!efRunner) return detail;
  const file = testFileOf(writeScope);
  if (file === null) {
    const others = detail.scope_steps.filter((step) => !asksForTests(step));
    return others.length < minSteps ? detail : { ...detail, scope_steps: others };
  }
  const steps = detail.scope_steps.map((step) => (asksForTests(step) ? { ...step, file } : step));
  if (!steps.some((step) => step.file === file) && steps.length < TASK_DETAIL_LIMITS.steps.max) {
    steps.push({ title: "Cover the task in its test file", file, detail: "One node:test test (with node:assert) for each edge case of this task, all in this one file." });
  }
  return { ...detail, scope_steps: steps };
}

/** The fewest steps a task's text may have: fewer than usual only when it owns one code file and does little. */
export function minStepsFor(files: readonly string[], behaviors: readonly string[]): number {
  const code = new Set(files.map((file) => file.replace(/^\.\//, "")).filter((file) => !TASK_TEST_FILE.test(file) && !file.startsWith("tests/")));
  const one = code.size <= 1 && ![...code].some((file) => file.includes("*"));
  return one && behaviors.length <= 3 ? SMALL_TASK_MIN_STEPS : TASK_DETAIL_LIMITS.steps.min;
}

export interface ValidateContext {
  /** The floor of this task's steps; see {@link minStepsFor}. */
  readonly minSteps?: number;
  /** False for an existing repository: its tests are its own. */
  readonly efRunner?: boolean;
  readonly writeScope: readonly string[];
  /** Ids an invariant may cite. */
  readonly sourceIds: ReadonlySet<string>;
  /** Ids of tasks that depend on this one. */
  readonly downstreamTaskIds: ReadonlySet<string>;
}

export function validationContextFor(world: AuthorWorld, taskId: string): ValidateContext {
  const task = world.tasks.find((item) => item.id === taskId);
  return {
    writeScope: task === undefined ? [] : [...task.writeScope, ...task.files],
    efRunner: world.efRunner !== false,
    ...(task === undefined ? {} : { minSteps: minStepsFor([...task.writeScope, ...task.files], task.behaviors) }),
    sourceIds: knownSourceIds(world),
    downstreamTaskIds: new Set(world.tasks.filter((other) => other.dependsOn.includes(taskId)).map((other) => other.id)),
  };
}

/** Lint list from the task-author phase. Returns one message per problem; empty means the detail passes. */
export function validateTaskDetail(detail: TaskDetail, context: ValidateContext): string[] {
  const problems: string[] = [];
  const min = context.minSteps ?? SMALL_TASK_MIN_STEPS;
  if (detail.scope_steps.length < tooFew(min, SMALL_TASK_MIN_STEPS)) problems.push(`scope_steps has ${String(detail.scope_steps.length)} items, need ${String(min)} to ${String(TASK_DETAIL_LIMITS.steps.max)}`);
  for (const [index, step] of detail.scope_steps.entries()) {
    if (!inScope(step.file, context.writeScope)) {
      problems.push(`scope_steps[${String(index)}].file ${step.file} is outside the write scope (${context.writeScope.join(", ")})`);
    }
  }
  for (const [index, item] of detail.invariants.entries()) {
    if (!context.sourceIds.has(item.source_id)) {
      problems.push(`invariants[${String(index)}].source_id ${item.source_id} does not exist; cite a rule, ADR, contract, entity or requirement id from the context`);
    }
  }
  for (const [index, item] of detail.handoff_to.entries()) {
    if (!context.downstreamTaskIds.has(item.task)) {
      problems.push(`handoff_to[${String(index)}].task ${item.task} is not a task that depends on this one`);
    }
  }
  // A spec row's own id can hold "not_applicable". Citing that id is what the author is asked to do, so it is not the phrase.
  let cited = JSON.stringify(detail);
  for (const id of context.sourceIds) if (id.includes("not_applicable")) cited = cited.split(id).join("");
  const text = cited.toLowerCase();
  for (const phrase of AUTHOR_BLOCKLIST) {
    if (text.includes(phrase.toLowerCase())) problems.push(`contains the generic or internal phrase "${phrase}"; say something specific to this task`);
  }
  if (hasCodeBody(detail)) problems.push("code_body: give the signature and shape, not the implementation");
  for (const id of foreignDecisions(detail, context.sourceIds)) {
    problems.push(`decision ${id} is not a decision of this project`);
  }
  return problems;
}

const DECISION_ID = /\b(?:D-[A-Za-z0-9][A-Za-z0-9_-]*|adr:[A-Za-z0-9][\w.:-]*|ADR-\d+)\b/g;

function foreignDecisions(detail: TaskDetail, sourceIds: ReadonlySet<string>): string[] {
  const prose = [
    ...detail.scope_steps.flatMap((step) => [step.title, step.detail]),
    ...detail.edge_cases.flatMap((item) => [item.case, item.handling]),
    ...detail.invariants.flatMap((item) => [item.name, item.rule]),
    ...detail.handoff_to.map((item) => item.what),
    detail.acceptance,
  ].join("\n");
  const found = new Set<string>();
  for (const match of prose.matchAll(DECISION_ID)) {
    const id = match[0];
    if (id !== undefined && !sourceIds.has(id)) found.add(id);
  }
  return [...found];
}

function hasCodeBody(detail: TaskDetail): boolean {
  const prose = [
    ...detail.scope_steps.flatMap((step) => [step.title, step.detail]),
    ...detail.edge_cases.flatMap((item) => [item.case, item.handling]),
    ...detail.invariants.flatMap((item) => [item.name, item.rule]),
    ...detail.handoff_to.map((item) => item.what),
    detail.acceptance,
  ];
  return prose.some((text) => fencedBodies(text).some((body) => !isSignatureOrShape(body) && codeLines(body) > 5));
}

function fencedBodies(text: string): string[] {
  const bodies: string[] = [];
  const withoutFences = text.replace(/```[^\n]*\n([\s\S]*?)```/g, (_all, body: string) => {
    bodies.push(body);
    return "";
  });
  for (const match of withoutFences.matchAll(/`([^`]+)`/g)) {
    const body = match[1] ?? "";
    if (body.includes("\n")) bodies.push(body);
  }
  return bodies;
}

function codeLines(body: string): number {
  return body.split("\n").filter((line) => line.trim().length > 0).length;
}

/** A signature or a type shape is a peek, not an implementation. */
function isSignatureOrShape(body: string): boolean {
  const lines = body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("//"));
  if (lines.length === 0) return true;
  const shape = /^(?:export\s+)?(?:type|interface|enum)\b/;
  const signature = /^(?:export\s+)?(?:async\s+)?function\s+\w+[^]*\)\s*(?::\s*[\w<>,\s[\]{}|&]+)?\s*;?\s*$/;
  const field = /^[\w"'][\w"'.]*\??\s*:\s*.+;?$/;
  const brace = /^[{}[\],;]+$/;
  return lines.every((line) => shape.test(line) || signature.test(line) || field.test(line) || brace.test(line));
}
