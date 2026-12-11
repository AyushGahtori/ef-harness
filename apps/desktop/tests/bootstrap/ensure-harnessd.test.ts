// covers: AREA-DESKTOP — ensureHarnessd keeps a matching daemon and parks a same-version one on forceRestart
import { describe, expect, it } from "vitest";
import { ensureHarnessd } from "../../src/bootstrap/launch.js";

describe("ensureHarnessd", () => {
  it("keeps a daemon that already matches this app version", async () => {
    const calls: string[] = [];
    const ready = await ensureHarnessd({
      appVersion: "0.0.0",
      timeoutMs: 1_000,
      probe: async () => ({ daemonVersion: "0.0.0", pid: 4 }),
      parkAndExit: async () => {
        calls.push("park");
      },
      waitUntilGone: async () => {
        calls.push("wait");
      },
      spawn: async () => {
        calls.push("spawn");
      },
    });
    expect(ready.pid).toBe(4);
    expect(calls).toEqual([]);
  });

  it("parks a same-version daemon when an update asks for a fresh harnessd", async () => {
    const calls: string[] = [];
    let current: { daemonVersion: string; pid: number } | null = { daemonVersion: "0.0.0", pid: 4 };
    const ready = await ensureHarnessd({
      appVersion: "0.0.0",
      timeoutMs: 1_000,
      forceRestart: true,
      probe: async () => current,
      parkAndExit: async () => {
        calls.push("park");
        current = null;
      },
      waitUntilGone: async (pid) => {
        calls.push(`wait:${String(pid)}`);
      },
      spawn: async () => {
        calls.push("spawn");
        current = { daemonVersion: "0.0.0", pid: 9 };
      },
    });
    expect(calls).toEqual(["park", "wait:4", "spawn"]);
    expect(ready.pid).toBe(9);
  });
});
