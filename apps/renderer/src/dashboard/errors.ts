// One plain explanation per kind of failure. Used by every error card.
export type ErrorFix = "retry" | "connections" | "budget" | "board" | "copy";

export interface ErrorInfo {
  readonly kind: "format" | "key" | "quota" | "budget" | "timeout" | "tests" | "merge" | "unknown";
  readonly plain: string;
  readonly todo: string;
  readonly fixes: ReadonlyArray<{ readonly fix: ErrorFix; readonly label: string }>;
}

const retry = { fix: "retry", label: "Try again" } as const;

const KINDS: ReadonlyArray<ErrorInfo & { readonly match: RegExp }> = [
  {
    kind: "budget",
    match: /budget|spend(ing)? (cap|limit)|cap (reached|exceeded)|paperwork cap/i,
    plain: "The project reached its spending limit.",
    todo: "Raise the limit, then try again.",
    fixes: [{ fix: "budget", label: "Raise the limit" }],
  },
  {
    kind: "quota",
    match: /quota_exhausted|plan allowance limit|rate.?limit|\b429\b/i,
    plain: "Your plan limit is reached.",
    todo: "Switch to another connection, or wait for the limit to reset.",
    fixes: [{ fix: "connections", label: "Switch connection" }],
  },
  {
    kind: "key",
    match: /no enabled provider key|auth_required|not logged in|needs sign-in|\b401\b|invalid api key/i,
    plain: "EF has no working AI connection.",
    todo: "Add a key or sign in under Connections, then try again.",
    fixes: [{ fix: "connections", label: "Open Connections" }],
  },
  {
    kind: "merge",
    match: /merge conflict|merge (was )?rejected|conflict in/i,
    plain: "Two tasks changed the same file.",
    todo: "Look at the files, then try again.",
    fixes: [{ fix: "board", label: "View files" }],
  },
  {
    kind: "tests",
    match: /tests? failed|checks? failed|assertion|type ?check failed/i,
    plain: "The code did not pass its tests.",
    todo: "Open the failing test to see why.",
    fixes: [{ fix: "board", label: "View the failing test" }],
  },
  {
    kind: "format",
    match: /is not allowed|schema|required property|unexpected token|invalid json|invalid_model_output|did not match/i,
    plain: "The model's answer did not match the required format.",
    todo: "Try again, or use a stronger model for this step.",
    fixes: [retry, { fix: "connections", label: "Change model" }],
  },
  {
    kind: "timeout",
    match: /time(d)? ?out|timeout|ETIMEDOUT|did not answer/i,
    plain: "The model did not answer in time.",
    todo: "Try again.",
    fixes: [retry],
  },
];

export function errorInfo(message: string): ErrorInfo {
  const found = KINDS.find((kind) => kind.match.test(message));
  if (found) return { kind: found.kind, plain: found.plain, todo: found.todo, fixes: found.fixes };
  return { kind: "unknown", plain: "Something unexpected went wrong.", todo: "Copy the details and send them with your report.", fixes: [{ fix: "copy", label: "Copy details" }] };
}
