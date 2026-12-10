import { describe, expect, it } from "vitest";
import {
  EPHEMERAL_BUBBLE_MS,
  HANDOFF_BEATS,
  HANDOFF_BUDGET_MS,
  HANDOFF_GIVE_UP_MS,
  HANDOFF_TOTAL_MS,
  REVERSE_BEATS,
  REVERSE_TOTAL_MS,
} from "../../../src/swarm/reef/director/handoff.js";
import { activeBeat, validateBeats } from "../../../src/swarm/reef/time/easing.js";

describe("handoff timeline", () => {
  it("totals 1560 ms within the 1600 ms budget across 7 contiguous beats", () => {
    expect(HANDOFF_BEATS).toHaveLength(7);
    expect(HANDOFF_BUDGET_MS).toBe(1_600);
    expect(HANDOFF_TOTAL_MS).toBe(1_560);
    expect(HANDOFF_TOTAL_MS).toBeLessThanOrEqual(HANDOFF_BUDGET_MS);
    expect(validateBeats(HANDOFF_BEATS)).toBe(1_560);

    const visited = HANDOFF_BEATS.map((beat) => activeBeat(HANDOFF_BEATS, beat.startMs)?.beat.id);
    expect(visited).toEqual(["dockPop", "headNod", "orbArc", "padFold", "envelopeSnap", "returnLaunch", "bottleDip"]);
    expect(activeBeat(HANDOFF_BEATS, HANDOFF_TOTAL_MS)).toBeNull();
  });

  it("defines the 10 s give-up timeout, 1.8 s bubble lifetime, and contiguous reverse flow", () => {
    expect(HANDOFF_GIVE_UP_MS).toBe(10_000);
    expect(EPHEMERAL_BUBBLE_MS).toBe(1_800);
    expect(REVERSE_TOTAL_MS).toBe(1_280);
    expect(validateBeats(REVERSE_BEATS)).toBe(REVERSE_TOTAL_MS);
  });
});
