import { beforeEach, describe, expect, it } from "vitest";
import { useTestClock, type TestClock } from "@ef-harness/test-kit/clock.js";
import type { BackendState } from "../src/rpc.js";
import type { EfPluginConfig } from "../src/server/config.js";
import { BackendUnavailableError, classifyLaunchError, DaemonSupervisor } from "../src/server/harnessd/supervisor.js";

/**
 * The launch supervisor (P0.3.3). The launch itself is a named double here: `launch` stands in for
 * `ensureHarnessd` + pipe attach, which would start a real harnessd. The real launch path is exercised by the live
 * suites (`test/pipe-client.live.test.ts`, `test/continuity.live.test.ts`) when a built daemon is present.
 */

let pipeSeq = 0;
const config = (overrides: Partial<EfPluginConfig> = {}): EfPluginConfig => {
  pipeSeq += 1;
  return {
    pipePath: `\\\\.\\pipe\\efharness-test-${String(pipeSeq)}`,
    profileDir: "C:/tmp/ef-profile",
    tokenPath: "C:/tmp/ef-profile/session.token",
    autoLaunch: true,
    nodePath: "node",
    daemonEntry: "C:/tmp/harnessd-main.js",
    daemonVersion: "0.0.0+test",
    launchTimeoutMs: 100,
    turnTimeoutMs: 1_000,
    logFile: undefined,
    ...overrides,
  };
};

/** A config that stays the same across calls, as resolveConfig does for one profile. */
const stable = (overrides: Partial<EfPluginConfig> = {}): (() => EfPluginConfig) => {
  const fixed = config(overrides);
  return () => fixed;
};

const quiet = (): void => undefined;

