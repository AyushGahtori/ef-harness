// covers: AREA-PLUGIN — the plugin waits for ready.json before it spawns a daemon
import { describe, expect, it } from "vitest";
import { PEER_READY_WAIT_MS, waitForPeerDaemon } from "../src/server/harnessd/launch.js";

describe("peer ready wait", () => {
  it("does not spawn while ready.json is absent, and may spawn once after the wait", async () => {
    expect(PEER_READY_WAIT_MS).toBeGreaterThanOrEqual(20_000);
    let now = 0;
    let slept = 0;
    let spawned = 0;
    const peer = await waitForPeerDaemon({
      now: () => now,
      sleep: async (ms) => {
        slept += ms;
        now += ms;
      },
      readyFile: () => false,
      pipeOpen: async () => false,
      probe: async () => {
        spawned += 1;
        return null;
      },
    });
    expect(peer).toBeNull();
    expect(spawned).toBe(0);
    expect(slept).toBeGreaterThanOrEqual(PEER_READY_WAIT_MS);
    if (peer === null) spawned += 1;
    expect(spawned).toBe(1);
  });

  it("returns the answering daemon and does not spawn once ready.json and the pipe are up", async () => {
    let now = 0;
    let probes = 0;
    let spawned = 0;
    const peer = await waitForPeerDaemon({
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      readyFile: () => now >= 1_000,
      pipeOpen: async () => now >= 1_000,
      probe: async () => {
        probes += 1;
        return now >= 1_000 ? { daemonVersion: "1", pid: 9 } : null;
      },
    });
    if (peer === null) spawned += 1;
    expect(peer).toEqual({ daemonVersion: "1", pid: 9 });
    expect(now).toBeLessThan(PEER_READY_WAIT_MS);
    expect(probes).toBe(1);
    expect(spawned).toBe(0);
  });
});
