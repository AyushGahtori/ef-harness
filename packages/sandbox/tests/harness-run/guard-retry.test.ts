// covers: AREA-SANDBOX — a command the strict guard stops is tried in the low guard before it may leave the guard
import { tempDir } from "@ef-harness/test-kit";
import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { LocalArtifactManager } from "../../src/harness-run/artifacts.js";
import { MemoryDenialLogger } from "../../src/harness-run/denial-log.js";
import { HarnessRunEngine } from "../../src/harness-run/engine.js";
import { InMemoryLocalTracer, TelemetryDb } from "../../src/harness-run/telemetry.js";
import type { CommandResult, SandboxTierProvider } from "../../src/tier-c-d-selector/types.js";
import type { IsolationResolver } from "../../src/worktree-isolation/selector.js";

// What runs when a command leaves the guard. A fast test starts no process.
vi.mock("../../src/tier-c-d-selector/command-runner.js", () => ({
  createProcessRunner: () => ({ run: async () => ({ code: 0, stdout: "on the host\n", stderr: "", timedOut: false, notFound: false }) }),
}));

const roots: string[] = [];
const engines: HarnessRunEngine[] = [];

afterAll(() => {
  for (const engine of engines.splice(0)) engine.close();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

const PASS: CommandResult = { exitCode: 0, stdout: "ok\n", stderr: "" };
const BLOCKED: CommandResult = { exitCode: 1, stdout: "", stderr: "Error: spawn EPERM\n" };
const FAULT: CommandResult = { exitCode: 1, stdout: "", stderr: "AssertionError: expected 1 to be 2\n" };

/** An engine over a stand-in guard that answers per mode and notes every start as "C" or "low". */
function fixture(answers: { readonly C: CommandResult; readonly low: CommandResult }, unguardedFallback: boolean) {
  const root = tempDir("efh-guard-retry");
  roots.push(root);
  const worktree = path.join(root, "wt");
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(worktree, "x.js"), "console.log('on the host');\n");
  const starts: string[] = [];
  const provider = {
    tier: "C",
    acquireWarmInstance: async () => ({ id: "i", tier: "C" }),
    executeCommand: async (_instance: unknown, command: { readonly guard?: "low" }) => {
      starts.push(command.guard ?? "C");
      return answers[command.guard ?? "C"];
    },
    disposeInstance: async () => undefined,
  } as unknown as SandboxTierProvider;
  const isolation: IsolationResolver = {
    resolve: async () => ({ kind: "run", tier: "worktree", mode: "stripped", redBannerWarning: false, executed: false, explanation: "stand-in", guard: "C", provider }),
  };
  const engine = new HarnessRunEngine({
    isolation,
    artifacts: new LocalArtifactManager(path.join(root, "artifacts")),
    tracer: new InMemoryLocalTracer(),
    denialLog: new MemoryDenialLogger(),
    telemetry: new TelemetryDb(path.join(root, "telemetry.db")),
    unguardedFallback,
  });
  engines.push(engine);
  // A worker running a file of its own may not leave the guard; anyone else with the person's yes may.
  const run = (priority?: "worker") =>
    engine.executeSandboxedCommand({ attemptId: "a1", worktreePath: worktree, command: ["node", "x.js"], ...(priority ? { priority } : {}) });
  return { run, starts };
}

describe("a command the strict guard stops", () => {
  it("runs in the low guard, and starts there the next time", async () => {
    const { run, starts } = fixture({ C: BLOCKED, low: PASS }, true);
    for (let time = 1; time <= 2; time += 1) {
      const result = await run();
      expect(result).toMatchObject({ exitCode: 0, guard: "low" });
      expect(result.unguarded).toBeUndefined();
      expect(result.guardBlock).toBeUndefined();
    }
    expect(starts).toEqual(["C", "low", "low"]);
  });

  it("leaves the guard only when the low guard stops it too, and remembers that", async () => {
    const { run, starts } = fixture({ C: BLOCKED, low: BLOCKED }, true);
    for (let time = 1; time <= 2; time += 1) {
      const result = await run();
      expect(result).toMatchObject({ exitCode: 0, guard: "none" });
      expect(result.unguarded).toMatch(/EPERM/);
    }
    expect(starts).toEqual(["C", "low"]);
  });

  it("stays in the low guard for a worker's own file, and without the person's yes", async () => {
    for (const [consent, priority] of [[true, "worker"], [false, undefined]] as const) {
      const { run, starts } = fixture({ C: BLOCKED, low: BLOCKED }, consent);
      const result = await run(priority);
      expect(result).toMatchObject({ exitCode: 1, guard: "low" });
      expect(result.guardBlock).toMatch(/EPERM/);
      expect(result.unguarded).toBeUndefined();
      expect(starts).toEqual(["C", "low"]);
    }
  });

  it("is not run again for a fault in the code", async () => {
    const { run, starts } = fixture({ C: FAULT, low: PASS }, true);
    expect(await run()).toMatchObject({ exitCode: 1, guard: "C" });
    expect(starts).toEqual(["C"]);
  });
});
