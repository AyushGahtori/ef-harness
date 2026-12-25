// A build reserves money with the shared broker before each task. The live daemon never sets a pool for a connection,
// so an unset pool must not refuse the reservation: it used to, and every task of every build was put on hold.
import { afterEach, describe, expect, it } from "vitest";
import type { broker as portabilityBroker } from "@ef-harness/portability";
import { describeActivity } from "../../../../packages/shared-contracts/src/activity-text.js";
import { bootInProcess, type InProcess } from "./in-process.js";

let daemon: InProcess | null = null;
afterEach(async () => {
  await daemon?.stop();
  daemon = null;
});

describe("starting a task in a build", () => {
  it("is not refused by the daemon's own spending broker", async () => {
    daemon = await bootInProcess();
    const broker = (daemon.raw as unknown as { multiProjectBroker: portabilityBroker.GlobalMultiProjectBroker }).multiProjectBroker;
    const grant = broker.requestBudgetGrant({
      grantId: "grant-1",
      projectId: "proj-1",
      connectionId: "conn-openai",
      currency: "micro_usd",
      requestedAmount: 100_000,
      nowMs: 1_000,
    });
    expect(grant.grantedAmount).toBe(100_000);
  });

  it("says why a task is on hold, and stays quiet about an ordinary queue", () => {
    const held = describeActivity("build.task_debug", { taskId: "T1", reason: "global_daily_spend_cap_exceeded" });
    expect(held?.text).toBe("A build step is on hold: today's spending limit is reached.");
    expect(describeActivity("build.task_debug", { taskId: "T1", reason: "queued_for_agent_slot" })).toBeNull();
    expect(describeActivity("build.task_debug", { taskId: "T1", reason: "dependency_pool_miss" })).toBeNull();
    // A payload with no reason at all (the task's list of checks) is not a hold.
    expect(describeActivity("build.task_debug", { taskId: "T1", acceptanceChecks: [], skipped: [] })).toBeNull();
  });
});