function deferred(): { promise: Promise<void>; resolve(): void; reject(error: Error): void } {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let clock: TestClock;
beforeEach(() => {
  clock = useTestClock();
});

/** Advances the fake clock in 5 ms steps until the predicate holds: the supervisor's own timers run on that clock. */
async function until(predicate: () => boolean): Promise<void> {
  for (let step = 0; !predicate(); step += 1) {
    if (step > 400) throw new Error("condition not reached in time");
    await clock.advance(5);
  }
}

describe("classifyLaunchError", () => {
  const base = config();
  it("maps the launch messages to the codes the banner explains", () => {
    expect(classifyLaunchError(new Error("harnessd did not become ready within 30000 ms"), base).code).toBe("timeout");
    expect(classifyLaunchError(new Error("listen EADDRINUSE: address already in use \\\\.\\pipe\\x"), base).code).toBe("port_busy");
    expect(classifyLaunchError(new Error("spawn node ENOENT"), base).code).toBe("missing_node");
    expect(classifyLaunchError(new Error("harnessd launcher timed out after 25s"), base).code).toBe("spawn_failed");
    expect(classifyLaunchError(new Error("something odd"), base).code).toBe("unknown");
  });

  it("says in plain words that a newer EF wrote the data, and does not retry", () => {
    const refused = "harnessd failed to start: This data was made by a newer EF. Update this copy. Nothing was changed. (global.db user_version 99 is outside the supported range 1..5)";
    expect(classifyLaunchError(new Error(refused), base)).toEqual({ code: "newer_data", reason: "This data was written by a newer EF. Nothing was changed. Update EF." });
  });

  it("names a missing harnessd entry before anything else", () => {
    const missing = classifyLaunchError(new Error("anything"), config({ daemonEntry: undefined }));
    expect(missing.code).toBe("missing_entry");
    expect(missing.reason).toContain("harnessd-main.js");
  });

  it("never asks the owner of an installed app to install Node, and names antivirus", () => {
    const bundled = "C:/Users/x/AppData/Local/Programs/app/resources/harnessd/node.exe";
    const missing = classifyLaunchError(new Error(`spawn ${bundled} ENOENT`), config({ nodePath: bundled }));
    expect(missing.code).toBe("missing_entry");
    expect(missing.reason).toMatch(/antivirus/i);
    expect(missing.reason).not.toContain("Install Node.js");
  });

  it("says that antivirus or a Windows rule blocked the start", () => {
    const blocked = classifyLaunchError(new Error("Start-Process : This command cannot be run due to the error: Operation did not complete successfully because the file contains a virus"), base);
    expect(blocked.code).toBe("spawn_failed");
    expect(blocked.reason).toMatch(/^Antivirus or a Windows rule is blocking/);
  });

  it("says a full disk in plain words when the backend cannot start", () => {
    expect(classifyLaunchError(new Error("harnessd failed to start: ENOSPC: no space left on device, write"), base).reason).toMatch(/^The disk is full/);
  });

  it("says which node path was missing, in plain words", () => {
    expect(classifyLaunchError(new Error("spawn C:/x/node.exe ENOENT"), config({ nodePath: "C:/x/node.exe" })).reason).toContain("C:/x/node.exe");
  });
});

describe("DaemonSupervisor", () => {
  it("starts one launch for two Retry clicks in flight, and both calls settle with the same outcome", async () => {
    let launches = 0;
    const gate = deferred();
    const supervisor = new DaemonSupervisor({
      resolve: stable(),
      isConnected: () => false,
      launch: async () => {
        launches += 1;
        await gate.promise;
      },
      log: quiet,
    });
    const first = supervisor.retry();
    const second = supervisor.retry();
    await until(() => supervisor.snapshot.state === "starting");
    gate.resolve();
    const [a, b] = await Promise.all([first, second]);
    expect(launches).toBe(1);
    expect(a.state).toBe("ready");
    expect(b.state).toBe("ready");
  });

  it("shares an in-flight launch across supervisors on the same pipe (two windows, one sidecar)", async () => {
    const pipe = config();
    let launches = 0;
    const gate = deferred();
    const launch = async () => {
      launches += 1;
      await gate.promise;
    };
    const one = new DaemonSupervisor({ resolve: () => pipe, isConnected: () => false, launch, log: quiet });
    const two = new DaemonSupervisor({ resolve: () => pipe, isConnected: () => false, launch, log: quiet });
    const pending = Promise.all([one.ensureReady(), two.ensureReady(), one.retry()]);
    gate.resolve();
    await pending;
    expect(launches).toBe(1);
  });

  it("retries automatically with backoff, counts attempts, and stops after the automatic limit", async () => {
    let launches = 0;
    const states: BackendState[] = [];
    const supervisor = new DaemonSupervisor({
      resolve: stable(),
      isConnected: () => false,
      launch: async () => {
        launches += 1;
        throw new Error("harnessd did not become ready within 100 ms");
      },
      log: quiet,
      onChange: (state) => states.push(state),
      maxAutoAttempts: 3,
      baseBackoffMs: 5,
      maxBackoffMs: 10,
    });
    await supervisor.ensureReady().catch(() => undefined);
    await until(() => supervisor.snapshot.state === "failed");
    expect(launches).toBe(3);
    expect(supervisor.snapshot).toMatchObject({ state: "failed", attempt: 3, code: "timeout", autoRetry: false, nextRetryAt: null });
    expect(states.some((state) => state.state === "retrying" && state.nextRetryAt !== null)).toBe(true);
    const attemptsSeen = states.map((state) => state.attempt);
    expect(Math.max(...attemptsSeen)).toBe(3);
    await clock.advance(40);
    expect(launches).toBe(3);
  });

  it("does not spawn while waiting out a backoff or after giving up; gate calls fail fast", async () => {
    let launches = 0;
    const supervisor = new DaemonSupervisor({
      resolve: stable(),
      isConnected: () => false,
      launch: async () => {
        launches += 1;
        throw new Error("harnessd did not become ready within 100 ms");
      },
      log: quiet,
      maxAutoAttempts: 2,
      baseBackoffMs: 60_000,
    });
    await supervisor.ensureReady().catch(() => undefined);
    await until(() => supervisor.snapshot.state === "retrying");
    await expect(supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(launches).toBe(1);
    supervisor.dispose();
  });

  it("refuses to auto-retry a missing node and reports it, with no launch attempt", async () => {
    let launches = 0;
    const supervisor = new DaemonSupervisor({
      resolve: () => config({ nodePath: "C:/definitely/missing/node.exe" }),
      isConnected: () => false,
      launch: async () => {
        launches += 1;
      },
      log: quiet,
    });
    await expect(supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(supervisor.snapshot).toMatchObject({ state: "failed", code: "missing_node", autoRetry: false });
    expect(supervisor.snapshot.reason).toContain("C:/definitely/missing/node.exe");
    await clock.advance(20);
    expect(launches).toBe(0);
  });

  it("refuses to auto-retry a missing harnessd entry; a manual Retry re-reads the config and recovers", async () => {
    const install = { entry: undefined as string | undefined };
    let launches = 0;
    const supervisor = new DaemonSupervisor({
      resolve: () => config({ daemonEntry: install.entry }),
      isConnected: () => false,
      launch: async () => {
        launches += 1;
      },
      log: quiet,
    });
    await supervisor.ensureReady().catch(() => undefined);
    expect(supervisor.snapshot).toMatchObject({ state: "failed", code: "missing_entry", autoRetry: false });
    expect(launches).toBe(0);
    install.entry = "C:/tmp/harnessd-main.js";
    const after = await supervisor.retry();
    expect(after.state).toBe("ready");
    expect(launches).toBe(1);
  });

  it("launches again when a ready backend's pipe has dropped", async () => {
    let connected = true;
    let launches = 0;
    const supervisor = new DaemonSupervisor({
      resolve: stable(),
      isConnected: () => connected,
      launch: async () => {
        launches += 1;
      },
      log: quiet,
    });
    await supervisor.ensureReady();
    expect(launches).toBe(1);
    await supervisor.ensureReady();
    expect(launches).toBe(1);
    connected = false;
    await supervisor.ensureReady();
    expect(launches).toBe(2);
    expect(supervisor.snapshot.state).toBe("ready");
  });

  it("a manual Retry after the automatic attempts ran out starts again and counts on", async () => {
    let fail = true;
    const supervisor = new DaemonSupervisor({
      resolve: stable(),
      isConnected: () => false,
      launch: async () => {
        if (fail) throw new Error("harnessd did not become ready within 100 ms");
      },
      log: quiet,
      maxAutoAttempts: 1,
      baseBackoffMs: 5,
    });
    await supervisor.ensureReady().catch(() => undefined);
    expect(supervisor.snapshot).toMatchObject({ state: "failed", attempt: 1, autoRetry: false });
    fail = false;
    const recovered = await supervisor.retry();
    expect(recovered).toMatchObject({ state: "ready", attempt: 2, reason: null });
  });
});
