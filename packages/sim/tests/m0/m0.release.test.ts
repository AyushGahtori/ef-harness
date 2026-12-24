// covers: AREA-TOOLING — M0 full sweep (500 memory + 10 on-disk crash runs), 10-run in-process sweep, and the wall-clock performance budgets
import { describe, expect, it } from "vitest";
import { measureM0Performance } from "../../src/m0/perf.js";
import { runSweep } from "../../src/m0/sweep.js";

// Moved from m0.system.test.ts: about 510 runs at 0.4-0.6 s each cannot fit the 30 s system budget.
// The system file keeps a small sweep with the same assertions. The perf budgets are wall-clock and belong to the release gate.

describe("M0 parallel sweep (child processes)", () => {
  it("passes 500 memory runs and 10 on-disk crash runs", async () => {
    const report = await runSweep({ memoryRuns: 500, diskRuns: 10, memorySeedStart: 50_000, diskSeedStart: 80_000 });
    // A failure names its broken rules: without them a failing computer tells nothing.
    expect(report.failed, JSON.stringify(report.violations.slice(0, 3))).toBe(0);
    expect(report.passed).toBe(510);
    expect(report.lostWork).toBe(0);
    expect(report.duplicatedWork).toBe(0);
    expect(report.doubleSpent).toBe(0);
    expect(report.drift).toBe(0);
  });
});

describe("M0 in-process sweep (release)", () => {
  it("passes 10 memory runs in-process", async () => {
    const started = Date.now();
    const report = await runSweep({
      memoryRuns: 10,
      diskRuns: 0,
      memorySeedStart: 50_000,
      diskSeedStart: 80_000,
    });
    const elapsed = Date.now() - started;
    // A failure names its broken rules: without them a failing computer tells nothing.
    expect(report.failed, JSON.stringify(report.violations.slice(0, 3))).toBe(0);
    expect(report.passed).toBe(10);
    expect(report.lostWork).toBe(0);
    expect(report.duplicatedWork).toBe(0);
    expect(report.doubleSpent).toBe(0);
    expect(report.drift).toBe(0);
    expect(elapsed).toBeLessThan(15_000);
  });
});

describe("performance and certification helpers", () => {
  it("keeps 50-writer p99 under 50 ms and the board query under 10 ms", () => {
    const perf = measureM0Performance();
    expect(perf.writeSamples).toBe(50);
    expect(perf.tasks).toBe(500);
    expect(perf.requirements).toBe(5_000);
    expect(perf.writeP99Ms).toBeLessThan(50);
    expect(perf.boardQueryMs).toBeLessThan(10);
  });
});
