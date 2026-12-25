import { describe, expect, it } from "vitest";
import { certifySlo6StartupIpc } from "./ports/startup-ipc.js";

// This is not the shipped backend: it listens with its own pipe server. apps/daemon/tests/bootstrap/slo-shipped-backend-start measures that.
describe("SLO 6 — pipe server of packages/ipc with its PowerShell lock: cold start & IPC throughput", () => {
  it("slo-startup-ipc.test.ts meets boot, pipe, and stream SLOs", async () => {
    const result = await certifySlo6StartupIpc();
    expect(result.pass, result.detail.join("; ")).toBe(true);
    expect(result.coldBootMs).toBeLessThan(800);
    expect(result.pipeP99Ms).toBeLessThan(5);
    expect(result.streamThroughputMbps).toBeGreaterThanOrEqual(50);
  }, 60_000);
});