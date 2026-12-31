/**
 * Frame cap for slow scenes. The ambient motion (plankton fades, ambient bubbles, blink, breathing, the scenery steps)
 * changes slowly enough that drawing it every second tick looks the same, and halves the per-second cost. Any fast
 * motion (a swim, a pop, a burst, a nod, a wobble or bounce) keeps every tick, so that motion looks the same too.
 */
import type { SceneSnapshot } from "../director/SceneDirector.js";

/** A worker that is still in a transition phase for this long can still be wobbling or bouncing. */
const TRANSITION_MS = 1_000;

/** True when something on the stage is moving fast enough that a 30 Hz draw would show it stepping. */
export function isFastMotion(snap: SceneSnapshot): boolean {
  if (snap.head.nodding || snap.head.happy) return true;
  const moments = snap.moments;
  if (moments !== undefined && (moments.stampAgeMs !== null || moments.bellAgeMs !== null || moments.rippleAgeMs !== null || moments.celebrateAgeMs !== null)) return true;
  if (snap.bubbleRequests.some((bubble) => bubble.popAgeMs !== null)) return true;
  // Glyphs are the ambient filler rising from the bottle (slow) as well as cue feedback. Only bursts count as fast.
  if (snap.confetti.length > 0 || snap.sparkles.length > 0) return true;
  if (snap.inks.length > 0 || snap.envelopes.length > 0) return true;
  for (const worker of snap.workers) {
    if (worker.x !== worker.targetX || worker.y !== worker.targetY) return true;
    if ((worker.phase === "error" || worker.phase === "done") && worker.phaseAgeMs < TRANSITION_MS) return true;
  }
  return false;
}

/** After this long with no store event and no hover, a still scene stops the ticker and draws at 12 Hz (frameScheduler.ts). */
export const QUIET_AFTER_MS = 10_000;

/** After this long with no store event and no hover, the particle pools give back their spare sprites. */
export const TRIM_AFTER_MS = 30_000;

/**
 * Whether this tick draws. Fast motion and a forced redraw (first frame, resize) always draw; otherwise the ticker draws
 * every second tick (30 Hz). A still scene does not use the ticker at all: frameScheduler.ts draws it at 12 Hz.
 */
export function drawsThisTick(tick: number, fastPreviousTick: boolean, forced: boolean): boolean {
  if (forced || fastPreviousTick) return true;
  return tick % 2 === 0;
}

/** Tracks the last store event or hover. Quiet means none for QUIET_AFTER_MS. Touching it wakes the scene at once. */
export class ActivityClock {
  private lastMs: number;

  constructor(startMs: number) {
    this.lastMs = startMs;
  }

  touch(nowMs: number): void {
    this.lastMs = Math.max(this.lastMs, nowMs);
  }

  /** Milliseconds since the last store event, hover, resize or return to the tab. */
  idleMs(nowMs: number): number {
    return nowMs - this.lastMs;
  }

  /** True when no store event or hover has happened for at least `ms`. */
  isIdleFor(nowMs: number, ms: number): boolean {
    return nowMs - this.lastMs >= ms;
  }

  isQuiet(nowMs: number): boolean {
    return this.isIdleFor(nowMs, QUIET_AFTER_MS);
  }
}
