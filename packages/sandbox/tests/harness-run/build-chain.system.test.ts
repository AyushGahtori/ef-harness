// covers: AREA-SANDBOX — a chain of build tools runs segment by segment, with one result, the same on every platform
import { tempDir } from "@ef-harness/test-kit";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LocalArtifactManager } from "../../src/harness-run/artifacts.js";
import { DEFAULT_TIMEOUT_MS } from "../../src/harness-run/constants.js";
import { MemoryDenialLogger } from "../../src/harness-run/denial-log.js";
import { HarnessRunEngine } from "../../src/harness-run/engine.js";
import { CommandDeniedError } from "../../src/harness-run/errors.js";
import { InMemoryLocalTracer, TelemetryDb } from "../../src/harness-run/telemetry.js";
import { spawnCommand } from "../../src/tier-c-d-selector/command-runner.js";
import { SandboxTierSelector } from "../../src/tier-c-d-selector/selector.js";
import type { SandboxTierProvider } from "../../src/tier-c-d-selector/types.js";

const roots: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const close of closers.splice(0)) {
    try {
      close();
    } catch {
      // A failed test can leave the telemetry file locked until close runs.
    }
  }
  for (const root of roots.splice(0)) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // A handle may still be held for a moment. The OS temp cleaner owns leftovers.
    }
  }
});

/** The same named double as engine.system.test.ts: runs each command on the host through the provider contract. */
function hostCommandTestDouble(): SandboxTierProvider {
  return {
    tier: "D",
    capabilities: { fileWritesEnforced: true, secretReadsDenied: false, networkEnforced: true, requiresAdmin: false },
    async probe() {
      return { tier: "D", available: true, requiresAdmin: false, capabilities: this.capabilities };
    },
    async acquireWarmInstance(spec) {
      return { id: `double-${spec.attemptId}`, tier: "D", worktreePath: spec.worktreePath, tempPath: spec.tempPath };
    },
    async executeCommand(instance, command) {
      const shell = process.platform === "win32" && /.(cmd|bat)$/i.test(command.executable);
      const result = await spawnCommand(command.executable, [...command.args], {
        ...(instance.worktreePath !== undefined ? { cwd: instance.worktreePath } : {}),
        timeoutMs: command.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        shell,
        maxOutputChars: 64 * 1024 * 1024,
      });
      return { exitCode: result.code ?? 1, stdout: result.stdout, stderr: result.stderr, timedOut: result.timedOut };
    },
    async spawnWrappedProcess() {
      throw new Error("the host command double does not spawn wrapped processes");
    },
    async disposeInstance() {},
  };
}

/** Scripts a build tool would be: `node node_modules/t/<name>` is a build tool to the policy, and runs in the worktree. */
const SCRIPTS: Record<string, string> = {
  "one.js": "process.stdout.write('first-run\\n');",
  "two.js": "process.stdout.write('second-run\\n');",
  "fail.js": "process.stdout.write('failing\\n'); process.exit(3);",
  "exit4.js": "process.exit(4);",
  "mark.js": "require('node:fs').writeFileSync('marker.txt', 'ran');",
  "tick.js": "setTimeout(() => require('node:fs').appendFileSync('ticks.txt', 'x'), 1000);",
};

function open() {
  const root = tempDir("efh-chain-run");
  roots.push(root);
  const worktree = path.join(root, "wt");
  const tools = path.join(worktree, "node_modules", "t");
  fs.mkdirSync(tools, { recursive: true });
  for (const [name, body] of Object.entries(SCRIPTS)) fs.writeFileSync(path.join(tools, name), body);
  const artifacts = new LocalArtifactManager(path.join(root, "artifacts"));
  const telemetry = new TelemetryDb(path.join(root, "telemetry.db"));
  const engine = new HarnessRunEngine({
    artifacts,
    tracer: new InMemoryLocalTracer(),
    denialLog: new MemoryDenialLogger(),
    telemetry,
    isolation: new SandboxTierSelector({
      providers: { tierD: hostCommandTestDouble() },
      settings: { pinTierDForLinuxParity: false },
    }),
  });
  closers.push(() => {
    telemetry.close();
    engine.close();
  });
  return { engine, artifacts, worktree, attemptTemp: path.join(root, "attempt") };
}

const node = (script: string) => `node node_modules/t/${script}`;

