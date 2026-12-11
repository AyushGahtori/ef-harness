// covers: AREA-PLUGIN — a failed harnessd supervisor recovers by itself when a matching daemon listens again: it probes at most once per interval and shares one launch between callers
import { describe, expect, it } from "vitest";
import { resolveConfig } from "../src/server/config.js";
import { BackendUnavailableError, DaemonSupervisor, type SupervisorPorts } from "../src/server/harnessd/supervisor.js";
import { repoRoot } from "@ef-harness/test-kit";

let pipeSeq = 0;

/** A supervisor whose first launch fails. `listening` answers the probe; the clock is controlled by the test. */
function harness(options: { listening: () => boolean; probeDelayMs?: number }) {
  pipeSeq += 1;
  const config = resolveConfig(
    {
      profileDir: `C:/ef-recover-${pipeSeq}`,
      pipePath: `\\\\.\\pipe\\ef-recover-${pipeSeq}`,
      daemonEntry: "C:/install/harnessd-main.js",
      daemonVersion: "0.0.0+v2",
      nodePath: "node",
    },
    {},
    [],
  );
  let clock = 1_000;
  let launches = 0;
  let probes = 0;
  let failNextLaunch = true;
  const ports: SupervisorPorts = {
    resolve: () => config,
    launch: async () => {
      launches += 1;
      if (failNextLaunch) {
        failNextLaunch = false;
        throw new Error("harnessd did not become ready within 30000 ms");
      }
    },
    log: () => {},
    now: () => clock,
    isConnected: () => false,
    maxAutoAttempts: 1,
    probeIntervalMs: 2_000,
    probe: async () => {
      probes += 1;
      if (options.probeDelayMs) await new Promise((resolve) => setTimeout(resolve, options.probeDelayMs));
      return options.listening();
    },
  };
  return {
    supervisor: new DaemonSupervisor(ports),
    advance: (ms: number) => {
      clock += ms;
    },
    counts: () => ({ launches, probes }),
  };
}

describe("DaemonSupervisor recovery from a failed launch", () => {
  it("relaunches on the next RPC once a matching daemon is listening, without a manual Retry", async () => {
    const h = harness({ listening: () => true });
    await expect(h.supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(h.supervisor.snapshot.state).toBe("failed");
    await expect(h.supervisor.ensureReady()).resolves.toBeUndefined();
    expect(h.supervisor.snapshot.state).toBe("ready");
    expect(h.counts()).toEqual({ launches: 2, probes: 1 });
  });

  it("keeps refusing while nothing listens, and probes at most once per interval", async () => {
    const h = harness({ listening: () => false });
    await expect(h.supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    await expect(h.supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    await expect(h.supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(h.counts()).toEqual({ launches: 1, probes: 1 });
    expect(h.supervisor.snapshot.state).toBe("failed");
    h.advance(2_000);
    await expect(h.supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(h.counts()).toEqual({ launches: 1, probes: 2 });
  });

  it("shares one probe and one launch between RPCs that arrive during the probe", async () => {
    const h = harness({ listening: () => true, probeDelayMs: 20 });
    await expect(h.supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    await Promise.all([h.supervisor.ensureReady(), h.supervisor.ensureReady(), h.supervisor.ensureReady()]);
    expect(h.supervisor.snapshot.state).toBe("ready");
    expect(h.counts()).toEqual({ launches: 2, probes: 1 });
  });
});
