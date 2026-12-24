export class FeaturePlanError extends Error {
  readonly code: string;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(code: string, message: string, details: Readonly<Record<string, unknown>> = {}) {
    super(message);
    this.name = "FeaturePlanError";
    this.code = code;
    this.details = details;
  }
}

export function isFeaturePlanError(error: unknown): error is FeaturePlanError {
  return error instanceof FeaturePlanError;
}

const MOST_MESSAGES = 12;

/** Runs every check and says all that is wrong at once, so one repair round can fix it all. The first code leads. */
export function checkAll(checks: readonly (() => void)[]): void {
  const found: FeaturePlanError[] = [];
  for (const check of checks) {
    try {
      check();
    } catch (error) {
      if (!isFeaturePlanError(error)) throw error;
      found.push(error);
    }
  }
  const first = found[0];
  if (first === undefined) return;
  if (found.length === 1) throw first;
  const texts = [...new Set(found.flatMap((item) => (item.details.all as readonly string[] | undefined) ?? [item.message]))];
  const said = texts.slice(0, MOST_MESSAGES);
  const more = texts.length > said.length ? `\n(and ${String(texts.length - said.length)} more of the same kinds)` : "";
  throw new FeaturePlanError(first.code, said.join("\n") + more, {
    ...first.details,
    all: texts,
    codes: [...new Set(found.flatMap((item) => (item.details.codes as readonly string[] | undefined) ?? [item.code]))],
  });
}

export function checkEach<T>(items: readonly T[], check: (item: T) => void): void {
  checkAll(items.map((item) => () => check(item)));
}
