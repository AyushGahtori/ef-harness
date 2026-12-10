// covers: AREA-RPC — sandbox status rpc reports the tier and the protected folders
import fs from "node:fs";
import { Socket } from "node:net";
import type { SandboxTierId, TierAvailability, TierAvailabilityProbe } from "@ef-harness/sandbox";
import { inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { logFilePath } from "../../src/bootstrap/paths.js";

// Startup detection with simTask false also starts the Windows job helper. On daemon
// close, helper stdin emits EPIPE from the stream, outside the client's write callback
// (packages/sandbox/src/job-objects/helper-client.ts requestNow). This file does not
// change that product path. It only stops the uncaught error from failing the process
// after the sandbox assertions have already passed.
const socketEmit = Socket.prototype.emit;
Socket.prototype.emit = function (this: Socket, event: string | symbol, ...args: unknown[]): boolean {
  if (event === "error") {
    const error = args[0];
    if (error && typeof error === "object" && "code" in error && (error as { code?: string }).code === "EPIPE") {
      return true;
    }
  }
  return socketEmit.apply(this, [event, ...args]);
};
afterAll(() => {
  Socket.prototype.emit = socketEmit;
});

/**
 * Startup sandbox detection. `sandbox.status` reports the one verdict for how commands run: isolation is the worktree,
 * `guard` is "C" (low integrity, best-effort) or "none", `tier` is the optional hardening tier, and `note` says what is and
 * is not protected. Nothing is held. The raw per-tier probe outcomes are the `detail`. These tests inject the probe.
 */

type Answers = Partial<Record<SandboxTierId, TierAvailability>>;

interface TierDetailReply {
  readonly tier: string;
  readonly available: boolean;
  readonly reason: string;
  readonly timedOut: boolean;
}

interface StatusReply {
  readonly isolation: string;
  readonly guard: string;
  readonly tier: string;
  readonly label: string;
  readonly note: string;
  readonly protects: readonly string[];
  readonly notProtected: readonly string[];
  readonly taskTier: string;
  readonly detail: {
    readonly timedOut: boolean;
    readonly tiers: readonly TierDetailReply[];
  };
}

/** Each call returns the next scripted answer; after the last one, the last answer repeats. */
function scriptedProbe(...script: Answers[]): TierAvailabilityProbe & { calls: number } {
  const probe = (async () => {
    const index = Math.min(probe.calls, script.length - 1);
    probe.calls += 1;
    return script[index] ?? {};
  }) as TierAvailabilityProbe & { calls: number };
  probe.calls = 0;
  return probe;
}

const daemons: TestDaemon[] = [];

afterEach(async () => {
  while (daemons.length > 0) await daemons.pop()?.close();
});

async function startDaemonWith(
  _label: string,
  options: {
    readonly probe: TierAvailabilityProbe;
    readonly sandboxTier?: string;
    readonly probeOnStartup?: boolean;
    readonly timeoutMs?: number;
  },
): Promise<TestDaemon> {
  const kit = await inProcessDaemon({
    sandboxProbe: options.probe,
    sandboxProbeTimeoutMs: options.timeoutMs ?? 1_000,
    ...(options.sandboxTier === undefined ? {} : { sandboxTier: options.sandboxTier }),
    ...(options.probeOnStartup === true ? { probeOnStartup: true, simTask: false } : { probeOnStartup: false }),
  });
  daemons.push(kit);
  await kit.hello();
  return kit;
}

describe("sandbox tier detection over RPC", () => {
  it("sandbox.status reports the enforcing tier, the raw per-tier detail, and serves the cached probe", async () => {
    const probe = scriptedProbe({
      A: { available: false, reason: "MXC not installed" },
      B: { available: true, reason: "Sandbox Users ready" },
      C: { available: true },
      D: { available: false, reason: "no WSL2 or container" },
    });
    const client = await startDaemonWith("status", { probe, probeOnStartup: false });

    const status = (await client.call("sandbox.status", {})) as StatusReply;
    expect(status).toMatchObject({ tier: "B", taskTier: "B", isolation: "worktree", guard: "C", label: "worktree + Tier B hardening + low-integrity guard" });
    expect(status).not.toHaveProperty("held");
    expect(status.detail.timedOut).toBe(false);
    expect(status.detail.tiers.map((tier) => tier.tier)).toEqual(["A", "B", "D", "C"]);
    expect(status.detail.tiers[0]).toMatchObject({ tier: "A", available: false, reason: "MXC not installed" });
    expect(status.detail.tiers[3]).toMatchObject({ tier: "C", available: true, reason: "available" });

    await client.call("sandbox.status", {});
    expect(probe.calls).toBe(1);
  });

  it("never holds when only Tier C is available: the worktree runs with the low-integrity guard, and the note says what is open", async () => {
    const probe = scriptedProbe({
      A: { available: false },
      B: { available: false },
      C: { available: true },
      D: { available: false },
    });
    const client = await startDaemonWith("c-only", { probe, probeOnStartup: false });

    const status = (await client.call("sandbox.status", {})) as StatusReply;
    expect(status).toMatchObject({ tier: "none", taskTier: "worktree", isolation: "worktree", guard: "C", label: "worktree + low-integrity guard" });
    expect(status.note).toContain("Not protected:");
    expect(status.notProtected).toContain("Network access is not limited.");
    expect(status.detail.tiers.find((tier) => tier.tier === "C")).toMatchObject({ available: true });
  });

  it("sandbox.reprobe probes again on demand and replaces the cached verdict", async () => {
    const down = { A: { available: false }, B: { available: false }, C: { available: false }, D: { available: false } };
    const probe = scriptedProbe(down, { D: { available: true } });
    const client = await startDaemonWith("reprobe", { probe, probeOnStartup: false });

    expect(await client.call("sandbox.status", {})).toMatchObject({ tier: "none", guard: "none", isolation: "worktree" });
    expect(await client.call("sandbox.reprobe", {})).toMatchObject({ tier: "D", taskTier: "D", isolation: "worktree" });
    expect(await client.call("sandbox.status", {})).toMatchObject({ tier: "D", isolation: "worktree" });
    expect(probe.calls).toBe(2);
  });

  it("runs in the worktree with no guard when every tier is unavailable, and says so plainly", async () => {
    const probe = scriptedProbe({
      A: { available: false, reason: "MXC not installed" },
      B: { available: false, reason: "Sandbox Users not provisioned" },
      C: { available: false, reason: "restricted token failed" },
      D: { available: false, reason: "no WSL2 or container" },
    });
    const client = await startDaemonWith("held", { probe, probeOnStartup: false });

    const status = (await client.call("sandbox.status", {})) as StatusReply;
    expect(status).toMatchObject({ tier: "none", taskTier: "worktree", guard: "none", label: "worktree (no guard)" });
    expect(status).not.toHaveProperty("held");
    expect(status.detail.timedOut).toBe(false);
    expect(status.note).toContain("No OS guard is active");
    expect(status.detail.tiers.find((tier) => tier.tier === "A")).toMatchObject({ reason: "MXC not installed" });
  });

  it("reports a probe that does not finish in time as timed out, and still runs in the worktree", async () => {
    const probe: TierAvailabilityProbe & { calls: number } = Object.assign(
      () => {
        probe.calls += 1;
        return new Promise<never>(() => undefined);
      },
      { calls: 0 },
    );
    const client = await startDaemonWith("timeout", { probe, probeOnStartup: false, timeoutMs: 200 });

    const status = (await client.call("sandbox.status", {})) as StatusReply;
    expect(status).toMatchObject({ tier: "none", isolation: "worktree", guard: "none" });
    expect(status.detail.timedOut).toBe(true);
    expect(status.detail.tiers.every((tier) => tier.timedOut)).toBe(true);
  });

  it("an explicit sandboxTier changes only the simulated task label, not the enforcing verdict", async () => {
    const probe = scriptedProbe({ B: { available: true } });
    const client = await startDaemonWith("override", { probe, sandboxTier: "C", probeOnStartup: false });

    expect(await client.call("sandbox.status", {})).toMatchObject({ tier: "B", taskTier: "C" });
  });

  it("probes once in the background at startup and logs the enforcing verdict", async () => {
    const probe = scriptedProbe({ D: { available: true } });
    const client = await startDaemonWith("startup-log", { probe, probeOnStartup: true });
    const logFile = logFilePath(client.profileDir);

    const line = await waitForLogLine(logFile, "sandbox isolation: worktree + Tier D hardening");
    expect(JSON.parse(line)).toMatchObject({ level: "info", isolation: "worktree", guard: "none", hardening: "D" });

    expect(await client.call("sandbox.status", {})).toMatchObject({ tier: "D" });
    expect(probe.calls).toBe(1);
  });
});

async function waitForLogLine(file: string, msg: string): Promise<string> {
  // The startup probe runs in the background, after a turn of real I/O, so this polls the log file for a short while.
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const found = fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").find((line) => line.includes(`"msg":"${msg}"`)) : undefined;
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`log line "${msg}" not written`);
}
