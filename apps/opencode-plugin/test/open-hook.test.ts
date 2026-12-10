import { describe, expect, it } from "vitest";
import { OpenHook } from "../src/server/open-hook.js";

/**
 * The window's opening work (MUST 6): reopening while the daemon is still starting. A session event that arrives before the
 * daemon connects does nothing, and the next session event runs the work, once.
 */

function harness(initiallyConnected: boolean, failure?: Error) {
  const state = { connected: initiallyConnected };
  const worked: string[] = [];
  const hook = new OpenHook(
    () => state.connected,
    async (sessionID) => {
      worked.push(sessionID);
      if (failure) throw failure;
    },
  );
  return { state, worked, hook };
}

describe("reopen while the daemon is starting (MUST 6)", () => {
  it("a session event during a daemon start does nothing, and the next session event runs the work", async () => {
    const { state, worked, hook } = harness(false);
    expect(await hook.run("s1")).toBe(false);
    expect(worked).toEqual([]);

    state.connected = true;
    expect(await hook.run("s2")).toBe(true);
    expect(worked).toEqual(["s2"]);
  });

  it("a finished run is not repeated by later session events", async () => {
    const { worked, hook } = harness(true);
    expect(await hook.run("s1")).toBe(true);
    expect(await hook.run("s1")).toBe(false);
    expect(await hook.run("s2")).toBe(false);
    expect(worked).toEqual(["s1"]);
  });

  it("failed work is not retried by the next session: the failure is reported by the work itself", async () => {
    const { worked, hook } = harness(true, new Error("starter failed"));
    await expect(hook.run("s1")).rejects.toThrow("starter failed");
    expect(await hook.run("s2")).toBe(false);
    expect(worked).toEqual(["s1"]);
  });
});
