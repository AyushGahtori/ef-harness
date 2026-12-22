import type { DaemonView } from "./types.js";

/**
 * Freezes a view and everything under it, so a consumer that changes it fails loudly instead of leaving the screen
 * stale. Already frozen branches are skipped, which keeps this cheap: unchanged sections are the same objects.
 */
export function freezeView<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeView(child);
  return value;
}

/** View fields that move with every heartbeat and streamed word. */
export const HEARTBEAT_KEYS = ["asOfSeq", "revs", "currentStep", "liveActivity", "buildActivity", "discoveryActivity", "workers", "officeCombination"] as const;

/**
 * A `React.memo` check: redraw only when a prop or a view field outside `ignored` really changed. Ignoring is the
 * opt-in, so a field added later redraws by default.
 */
export function sameViewExcept(ignored: readonly (keyof DaemonView)[]) {
  const skip = new Set<string>(ignored);
  return <P extends { readonly view: DaemonView }>(previous: P, next: P): boolean => {
    const names = new Set([...Object.keys(previous), ...Object.keys(next)]);
    for (const name of names) {
      if (name !== "view" && !Object.is(previous[name as keyof P], next[name as keyof P])) return false;
    }
    const before = previous.view as unknown as Record<string, unknown>;
    const after = next.view as unknown as Record<string, unknown>;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (!skip.has(key) && !Object.is(before[key], after[key])) return false;
    }
    return true;
  };
}
