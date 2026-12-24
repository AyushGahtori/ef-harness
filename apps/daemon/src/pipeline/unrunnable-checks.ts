/** The unit checks of a planner answer whose example is prose or pseudocode, so nothing about behaviour can be run. */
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
