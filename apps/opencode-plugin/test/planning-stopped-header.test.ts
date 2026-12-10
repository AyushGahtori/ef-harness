import { describe, expect, it, vi } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { DiscoveryFlow } from "../src/server/discovery-controls.js";
import { createRpcHandlers, headerPhase, planRejectedIn, type RpcHandlerPorts } from "../src/server/rpc-handlers.js";

// B4.4 (BUG-015): the header says Planning stopped from the saved plan, so it survives a restart. It never says Discovering after a failure.

const noopLog = () => undefined;

/** A header whose project reads as `phase`, with the saved plan answered by `snapshot`. */
function headerWith(phase: string, snapshot: unknown, planningStopped?: () => boolean) {
  const calls: string[] = [];
  const client = {
    connected: true,
    sequence: 1,
    projectScope: null,
    call: vi.fn(async (method: string) => {
      calls.push(method);
      // The saved-plan read is `plan.get` (B8.3): it answers the plan section alone.
      if (method === "plan.get") return { plan: (snapshot as { sections?: { plan?: unknown } }).sections?.plan };
      if (method === "budget.status") return { spentMicroUsd: 0 };
      return {};
    }),
    on: vi.fn(),
    off: vi.fn(),
    registerHost: vi.fn(),
  } as unknown as HarnessdClient;
  const ports = {
    client,
    projects: { projectId: "p1", project: { title: "App", phase }, sessionIDs: new Set<string>(), lookup: async () => undefined },
    log: noopLog,
    directory: "C:/work/app",
    ensureProject: async () => ({}),
    backend: () => ({ state: "ready", attempt: 1, maxAutoAttempts: 3, reason: null, code: null, nextRetryAt: null, autoRetry: true }),
    planningStopped,
    discovery: new DiscoveryFlow({ client, log: noopLog }),
  } as unknown as RpcHandlerPorts;
  return { handlers: createRpcHandlers(ports), calls };
}

const rejectedPlan = { sections: { plan: { status: "rejected", stage: "architecture" } } };
const idlePlan = { sections: { plan: { status: "idle" } } };

describe("the header after planning failed", () => {
  it("reads Planning stopped after a restart when the saved plan was rejected, with no live failure event", async () => {
    const { handlers, calls } = headerWith("discovering", rejectedPlan);

    const status = await handlers.status();

    expect(status.phase).toBe("planning_stopped");
    expect(calls).toContain("plan.get");
    expect(calls).not.toContain("snapshot.get");
  });

  it("reads Discovering when the saved plan is not rejected", async () => {
    const { handlers } = headerWith("discovering", idlePlan);
    expect((await handlers.status()).phase).toBe("discovering");
  });

  it("reads Planning stopped for a project phase stopped, whatever the saved plan says", async () => {
    const { handlers } = headerWith("stopped", idlePlan);
    expect((await handlers.status()).phase).toBe("planning_stopped");
  });

  it("never shows Discovering after a live failure, even with the discovery phase reported", () => {
    expect(headerPhase("discovering", true)).toBe("planning_stopped");
    expect(headerPhase("discovery", true)).toBe("planning_stopped");
    expect(headerPhase("building", true)).toBe("building");
  });
});

describe("planRejectedIn", () => {
  it("reads the plan section's status, and is false for a missing or other status", () => {
    expect(planRejectedIn(rejectedPlan)).toBe(true);
    expect(planRejectedIn(idlePlan)).toBe(false);
    expect(planRejectedIn({})).toBe(false);
    expect(planRejectedIn(null)).toBe(false);
  });
});
