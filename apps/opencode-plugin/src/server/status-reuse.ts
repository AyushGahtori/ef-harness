/**
 * One answer for the many status asks of a window (S7): asks that overlap share one read of the backend, and the answer
 * is reused for a second. When the backend was late, it is reused longer, so a slow backend is not asked even more.
 */
export const STATUS_REUSE_MS = 1_000;
export const STATUS_BUSY_REUSE_MS = 5_000;

export function createStatusReuse<T extends { readonly busy?: boolean | undefined }>(load: () => Promise<T>, now: () => number = Date.now) {
  let kept: { readonly value: Promise<T>; at: number; busy: boolean } | null = null;
  /** The newest read: one that it overtook answers with it, so an old state never arrives last. */
  let latest: { readonly value: Promise<T> } | null = null;
  return {
    get(): Promise<T> {
      // `at` is infinite while the read runs, so every ask meanwhile joins it.
      if (kept && now() - kept.at < (kept.busy ? STATUS_BUSY_REUSE_MS : STATUS_REUSE_MS)) return kept.value;
      const value: Promise<T> = load().then((answer) => (latest === entry ? answer : latest!.value));
      const entry: { readonly value: Promise<T>; at: number; busy: boolean } = { value, at: Number.POSITIVE_INFINITY, busy: false };
      kept = entry;
      latest = entry;
      entry.value.then(
        (answer) => {
          entry.at = now();
          entry.busy = answer.busy === true;
        },
        () => {
          if (kept === entry) kept = null;
        },
      );
      return entry.value;
    },
    /** Something changed: the next ask reads again. A late backend keeps its answer until the longer window ends. */
    changed(): void {
      if (kept && !kept.busy) kept = null;
    },
  };
}
