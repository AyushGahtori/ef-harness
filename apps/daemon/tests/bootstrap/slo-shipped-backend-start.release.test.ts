/** SLO 6 cold start, measured on what ships (packages/test-kit/src/shipped-start.ts). */
import { describe, expect, it } from "vitest";
import { measureShippedStart } from "@ef-harness/test-kit";

describe("SLO 6 — start of the shipped backend bundle", () => {
  it("answers within 800 ms, warm, median of 7 starts", async () => {
    const { medianMs, times, phases } = await measureShippedStart();
    console.log(`shipped backend start, warm: median ${String(medianMs)} ms of ${times.join(", ")}`);
    console.log(phases);
    expect(medianMs).toBeLessThan(800);
  }, 180_000);
});
