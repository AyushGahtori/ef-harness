import { describe, expect, it } from "vitest";
import { measureShippedStart } from "@ef-harness/test-kit";
import { certifySlo6StartupIpc } from "./ports/startup-ipc.js";

describe("SLO 6 — start of the shipped backend, and the pipe of packages/ipc", () => {
  it("slo-startup-ipc.test.ts meets boot, pipe, and stream SLOs", async () => {
    const result = await certifySlo6StartupIpc(async () => (await measureShippedStart()).medianMs);
    expect(result.pass, result.detail.join("; ")).toBe(true);
    expect(result.coldBootMs).toBeLessThan(800);
    expect(result.pipeP99Ms).toBeLessThan(5);
    expect(result.streamThroughputMbps).toBeGreaterThanOrEqual(50);
  }, 180_000);
});
