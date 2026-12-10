/**
 * The hand-off signature moment (spec §3.7): seven beats, each with a fixed window. The beat clock starts when the
 * worker is docked. Beat 6 is the pivot out of the dock; the swim back to the bench is governed by the path, so
 * beat 7 (the bottle dip) starts on arrival and is not counted in the clock. Beats 1 to 6 plus the dip fit in the
 * 1.6 s budget by construction, and `validateBeats` fails the module if an edit breaks that.
 */
import { validateBeats, type Beat } from "../time/easing.js";

export const HANDOFF_BUDGET_MS = 1_600;
/** A request that never gets a delivery is abandoned after this long (spec §12: never hangs). */
export const HANDOFF_GIVE_UP_MS = 10_000;
/** How long the "got it" bubble lasts before it fades (spec §3.8, ephemeral 1.8 s). */
export const EPHEMERAL_BUBBLE_MS = 1_800;

export const HANDOFF_BEATS: readonly Beat[] = [
  { id: "dockPop", startMs: 0, durationMs: 180 },
  { id: "headNod", startMs: 180, durationMs: 120 },
  { id: "orbArc", startMs: 300, durationMs: 500 },
  { id: "padFold", startMs: 800, durationMs: 220 },
  { id: "envelopeSnap", startMs: 1020, durationMs: 180 },
  { id: "returnLaunch", startMs: 1200, durationMs: 220 },
  // Beat 7 is clock-driven after the dock clock ends; it runs from arrival at the bench.
  { id: "bottleDip", startMs: 1420, durationMs: 140 },
];

export const HANDOFF_TOTAL_MS = validateBeats(HANDOFF_BEATS);

if (HANDOFF_TOTAL_MS > HANDOFF_BUDGET_MS) {
  throw new Error(`hand-off timeline is ${String(HANDOFF_TOTAL_MS)} ms, over the ${String(HANDOFF_BUDGET_MS)} ms budget`);
}

/** Reverse flow (spec §3.7, report back): drop on the pad, arc into the bottle, then the water rises. */
export const REVERSE_BEATS: readonly Beat[] = [
  { id: "drop", startMs: 0, durationMs: 180 },
  { id: "arcIn", startMs: 180, durationMs: 500 },
  { id: "rise", startMs: 680, durationMs: 600 },
];

export const REVERSE_TOTAL_MS = validateBeats(REVERSE_BEATS);

/** The beat ids, in order, for tests and for the director's switch. */
export type HandoffBeatId = (typeof HANDOFF_BEATS)[number]["id"];