describe("a chain of build tools, run as one command", () => {
  it("runs the segments in order and reports their output in order", async () => {
    const ctx = open();
    const result = await ctx.engine.executeSandboxedCommand({
      attemptId: "chain-order",
      worktreePath: ctx.worktree,
      attemptTempDir: ctx.attemptTemp,
      command: `${node("one.js")} && ${node("two.js")}`,
    });
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.terminationReason).toBe("completed");
    const body = (await ctx.artifacts.readRaw(result.artifactId)).toString("utf8");
    expect(body.indexOf("first-run")).toBeGreaterThanOrEqual(0);
    expect(body.indexOf("second-run")).toBeGreaterThan(body.indexOf("first-run"));
  });

  it("stops at the first failure: later segments do not run, and that failure is the exit code", async () => {
    const ctx = open();
    const result = await ctx.engine.executeSandboxedCommand({
      attemptId: "chain-fail",
      worktreePath: ctx.worktree,
      attemptTempDir: ctx.attemptTemp,
      command: `${node("fail.js")} && ${node("mark.js")}`,
    });
    expect(result.exitCode).toBe(3);
    expect(result.failureFingerprint).not.toBeNull();
    expect(fs.existsSync(path.join(ctx.worktree, "marker.txt"))).toBe(false);
    expect((await ctx.artifacts.readRaw(result.artifactId)).toString("utf8")).toContain("failing");
  });

  it("reports the exit code of the last segment run when every segment before it passed", async () => {
    const ctx = open();
    const result = await ctx.engine.executeSandboxedCommand({
      attemptId: "chain-last",
      worktreePath: ctx.worktree,
      attemptTempDir: ctx.attemptTemp,
      command: `${node("one.js")} && ${node("exit4.js")}`,
    });
    expect(result.exitCode).toBe(4);
  });

  it("holds the timeout for the whole chain, not for each segment", async () => {
    const ctx = open();
    // Each tick takes about a second; the chain has 1.8 seconds, so the second one cannot finish in what is left.
    const result = await ctx.engine.executeSandboxedCommand({
      attemptId: "chain-timeout",
      worktreePath: ctx.worktree,
      attemptTempDir: ctx.attemptTemp,
      command: `${node("tick.js")} && ${node("tick.js")}`,
      timeoutMs: 1_800,
    });
    expect(result.timedOut).toBe(true);
    expect(result.terminationReason).toBe("timeout");
    expect(result.exitCode).not.toBe(0);
    const ticks = fs.readFileSync(path.join(ctx.worktree, "ticks.txt"), "utf8").length;
    expect(ticks).toBe(1);
  }, 20_000);

  it("is refused as a whole when any segment is denied, so no segment runs", async () => {
    const ctx = open();
    await expect(
      ctx.engine.executeSandboxedCommand({
        attemptId: "chain-denied",
        worktreePath: ctx.worktree,
        attemptTempDir: ctx.attemptTemp,
        command: `${node("mark.js")} && git reset --hard`,
      }),
    ).rejects.toBeInstanceOf(CommandDeniedError);
    expect(fs.existsSync(path.join(ctx.worktree, "marker.txt"))).toBe(false);
  });

  it("refuses a chain whose second segment is no build tool, as before", async () => {
    const ctx = open();
    await expect(
      ctx.engine.executeSandboxedCommand({
        attemptId: "chain-rm",
        worktreePath: ctx.worktree,
        attemptTempDir: ctx.attemptTemp,
        command: `${node("mark.js")} && rm -rf x`,
      }),
    ).rejects.toBeInstanceOf(CommandDeniedError);
    expect(fs.existsSync(path.join(ctx.worktree, "marker.txt"))).toBe(false);
  });
});

/**
 * The chain path is taken on Windows only. Here the platform is named as Windows for the engine's own checks, so the same
 * cases run through the per-segment path on any machine. The commands are plain `node` scripts, which start the same way.
 */
describe("a chain of build tools on the Windows path, with the platform named as Windows", () => {
  const real = Object.getOwnPropertyDescriptor(process, "platform");
  afterEach(() => {
    if (real !== undefined) Object.defineProperty(process, "platform", real);
  });
  function asWindows(): void {
    Object.defineProperty(process, "platform", { value: "win32" });
  }

  it("runs the segments in order and reports the output in order", async () => {
    const ctx = open();
    asWindows();
    const result = await ctx.engine.executeSandboxedCommand({
      attemptId: "win-chain-order",
      worktreePath: ctx.worktree,
      attemptTempDir: ctx.attemptTemp,
      command: `${node("one.js")} && ${node("two.js")}`,
    });
    expect(result.exitCode).toBe(0);
    const body = (await ctx.artifacts.readRaw(result.artifactId)).toString("utf8");
    expect(body.indexOf("second-run")).toBeGreaterThan(body.indexOf("first-run"));
  });

  it("stops at the first failure and reports its exit code", async () => {
    const ctx = open();
    asWindows();
    const result = await ctx.engine.executeSandboxedCommand({
      attemptId: "win-chain-fail",
      worktreePath: ctx.worktree,
      attemptTempDir: ctx.attemptTemp,
      command: `${node("fail.js")} && ${node("mark.js")}`,
    });
    expect(result.exitCode).toBe(3);
    expect(fs.existsSync(path.join(ctx.worktree, "marker.txt"))).toBe(false);
  });

  it("holds the timeout for the whole chain", async () => {
    const ctx = open();
    asWindows();
    const result = await ctx.engine.executeSandboxedCommand({
      attemptId: "win-chain-timeout",
      worktreePath: ctx.worktree,
      attemptTempDir: ctx.attemptTemp,
      command: `${node("tick.js")} && ${node("tick.js")}`,
      timeoutMs: 1_800,
    });
    expect(result.timedOut).toBe(true);
    expect(fs.readFileSync(path.join(ctx.worktree, "ticks.txt"), "utf8").length).toBe(1);
  }, 20_000);
});
