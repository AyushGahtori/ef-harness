import { describe, expect, it, vi } from "vitest";
import type { EfPluginConfig } from "../src/server/config.js";
import { isProjectScoped, type HarnessdClient } from "../src/server/harnessd/client.js";
import { BackendUnavailableError, classifyLaunchError, DaemonSupervisor } from "../src/server/harnessd/supervisor.js";
import type { ProjectMap } from "../src/server/project-map.js";
import { EfTurns, type Storage } from "../src/server/turn.js";

let seq = 0;
function makeConfig(overrides: Partial<EfPluginConfig> = {}): EfPluginConfig {
  seq += 1;
  return {
    pipePath: `\\\\.\\pipe\\ef-guardrail-test-${String(seq)}`,
    profileDir: "C:/tmp/ef-guardrail-profile",
    tokenPath: "C:/tmp/ef-guardrail-profile/session.token",
    autoLaunch: true,
    nodePath: "node",
    daemonEntry: "C:/tmp/harnessd-main.js",
    daemonVersion: "0.0.0+test",
    launchTimeoutMs: 1_000,
    bootTimeoutMs: 5_000,
    turnTimeoutMs: 5_000,
    logFile: undefined,
    ...overrides,
  };
}

const quiet = (): void => undefined;

function deferred(): { promise: Promise<void>; resolve(): void; reject(err: Error): void } {
  let resolve = (): void => undefined;
  let reject: (err: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("startup & reconnect guardrails", () => {
  it("classifies 'did not accept a connection in time' as timeout (retryable)", () => {
    const res = classifyLaunchError(new Error("harnessd did not accept a connection in time"), makeConfig());
    expect(res.code).toBe("timeout");
  });

  it("marks project.continue and project.continuationAudit as project-scoped", () => {
    expect(isProjectScoped("project.continue")).toBe(true);
    expect(isProjectScoped("project.continuationAudit")).toBe(true);
  });

  it("waitUntilReady waits for an in-flight startup and resolves when ready", async () => {
    const cfg = makeConfig();
    const gate = deferred();
    let connected = false;
    const supervisor = new DaemonSupervisor({
      resolve: () => cfg,
      isConnected: () => connected,
      launch: async () => {
        await gate.promise;
        connected = true;
      },
      log: quiet,
    });

    // Startup kicked off in background (as plugin init does)
    const bg = supervisor.ensureReady();
    // User sends "hi" immediately while EF Harness is still starting
    const waiter = supervisor.waitUntilReady(5_000, async () => undefined);
    expect(supervisor.snapshot.state).toBe("starting");

    gate.resolve();
    await Promise.all([bg, waiter]);
    expect(supervisor.snapshot.state).toBe("ready");
    expect(connected).toBe(true);
  });

  it("waitUntilReady waits through retrying backoff until daemon comes up", async () => {
    const cfg = makeConfig();
    let clock = 1_000;
    let attempts = 0;
    let connected = false;
    let listening = false;
    const supervisor = new DaemonSupervisor({
      resolve: () => cfg,
      isConnected: () => connected,
      now: () => clock,
      maxAutoAttempts: 3,
      baseBackoffMs: 2_000,
      probeIntervalMs: 100,
      probe: async () => listening,
      launch: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("harnessd did not accept a connection in time");
        connected = true;
      },
      log: quiet,
    });

    // Initial startup fails and enters "retrying"
    await supervisor.ensureReady().catch(() => undefined);
    expect(supervisor.snapshot.state).toBe("retrying");

    let sleeps = 0;
    await supervisor.waitUntilReady(10_000, async (ms) => {
      sleeps += 1;
      clock += ms;
      if (sleeps >= 2) listening = true;
    });

    expect(attempts).toBe(2);
    expect(supervisor.snapshot.state).toBe("ready");
    expect(connected).toBe(true);
    supervisor.dispose();
  });

  it("waitUntilReady triggers one on-demand recovery when supervisor previously hit transient failed state", async () => {
    const cfg = makeConfig();
    let attempts = 0;
    let connected = false;
    const supervisor = new DaemonSupervisor({
      resolve: () => cfg,
      isConnected: () => connected,
      maxAutoAttempts: 1,
      launch: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("harnessd did not accept a connection in time");
        connected = true;
      },
      log: quiet,
    });

    await supervisor.ensureReady().catch(() => undefined);
    expect(supervisor.snapshot.state).toBe("failed");

    // User sends "hi": guardrail triggers recovery instead of failing immediately
    await supervisor.waitUntilReady(5_000, async () => undefined);
    expect(attempts).toBe(2);
    expect(supervisor.snapshot.state).toBe("ready");
    expect(connected).toBe(true);
  });

  it("waitUntilReady fails fast on non-retryable install errors without sleeping", async () => {
    const cfg = makeConfig({ daemonEntry: undefined });
    let sleeps = 0;
    const supervisor = new DaemonSupervisor({
      resolve: () => cfg,
      isConnected: () => false,
      launch: async () => undefined,
      log: quiet,
    });

    await expect(
      supervisor.waitUntilReady(60_000, async () => {
        sleeps += 1;
      }),
    ).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(supervisor.snapshot.code).toBe("missing_entry");
    expect(sleeps).toBe(0);
  });

  it("multi-tab: second tab joining first tab's in-flight launch connects its own client before resolving", async () => {
    const sharedCfg = makeConfig();
    const firstGate = deferred();
    let tab1Connected = false;
    let tab2Connected = false;
    let tab1Launches = 0;
    let tab2Launches = 0;

    const tab1 = new DaemonSupervisor({
      resolve: () => sharedCfg,
      isConnected: () => tab1Connected,
      launch: async () => {
        tab1Launches += 1;
        await firstGate.promise;
        tab1Connected = true;
      },
      log: quiet,
    });
    const tab2 = new DaemonSupervisor({
      resolve: () => sharedCfg,
      isConnected: () => tab2Connected,
      launch: async () => {
        tab2Launches += 1;
        tab2Connected = true;
      },
      log: quiet,
    });

    const p1 = tab1.ensureReady();
    const p2 = tab2.waitUntilReady(5_000, async () => undefined);
    firstGate.resolve();
    await Promise.all([p1, p2]);

    expect(tab1Launches).toBe(1);
    expect(tab2Launches).toBe(1);
    expect(tab1Connected).toBe(true);
    expect(tab2Connected).toBe(true);
    expect(tab2.snapshot.state).toBe("ready");
  });

  it("EfTurns waits for backend readiness BEFORE running projectGate and ensureOpen on an early 'hi'", async () => {
    const order: string[] = [];
    const startupGate = deferred();
    let ready = false;

    const client = {
      call: vi.fn(async (method: string) => {
        order.push(`rpc:${method}`);
        if (!ready) throw new Error("not connected");
        return { reply: "Hello!" };
      }),
    } as unknown as HarnessdClient;
    const projects = {
      workItemFor: () => undefined,
      ensureOpen: vi.fn(async () => {
        order.push("ensureOpen");
        if (!ready) throw new Error("not connected");
      }),
      invalidate: () => undefined,
    } as unknown as ProjectMap;
    const storage: Storage = { get: async () => undefined, set: async () => undefined };

    const turns = new EfTurns(client, projects, storage, quiet);
    turns.waitForBackendReady = async () => {
      order.push("waitForBackendReady:start");
      await startupGate.promise;
      ready = true;
      order.push("waitForBackendReady:done");
    };
    turns.projectGate = async () => {
      order.push(`projectGate:ready=${String(ready)}`);
      return { text: '"todo2" already has the project "todo2". Where should this project go? Answer the card below.' };
    };

    const turnPromise = turns.userText("ses-early", "hi", "op-early");
    // Backend finishes starting 50ms later
    startupGate.resolve();
    const outcome = await turnPromise;

    expect(outcome.text).toContain("already has the project");
    expect(outcome.transient).not.toBe(true);
    expect(order).toEqual([
      "waitForBackendReady:start",
      "waitForBackendReady:done",
      "projectGate:ready=true",
    ]);
  });

  it("dispose() permanently stops retries and onChange emissions even if an in-flight launch fails or ensureReady is called afterward", async () => {
    const cfg = makeConfig();
    const gate = deferred();
    let launches = 0;
    let changesAfterDispose = 0;
    let isDisposed = false;
    const supervisor = new DaemonSupervisor({
      resolve: () => cfg,
      isConnected: () => false,
      launch: async () => {
        launches += 1;
        await gate.promise;
        throw new Error("harnessd client is closed");
      },
      onChange: () => {
        if (isDisposed) changesAfterDispose += 1;
      },
      baseBackoffMs: 10,
      maxAutoAttempts: 5,
      log: quiet,
    });

    const first = supervisor.ensureReady().catch(() => undefined);
    isDisposed = true;
    supervisor.dispose();
    gate.resolve();
    await first;
    // Simulate a late client 'disconnected' event calling ensureReady() after cleanup
    await expect(supervisor.ensureReady()).rejects.toBeInstanceOf(BackendUnavailableError);
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(launches).toBe(1);
    expect(changesAfterDispose).toBe(0);
  });
});
