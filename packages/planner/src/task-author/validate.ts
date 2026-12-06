import { knownSourceIds, type AuthorWorld } from "./context-packet.js";
import type { TaskDetail } from "./schema.js";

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

export interface ValidateContext {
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
    sourceIds: knownSourceIds(world),
    downstreamTaskIds: new Set(world.tasks.filter((other) => other.dependsOn.includes(taskId)).map((other) => other.id)),
  };
}

/** Lint list from the task-author phase. Returns one message per problem; empty means the detail passes. */
export function validateTaskDetail(detail: TaskDetail, context: ValidateContext): string[] {
  const problems: string[] = [];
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
  const text = JSON.stringify(detail).toLowerCase();
  for (const phrase of AUTHOR_BLOCKLIST) {
    if (text.includes(phrase.toLowerCase())) problems.push(`contains the generic or internal phrase "${phrase}"; say something specific to this task`);
  }
  return problems;
}
