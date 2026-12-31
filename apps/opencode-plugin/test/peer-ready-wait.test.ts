// covers: AREA-PLUGIN — the plugin waits for a daemon someone else is starting, and only then
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { BOOT_SILENCE_MS, PEER_READY_WAIT_MS, STALE_READY_WAIT_MS, bootProgressing, readyFilePresent, waitForPeerDaemon } from "../src/server/harnessd/launch.js";
import { daemonStarting } from "../src/server/harnessd/spawn-guard.js";

describe("peer ready wait", () => {
  /** Runs the wait on a fake clock and says how long it took. */
  const wait = async (deps: { readyFile: () => boolean; starting: () => boolean; pipeOpen?: () => Promise<boolean> }) => {
    let now = 0;
    const peer = await waitForPeerDaemon({
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      pipeOpen: async () => false,
      probe: async () => null,
      ...deps,
    });
    return { peer, ms: now };
  };

  it("starts a daemon at once when nobody else is starting one", async () => {
    expect(await wait({ readyFile: () => false, starting: () => false })).toEqual({ peer: null, ms: 0 });
  });

  it("waits the full time for a daemon someone else is starting, then lets the caller go on", async () => {
    expect(PEER_READY_WAIT_MS).toBeGreaterThanOrEqual(20_000);
    expect(await wait({ readyFile: () => false, starting: () => true })).toEqual({ peer: null, ms: PEER_READY_WAIT_MS });
  });

  it("gives up after a short while on a ready file a crash left: its pid reused, or the file garbled", async () => {
    const profile = tempDir("ef-ready-stale");
    fs.writeFileSync(path.join(profile, "harnessd.ready.json"), "\0\0\0\0");
    expect(await wait({ readyFile: () => readyFilePresent(profile), starting: () => false })).toEqual({ peer: null, ms: STALE_READY_WAIT_MS });
  });

  it("starts no second daemon while the pipe is taken and will not answer", async () => {
    await expect(wait({ readyFile: () => true, starting: () => false, pipeOpen: async () => true })).rejects.toThrow("no second daemon was started");
  });

  it("counts a held lock as a daemon on its way, and a dead or old one as nothing", () => {
    const profile = tempDir("ef-locks");
    const starting = (alive: boolean, now = 10_000) => daemonStarting(profile, { maxAgeMs: 60_000, now, alive: () => alive });
    expect(starting(true)).toBe(false);
    fs.writeFileSync(path.join(profile, "harnessd-spawn.lock"), JSON.stringify({ pid: 4321, ts: 9_000 }));
    expect(starting(true)).toBe(true);
    expect(starting(false)).toBe(false);
    expect(starting(true, 10_000_000)).toBe(false);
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
      starting: () => true,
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

  it("ignores a ready.json left by a daemon that was killed, so a new one is started", async () => {
    const profile = tempDir("ef-ready");
    expect(readyFilePresent(profile)).toBe(false);
    fs.writeFileSync(path.join(profile, "harnessd.ready.json"), JSON.stringify({ pid: 4321, daemonVersion: "1" }));
    expect(readyFilePresent(profile, () => true)).toBe(true);
    expect(readyFilePresent(profile, () => false)).toBe(false);

    let now = 0;
    const peer = await waitForPeerDaemon({
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      readyFile: () => readyFilePresent(profile, () => false),
      starting: () => false,
      pipeOpen: async () => false,
      probe: async () => null,
    });
    expect(peer).toBeNull();
  });

  /** A daemon that answers at `readyAt`, or never. */
  const slow = async (readyAt: number, progressing: (now: number) => boolean, held = true) => {
    let now = 0;
    const peer = await waitForPeerDaemon({
      now: () => now,
      sleep: async (ms) => {
        now += ms;
      },
      readyFile: () => held,
      starting: () => true,
      pipeOpen: async () => held,
      probe: async () => (now >= readyAt ? { daemonVersion: "1", pid: 9 } : null),
      progressing: () => progressing(now),
      boundMs: 90_000,
    });
    return { peer, ms: now };
  };

  it("keeps waiting past 20 s for a start that keeps reporting", async () => {
    expect(await slow(23_500, () => true)).toEqual({ peer: { daemonVersion: "1", pid: 9 }, ms: 23_600 });
  });

  it("fails a start that went silent, and one still moving at the boot bound", async () => {
    await expect(slow(Number.POSITIVE_INFINITY, () => false)).rejects.toThrow("within 20s");
    await expect(slow(Number.POSITIVE_INFINITY, (now) => now < 40_000)).rejects.toThrow("within 40s");
    await expect(slow(Number.POSITIVE_INFINITY, () => true)).rejects.toThrow("within 90s");
    await expect(slow(Number.POSITIVE_INFINITY, () => true, false)).rejects.toThrow("still starting after 90s");
  });

  it("reads progress from the start record: fresh and alive only", () => {
    const profile = tempDir("ef-boot");
    expect(bootProgressing(profile, 1_000, () => true)).toBe(false);
    fs.writeFileSync(path.join(profile, "harnessd-boot.json"), JSON.stringify({ pid: 4321, phase: "open_databases", at: 1_000 }));
    expect(bootProgressing(profile, 2_000, () => true)).toBe(true);
    expect(bootProgressing(profile, 2_000, () => false)).toBe(false);
    expect(bootProgressing(profile, 1_000 + BOOT_SILENCE_MS, () => true)).toBe(false);
  });
});
