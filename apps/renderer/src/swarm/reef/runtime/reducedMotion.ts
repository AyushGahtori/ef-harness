/**
 * Reduced motion (spec §8). The OS setting or the app's own toggle turns it on; the app toggle can only add to the OS
 * setting, never switch it off. Pure: the media query is passed in, so tests do not need a window.
 */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export interface MediaQueryLike {
  readonly matches: boolean;
}

/** True when the scene should teleport instead of swimming, drop confetti, and hold its arcs still. */
export function resolveReducedMotion(osQuery: MediaQueryLike | null, appToggle: boolean): boolean {
  return (osQuery?.matches ?? false) || appToggle;
}
