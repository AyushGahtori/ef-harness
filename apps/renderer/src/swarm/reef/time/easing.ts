/**
 * Easing curves and a small deterministic timeline (spec §3.7 timings, §3.8 bubble pops). Pure functions, so the
 * hand-off choreography can be checked tick by tick without a clock.
 */

export function clamp01(value: number): number {
  if (Number.isNaN(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function linear(t: number): number {
  return clamp01(t);
}

export function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - (1 - x) ** 3;
}

export function easeInOutSine(t: number): number {
  const x = clamp01(t);
  return -(Math.cos(Math.PI * x) - 1) / 2;
}

/** Overshoot curve for the bubble pop: 0 to 1.15 to 1 (spec §3.7 beat 1). */
export function popScale(t: number): number {
  const x = clamp01(t);
  if (x < 0.5) return (x / 0.5) * 1.15;
  return 1.15 - ((x - 0.5) / 0.5) * 0.15;
}

/** Linear interpolation with the factor clamped, so overshooting callers never extrapolate. */
export function lerpClamped(from: number, to: number, t: number): number {
  return from + (to - from) * clamp01(t);
}

export interface Beat {
  readonly id: string;
  readonly startMs: number;
  readonly durationMs: number;
}

export class TimelineError extends Error {
  readonly code = "REEF_TIMELINE" as const;

  constructor(message: string) {
    super(message);
    this.name = "TimelineError";
  }
}

/**
 * Validates a beat list: non-negative, contiguous, non-overlapping, ordered. Returns the total length. Throws on a
 * malformed timeline so a bad edit to the choreography fails in tests, not on screen.
 */
export function validateBeats(beats: readonly Beat[]): number {
  let cursor = 0;
  const seen = new Set<string>();
  for (const beat of beats) {
    if (seen.has(beat.id)) throw new TimelineError(`duplicate beat id "${beat.id}"`);
    seen.add(beat.id);
    if (!Number.isFinite(beat.startMs) || !Number.isFinite(beat.durationMs)) {
      throw new TimelineError(`beat "${beat.id}" has a non-finite time`);
    }
    if (beat.durationMs <= 0) throw new TimelineError(`beat "${beat.id}" must have a positive duration`);
    if (beat.startMs !== cursor) {
      throw new TimelineError(`beat "${beat.id}" starts at ${String(beat.startMs)}, expected ${String(cursor)}`);
    }
    cursor = beat.startMs + beat.durationMs;
  }
  return cursor;
}

/** Which beat is active at an elapsed time, and how far through it. Null past the end. */
export function activeBeat(beats: readonly Beat[], elapsedMs: number): { readonly beat: Beat; readonly progress: number } | null {
  if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return null;
  for (const beat of beats) {
    if (elapsedMs >= beat.startMs && elapsedMs < beat.startMs + beat.durationMs) {
      return { beat, progress: (elapsedMs - beat.startMs) / beat.durationMs };
    }
  }
  return null;
}
