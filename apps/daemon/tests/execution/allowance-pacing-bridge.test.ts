// covers: AREA-EXEC — allowance pacing throttles scheduler admissions on 429
import { ThreePoolCapacityScheduler } from "@ef-harness/governor/capacity-pools/scheduler.js";
import { describe, expect, it } from "vitest";
import { DaemonAllowancePacingBridge } from "../../src/execution/allowance-pacing-bridge.js";

describe("AllowancePacingController bridge", () => {
  it("throttles and gates ThreePoolCapacityScheduler admissions when AllowancePacingController sees exhausted usage/429 headers", async () => {
    const nowMs = 1_700_000_000_000;
    const bridge = new DaemonAllowancePacingBridge("proj-pacing", () => null, () => nowMs);
    const governor = await ThreePoolCapacityScheduler.create({
      totalRamGb: 16,
      dagDisjointWidth: 4,
    });

    const initial = await bridge.gateSchedulerAdmission({
      governor,
      connectionId: "conn-openai",
      provider: "openai",
      modelId: "gpt-4o",
      taskId: "task-1",
    });
    expect(initial.allowed).toBe(true);
    expect(governor.thinkingCap()).toBeGreaterThan(0);

    await bridge.observeProviderResponse({
      connectionId: "conn-openai",
      provider: "openai",
      modelId: "gpt-4o",
      status: 429,
      headers: {
        "retry-after": "30",
        "x-ratelimit-limit-requests": "100",
        "x-ratelimit-remaining-requests": "0",
      },
    });

    const throttled = await bridge.gateSchedulerAdmission({
      governor,
      connectionId: "conn-openai",
      provider: "openai",
      modelId: "gpt-4o",
      taskId: "task-2",
    });
    expect(throttled.allowed).toBe(false);
    expect(governor.thinkingCap()).toBe(0);
  });
});