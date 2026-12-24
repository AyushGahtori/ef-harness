/** The unit checks of a planner answer whose example is prose or pseudocode, so nothing about behaviour can be run. */
import { impossibleSteps, parseJourneySteps, type ContractInput } from "@ef-harness/planner";
import { coerceExpected, isUnexecutablePlannerExample } from "../execution/acceptance-checks.js";

export function unrunnableChecks(raw: Record<string, unknown>): string[] {
  const list = (value: unknown): Array<Record<string, unknown>> => (Array.isArray(value) ? (value as Array<Record<string, unknown> | null>).filter((item): item is Record<string, unknown> => item !== null && typeof item === "object") : []);
  const tasks = [...list(raw.tasks), ...list(raw.wiring_tasks), ...list([raw.feature_integration])];
  return tasks
    .flatMap((task) => list(task.checks))
    .filter((check) => {
      const example = check.example as { input?: unknown; expected?: unknown; assertion?: unknown } | undefined;
      if (check.kind !== "unit" || typeof example?.expected !== "string") return false;
      return isUnexecutablePlannerExample({
        checkId: String(check.id),
        checkVersion: 1,
        requirementId: "",
        visibility: "visible",
        kind: "unit",
        surface: "unit",
        entryPoint: String(check.entry_point),
        input: typeof example.input === "string" ? example.input : "",
        expected: coerceExpected(example.expected),
        assertion: typeof example.assertion === "string" ? example.assertion : "",
      });
    })
    .map((check) => String(check.id));
}

export const unrunnableNote = (ids: readonly string[]): string =>
  `These examples cannot be run: ${ids.join(", ")}. Give input as a JSON array of the arguments and expected as the returned value in JSON, or "throws CODE".`;

/** What a plan carries that can never pass: examples nothing can run, and journey steps that use what nothing made. */
function unprovable(raw: Record<string, unknown>, contracts: readonly ContractInput[] = [], accountRoutes: readonly string[] = []): { readonly count: number; readonly note: string } {
  const checks = unrunnableChecks(raw);
  const steps = impossibleSteps(parseJourneySteps(raw.journey), contracts, accountRoutes);
  return {
    count: checks.length + steps.length,
    note: [
      checks.length === 0 ? "" : unrunnableNote(checks),
      steps.length === 0 ? "" : `These journey steps can never pass. ${steps.join(" ")}`,
    ].filter(Boolean).join(" "),
  };
}

/**
 * A plan that passed but carries something that can never pass is asked for again, once. The second answer is kept only when
 * it passes too and has fewer of them; anything else keeps the first, and the user is told what stays unproven.
 */
export async function askAgainForUnrunnable<T>(input: {
  readonly raw: Record<string, unknown>;
  readonly accepted: T;
  readonly ask: (note: string) => Promise<Record<string, unknown> | null>;
  readonly validate: (raw: Record<string, unknown>) => T;
  /** The contracts the journey's requests are held against. */
  readonly contracts?: readonly ContractInput[];
  /** Pages and routes where an account is made. */
  readonly accountRoutes?: readonly string[];
  /** Throws what must stop the run, such as a cancel or a refused key. */
  readonly rethrow: (error: unknown) => void;
}): Promise<T> {
  const before = unprovable(input.raw, input.contracts, input.accountRoutes);
  if (before.count === 0) return input.accepted;
  try {
    const next = await input.ask(before.note);
    return next === null || unprovable(next, input.contracts, input.accountRoutes).count >= before.count ? input.accepted : input.validate(next);
  } catch (error) {
    input.rethrow(error);
    return input.accepted;
  }
}
