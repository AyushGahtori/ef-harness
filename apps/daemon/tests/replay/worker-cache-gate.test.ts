// covers: AREA-EXEC — a 25-step worker run reuses the provider prompt cache from one step to the next, in every provider rule.
import { describe, expect, it } from "vitest";
import { CACHE_MODES, MODE_BLOCK_SIZE, type CacheMode } from "./prefix-cache-simulator.js";
import { printTable, replay } from "./worker-cache-wire.js";
import {
  HUGE_BRIEF_STEPS,
  LONG_BRIEF_SHORT_STEPS,
  LONG_BRIEF_STEPS,
  ORDINARY_STEPS,
  RUN_STEPS,
  segmentedCalls,
  type RunShape,
} from "./worker-run-fixture.js";

/*
 * The gate (B5). Each row replays the same 25-step worker run through the provider's real request builder: the
 * segments of the builder, one user message each, sent by the adapter that provider uses. The adapter's body gives the
 * blocks and the cache marks, and one cache rule replays them.
 *
 * "before" is the old single-body layout, measured once on the same runs before the change (it needs the old builder,
 * so it is kept as the constants below, not rebuilt here). Its Anthropic number is the HEAD adapter's splitting of that
 * body: 87.34% from the real adapter, 87.38% from the reconstructed wire; the table below uses the reconstructed one.
 *
 * Gate: where the new tokens per warm step are at most 4% of the prompt, the warm-call hit rate is at least 95% in every
 * mode. Always: each warm call misses exactly its new tokens (within one block for the block-sized modes), and reads
 * nothing again that was sent before.
 */

/*
 * Warm hit rate (every call but the first) of the old layout, per mode and run shape, measured once before the change:
 *   10 musts, steps 140-260 words:  longest-prefix 86.52%, deepseek-units 80.35%, openai-breakpoint 0.00%, anthropic-marks 87.38%
 *   30 musts, steps 140-260 words:  longest-prefix 76.65%, deepseek-units 71.53%, openai-breakpoint 0.00%, anthropic-marks 77.33%
 *   30 musts, steps 40-90 words:    longest-prefix 69.24%, deepseek-units 65.34%, openai-breakpoint 0.00%, anthropic-marks 70.00%
 *   120 musts, steps 140-260 words: longest-prefix 61.88%, deepseek-units 58.43%, openai-breakpoint 0.00%, anthropic-marks 62.10%
 * The old tail repeated the whole MUST list on every step, so its new tokens grew with the brief (12.6% of the prompt
 * at 10 musts, 37.9% at 120).
 */
const BEFORE: Readonly<Record<string, Readonly<Record<CacheMode, number>>>> = {
  [ORDINARY_STEPS.name]: { "longest-prefix": 0.8652, "deepseek-units": 0.8035, "openai-breakpoint": 0, "anthropic-marks": 0.8738 },
  [LONG_BRIEF_STEPS.name]: { "longest-prefix": 0.7665, "deepseek-units": 0.7153, "openai-breakpoint": 0, "anthropic-marks": 0.7733 },
  [LONG_BRIEF_SHORT_STEPS.name]: { "longest-prefix": 0.6924, "deepseek-units": 0.6534, "openai-breakpoint": 0, "anthropic-marks": 0.7 },
  [HUGE_BRIEF_STEPS.name]: { "longest-prefix": 0.6188, "deepseek-units": 0.5843, "openai-breakpoint": 0, "anthropic-marks": 0.621 },
};

/** The gate only applies where the new tokens per warm step are at most this share of the prompt. */
const GATE_MAX_NEW_SHARE = 0.04;
const GATE_MIN_WARM_HIT = 0.95;

const runs = [ORDINARY_STEPS, LONG_BRIEF_STEPS, LONG_BRIEF_SHORT_STEPS, HUGE_BRIEF_STEPS].map((shape: RunShape) => ({
  shape,
  after: CACHE_MODES.map((mode) => replay(mode, segmentedCalls(shape))),
}));

describe("worker prompt cache gate (25 steps, simulated provider rules)", () => {
  it("prints the after table for every mode and run shape", () => {
    for (const run of runs) {
      console.info(`--- ${run.shape.name}`);
      printTable("after", run.after);
    }
    expect(runs[0]!.after).toHaveLength(CACHE_MODES.length);
  });

  it("applies the 95% warm-hit gate in every mode where the new tokens per step are at most 4% of the prompt", () => {
    for (const run of runs) {
      const share = Math.max(...run.after.map((result) => result.freshShare));
      if (share > GATE_MAX_NEW_SHARE) {
        console.info(`${run.shape.name}: new tokens are ${(share * 100).toFixed(2)}% of the prompt, so the 95% clause does not apply`);
        continue;
      }
      for (const result of run.after) {
        expect(result.hitWarm, `${run.shape.name}: ${result.mode} warm hit rate`).toBeGreaterThanOrEqual(GATE_MIN_WARM_HIT);
      }
    }
  });

  it("misses exactly the new tokens of each warm call, and never reads again what was sent before", () => {
    for (const run of runs) {
      for (const result of run.after) {
        const block = MODE_BLOCK_SIZE[result.mode];
        result.rows.slice(1).forEach((row) => {
          expect(row.hit, `${result.mode} hit is within the shared prefix`).toBeLessThanOrEqual(row.shared);
          const rounding = row.miss - row.fresh;
          expect(rounding, `${result.mode} misses fewer than the new tokens`).toBeGreaterThanOrEqual(0);
          expect(rounding, `${result.mode} rounding above one block`).toBeLessThan(block);
          if (block === 1) expect(rounding).toBe(0);
        });
      }
    }
  });

  it("does not regress any mode against the before layout", () => {
    for (const run of runs) {
      for (const result of run.after) {
        expect(result.hitWarm, `${run.shape.name}: ${result.mode} against before`).toBeGreaterThanOrEqual(BEFORE[run.shape.name]![result.mode] - 0.005);
      }
    }
  });

  it("replays every call of the run", () => {
    for (const run of runs) {
      for (const result of run.after) expect(result.rows).toHaveLength(RUN_STEPS);
    }
  });
});
