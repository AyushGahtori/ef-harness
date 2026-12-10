// covers: AREA-PLUGIN — retiring a stale harnessd: park first, a bounded wait, then terminate only the pid the ready file confirms, and never start a replacement while the old pid runs
import { describe, expect, it } from "vitest";
import { retireStaleDaemon, type RetireDeps } from "../src/server/harnessd/launch.js";

const stale = { pid: 4242, daemonVersion: "0.0.0+old.1" };
const confirmed = { pid: 4242, daemonVersion: "0.0.0+old.1" };

/** Fake process: `running` is true until a park or a terminate stops it, as the real pid would. */
function fakeDaemon(options: { parkStops?: boolean; parkRefused?: boolean; terminateStops?: boolean; ready?: typeof confirmed | null }) {
  const events: string[] = [];
  const logged: string[] = [];
  let running = true;
  const deps: RetireDeps = {
    park: async () => {
      events.push("park");
      if (options.parkRefused) throw new Error("op_id required");
      if (options.parkStops) running = false;
    },
    alive: () => running,
    terminate: () => {
      events.push("terminate");
      if (options.terminateStops !== false) running = false;
    },
    readReady: () => (options.ready === undefined ? confirmed : options.ready),
    sleep: async () => {},
    log: (event) => {
      logged.push(event);
    },
    gracefulMs: 0,
    terminateMs: 0,
  };
  return { deps, events, logged };
}

describe("retireStaleDaemon", () => {
  it("does nothing more than the park when the stale daemon exits gracefully", async () => {
    const fake = fakeDaemon({ parkStops: true });
    await retireStaleDaemon(stale, fake.deps);
    expect(fake.events).toStrictEqual(["park"]);
  });

  it("terminates the stale pid when the park is refused and the pid still runs, then returns so the replacement can start", async () => {
    const fake = fakeDaemon({ parkRefused: true });
    await retireStaleDaemon(stale, fake.deps);
    expect(fake.events).toStrictEqual(["park", "terminate"]);
    expect(fake.logged).toStrictEqual(expect.arrayContaining(["launch.park_failed", "launch.park_timeout", "launch.terminate"]));
  });

  it("throws, and terminates nothing, when the ready file does not name the probed pid and version", async () => {
    const fake = fakeDaemon({ parkRefused: true, ready: { pid: 9999, daemonVersion: "0.0.0+old.1" } });
    await expect(retireStaleDaemon(stale, fake.deps)).rejects.toThrow(/ready file does not confirm that pid and version/);
    expect(fake.events).toStrictEqual(["park"]);
  });

  it("throws when there is no ready file at all, and terminates nothing", async () => {
    const fake = fakeDaemon({ parkRefused: true, ready: null });
    await expect(retireStaleDaemon(stale, fake.deps)).rejects.toThrow(/does not confirm/);
    expect(fake.events).toStrictEqual(["park"]);
  });

  it("throws a clear error and starts nothing when the pid still runs after terminate", async () => {
    const fake = fakeDaemon({ parkRefused: true, terminateStops: false });
    await expect(retireStaleDaemon(stale, fake.deps)).rejects.toThrow(/still running after park and terminate, so no replacement was started/);
    expect(fake.events).toStrictEqual(["park", "terminate"]);
  });
});
