/** Small pieces several checks use. */
import type { ConsistencyPlan, Part, PlanContract, PlanTask } from "./types.js";

export const byCode = (task: PlanTask): boolean => task.type === "phase0" || task.type === "completion";

export const partOfTask = (task: PlanTask): Part => (byCode(task) ? { kind: "ef" } : { kind: "feature", featureId: task.featureId, taskId: task.id });

/** Everything a task says it does, in one text. */
export function taskText(task: PlanTask): string {
  const detail = task.detail;
  return [
    task.goal,
    ...task.behaviors,
    ...task.checks.flatMap((check) => [check.expected, check.assertion]),
    ...(detail === undefined
      ? []
      : [
          ...detail.steps.map((step) => `${step.title}. ${step.detail}`),
          ...detail.edgeCases.map((item) => `${item.case}: ${item.handling}`),
          ...detail.invariants.map((item) => item.rule),
          ...detail.exports.map((item) => item.signature),
          detail.acceptance,
        ]),
  ].join("\n");
}

const segments = (route: string): string[] => route.split(/[?#]/)[0]!.split("/");

/** `/api/orders/{id}`, `/api/orders/:id` and `/api/orders/abc` are one route. */
export function contractFor(plan: ConsistencyPlan, method: string, path: string): PlanContract | undefined {
  const got = segments(path);
  const fits = plan.contracts.filter((contract) => {
    if (contract.method.toUpperCase() !== method.toUpperCase()) return false;
    const want = segments(contract.route);
    return want.length === got.length && want.every((part, index) => part === got[index] || /^[:{]/.test(part));
  });
  // A route written out beats one with a parameter in its place.
  return fits.find((contract) => contract.route === path) ?? fits[0];
}

export const routeOf = (contract: PlanContract): string => `${contract.method} ${contract.route}`;

/** True when `from` needs `to`, directly or through other tasks. */
export function needs(tasks: ReadonlyMap<string, PlanTask>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    for (const next of tasks.get(stack.pop()!)?.dependsOn ?? []) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return false;
}

const SMALL = new Set("a an and are as at be before after by can for from has have in into is it its of on once one only or so than that the their them then there this to was when which who with without will would must should may not no".split(" "));

/** The words that carry a sentence's meaning, without their endings. */
export function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}]{3,}/gu) ?? []).filter((word) => !SMALL.has(word)).map((word) => word.replace(/(?:ing|ed|es|s)$/, ""));
}

export const quote = (text: string, limit = 160): string => {
  const one = text.replace(/\s+/g, " ").trim();
  return `"${one.length > limit ? `${one.slice(0, limit - 3)}...` : one}"`;
};
