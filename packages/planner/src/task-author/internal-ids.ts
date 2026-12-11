const MARK = "LEAFGROUP-";

export class InternalIdError extends Error {
  constructor() {
    super("task-author prompt contains an internal LEAFGROUP id");
    this.name = "InternalIdError";
  }
}

/**
 * The prompt builder's last check. Tests fail immediately. A production process logs and still
 * returns, so a stray id cannot take the model call down with it.
 */
export function assertNoInternalIds(promptText: string): void {
  if (!promptText.includes(MARK)) return;
  const inTest = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
  if (inTest) throw new InternalIdError();
  console.error("task-author prompt contains an internal LEAFGROUP id");
}
