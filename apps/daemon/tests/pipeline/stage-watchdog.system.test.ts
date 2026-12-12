// covers: AREA-PLAN — stage watchdog: a silent stage fails visibly, an active stage is never cut short
import { describe, expect, it } from "vitest";
import { StageStalledError, StageWatchdog, stageLabel } from "../../src/pipeline/stage-watchdog.js";
import { repoRoot } from "@ef-harness/test-kit";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("StageWatchdog", () => {
  it("passes the stage result through when the stage finishes inside the window", async () => {
    const watch = new StageWatchdog({ stage: "architecture", stallMs: 500 });
    await expect(watch.guard(sleep(10).then(() => "accepted"))).resolves.toBe("accepted");
  });

  it("passes a stage failure through unchanged, not as a stall", async () => {
    const watch = new StageWatchdog({ stage: "architecture", stallMs: 500 });
    await expect(watch.guard(Promise.reject(new Error("model refused")))).rejects.toThrow("model refused");
  });

  it("fails a silent stage with 'Architecture is taking longer than expected' and a Retry message", async () => {
    const watch = new StageWatchdog({ stage: "architecture", stallMs: 60 });
    const never = new Promise<never>(() => undefined);
    const error = await watch.guard(never).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StageStalledError);
    const stalled = error as StageStalledError;
    expect(stalled.stage).toBe("architecture");
    expect(stalled.stalledMs).toBeGreaterThanOrEqual(60);
    expect(stalled.message).toBe("Architecture is taking longer than expected. Press Retry to run it again.");
  });

  it("keeps a stage alive while it reports progress, even past the window", async () => {
    const watch = new StageWatchdog({ stage: "planning", stallMs: 80 });
    // The stage runs for about 240 ms (three windows) but reports progress every 20 ms.
    const ticker = setInterval(() => watch.touch(), 20);
    try {
      await expect(watch.guard(sleep(240).then(() => "planned"))).resolves.toBe("planned");
    } finally {
      clearInterval(ticker);
    }
  });

  it("does not leave a stall timer behind once the stage has settled", async () => {
    const watch = new StageWatchdog({ stage: "research", stallMs: 40 });
    await watch.guard(Promise.resolve("done"));
    // A late stall would be an unhandled rejection in the test run; waiting past the window proves it cannot fire.
    await sleep(80);
  });

  it("names the stage the person reads", () => {
    expect(stageLabel("architecture")).toBe("Architecture");
    expect(stageLabel("spec_expansion")).toBe("Spec expansion");
    expect(stageLabel("")).toBe("Stage");
  });
});
