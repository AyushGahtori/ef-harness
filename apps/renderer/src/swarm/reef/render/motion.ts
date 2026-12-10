/**
 * Pure motion timing for the Reef renderer (spec §3.3, §3.4, §3.7, §8): the blink schedule, Head breathing, the
 * reduced-motion teleport fade, the bubble pop, and the bottle arc rate. Nothing here touches Pixi, so each rule is
 * tested directly.
 */
import type { RandomSource } from "../director/random.js";

export const BLINK_LENGTH_MS = 120;
/** Blink starts are this far apart: a random gap in [MIN, MAX] (spec §3.3, "every 3-6 s at random"). */
export const BLINK_MIN_GAP_MS = 3_000;
export const BLINK_MAX_GAP_MS = 6_000;
/** The Head lifts one pixel for the second half of each breathing cycle (spec §3.3, "1 px breathing every 2 s"). */
export const BREATH_PERIOD_MS = 2_000;
/** A teleported worker (reduced motion) fades in over this long instead of popping in (spec §8). */
export const TELEPORT_FADE_MS = 240;
/** The hand-off bubble pop: scale 0 to 1.15 to 1 over this many milliseconds (spec §3.7, beat 1). */
export const POP_MS = 180;
export const POP_PEAK_SCALE = 1.15;
/** Arc period with one in-flight model call. More calls shorten it, up to ARC_CALL_CAP (spec §3.4). */
export const ARC_PERIOD_MS = 3_200;
export const ARC_CALL_CAP = 4;

/** Head breathing: 1 for the second half of each cycle, 0 otherwise. Always 0 under reduced motion. */
export function breathFrame(nowMs: number, reducedMotion: boolean): 0 | 1 {
  if (reducedMotion) return 0;
  return Math.floor(nowMs / (BREATH_PERIOD_MS / 2)) % 2 === 1 ? 1 : 0;
}

/** Alpha for a teleported worker: 0 at the jump, rising linearly to 1 once TELEPORT_FADE_MS has passed. */
export function teleportFade(sinceMs: number, nowMs: number): number {
  const age = nowMs - sinceMs;
  if (age <= 0) return 0;
  return age >= TELEPORT_FADE_MS ? 1 : age / TELEPORT_FADE_MS;
}

/** Scale for a bubble pop of the given age: 0 at the start, 1.15 at the midpoint, 1 once the pop is over. */
export function popScale(ageMs: number): number {
  if (ageMs < 0 || ageMs >= POP_MS) return 1;
  const half = POP_MS / 2;
  if (ageMs < half) return (POP_PEAK_SCALE * ageMs) / half;
  return POP_PEAK_SCALE - ((POP_PEAK_SCALE - 1) * (ageMs - half)) / half;
}

/**
 * Arc period for the bottle, from the arc load (token activity in the window, see director/tokenWindow.ts). Load 0
 * means no arc at all. The load is capped, so the arc cannot flicker faster than ARC_PERIOD_MS / ARC_CALL_CAP.
 */
export function arcIntervalMs(load: number): number | null {
  if (!Number.isFinite(load)) return null;
  const steps = Math.min(ARC_CALL_CAP, Math.max(0, Math.floor(load)));
  if (steps === 0) return null;
  return ARC_PERIOD_MS / steps;
}

/**
 * Random blinks. Each blink lasts BLINK_LENGTH_MS and blink starts are 3 to 6 s apart. The RNG is injected, so a test
 * with a fixed seed replays the exact schedule. Calls must move forward in time. A jump of more than one maximum gap
 * (a hidden tab) reschedules from the jump instead of replaying the blinks that were missed.
 */
export class BlinkClock {
  private startMs: number | null = null;

  constructor(private readonly random: RandomSource) {}

  /** True while the eyes are shut at `nowMs`. */
  isClosed(nowMs: number): boolean {
    if (this.startMs === null || nowMs - this.startMs > BLINK_MAX_GAP_MS) {
      this.startMs = nowMs + this.gap();
      return false;
    }
    while (nowMs >= this.startMs + BLINK_LENGTH_MS) this.startMs += this.gap();
    return nowMs >= this.startMs;
  }

  private gap(): number {
    return BLINK_MIN_GAP_MS + Math.floor(this.random() * (BLINK_MAX_GAP_MS - BLINK_MIN_GAP_MS + 1));
  }
}
