// covers: AREA-SANDBOX — the guard is used only for sealed worktrees and never holds a task
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ATTEMPT_MARKER_SUFFIX, ATTEMPT_TEMP_SUFFIX } from "../../src/attempt-folder/constants.js";
import { LocalArtifactManager } from "../../src/harness-run/artifacts.js";
import { MemoryDenialLogger } from "../../src/harness-run/denial-log.js";
import { HarnessRunEngine } from "../../src/harness-run/engine.js";
import { InMemoryLocalTracer, TelemetryDb } from "../../src/harness-run/telemetry.js";
import type { ResolveDecision, RunDecision } from "../../src/tier-c-d-selector/selector.js";
import type { SandboxTierProvider } from "../../src/tier-c-d-selector/types.js";
import { describeIsolation } from "../../src/worktree-isolation/policy.js";
import { agentSlotsFor } from "../../src/worktree-isolation/agent-capacity.js";
import { WorktreeIsolationSelector, type IsolationResolver } from "../../src/worktree-isolation/selector.js";

const roots: string[] = [];
const closers: Array<() => void> = [];

function makeRoot(prefix = "efh-wt-"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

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
      // The OS temp cleaner owns leftovers.
    }
  }
});

/** A named test double for the Tier C guard: records each command it runs and never touches the host itself. */
function namedGuardDouble(): SandboxTierProvider & { readonly commands: string[] } {
  const commands: string[] = [];
  return {
    tier: "C",
    commands,
    capabilities: { fileWritesEnforced: true, secretReadsDenied: false, networkEnforced: false, requiresAdmin: false },
    async probe() {
      return { tier: "C", available: true, requiresAdmin: false, capabilities: this.capabilities };
    },
    async acquireWarmInstance(spec) {
      return { id: `guard-${spec.attemptId}`, tier: "C", worktreePath: spec.worktreePath, tempPath: spec.tempPath };
    },
    async executeCommand(_instance, command) {
      commands.push(command.executable);
      return { exitCode: 0, stdout: "guarded\n", stderr: "", timedOut: false };
    },
    async spawnWrappedProcess() {
      throw new Error("the guard double does not spawn wrapped processes");
    },
    async disposeInstance() {},
  };
}

/** A named test double for a hardening selector that answers with a fixed decision. */
function namedHardening(decision: ResolveDecision): IsolationResolver & { calls: number } {
  return {
    calls: 0,
    async resolve() {
      this.calls += 1;
      return decision;
    },
  };
}

function runDecision(tier: "A" | "C" | "UNSANDBOXED", extra: Partial<RunDecision> = {}): RunDecision {
  return {
    kind: "run",
    tier,
    mode: "own_loop",
    redBannerWarning: false,
    executed: false,
    explanation: `named double ${tier}`,
    ...extra,
  };
}

/** A worktree whose sealed record says the low-integrity ACLs were enforced (the marker the guard checks). */
function sealedWorktree(root: string, id: string, enforced: boolean): { worktree: string; temp: string } {
  const attempts = path.join(root, "attempts");
  const worktree = path.join(attempts, id);
  const temp = `${worktree}${ATTEMPT_TEMP_SUFFIX}`;
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(temp, { recursive: true });
  fs.writeFileSync(
    `${worktree}${ATTEMPT_MARKER_SUFFIX}`,
    `${JSON.stringify({
      v: 1,
      attemptId: id,
      state: "sealed",
      enforced,
      capabilitySid: enforced ? "S-1-15-2-test" : null,
      gitPointer: true,
      updatedAt: new Date().toISOString(),
    })}\n`,
  );
  return { worktree, temp };
}

function requestFor(worktree: string, temp: string) {
  return {
    task: {
      taskId: "task-1",
      attemptId: "attempt-1",
      projectId: "project-1",
      projectPath: worktree,
      worktreePath: worktree,
      tempPath: temp,
      commands: [],
    },
    runtime: { kind: "own_loop" as const, runtimeId: "harness-run" },
    command: { commandId: "cmd-1", executable: process.execPath, args: [] },
  };
}

describe("worktree isolation policy", () => {
  it("reports no guard in plain language when only the worktree is in use", () => {
    const description = describeIsolation({ hardening: "none", guard: "none" });

    expect(description.label).toBe("worktree (no guard)");
    expect(description.isolation).toBe("worktree");
    expect(description.protects.join(" ")).toContain("own git worktree");
    expect(description.note).toContain("No OS guard is active");
    expect(description.note).toContain("Network access is not limited.");
  });

  it("names the low-integrity guard and the hardening tier when present", () => {
    expect(describeIsolation({ hardening: "none", guard: "C" }).label).toBe("worktree + low-integrity guard");
    expect(describeIsolation({ hardening: "A", guard: "C" }).label).toBe("worktree + Tier A hardening + low-integrity guard");
    expect(describeIsolation({ hardening: "D", guard: "none" }).notProtected.join(" ")).not.toContain("No OS guard is active");
    expect(describeIsolation({ hardening: "D", guard: "none" }).notProtected).not.toContain(
      "No OS guard is active: a command run by the harness can write or delete files outside its worktree.",
    );
  });
});

describe("agentSlotsFor (RAM cap)", () => {
  it("sizes parallel agents from free RAM above a 4 GB reserve, one slot per 1 GB", () => {
    expect(agentSlotsFor({ freeRamMb: 4096 + 3 * 1024 })).toBe(3);
    expect(agentSlotsFor({ freeRamMb: 16 * 1024 })).toBe(12);
  });

  it("never returns less than one, so a low-memory host builds one agent at a time", () => {
    expect(agentSlotsFor({ freeRamMb: 2048 })).toBe(1);
    expect(agentSlotsFor({ freeRamMb: 0 })).toBe(1);
  });

  it("honours a configured ceiling", () => {
    expect(agentSlotsFor({ freeRamMb: 64 * 1024, maxAgents: 3 })).toBe(3);
  });
});

describe("WorktreeIsolationSelector", () => {
  it("uses a hardening tier when it can run the command", async () => {
    const hardening = namedHardening(runDecision("A", { explanation: "A runs it" }));
    const selector = new WorktreeIsolationSelector({ hardening, guard: namedGuardDouble() });
    const root = makeRoot();
    const { worktree, temp } = sealedWorktree(root, "wt-a", true);

    const decision = await selector.resolve(requestFor(worktree, temp));

    expect(decision).toMatchObject({ kind: "run", tier: "A" });
    expect(hardening.calls).toBe(1);
  });

  it("uses the guard when the worktree is sealed with enforced ACLs, reusing the shared provider", async () => {
    const guard = namedGuardDouble();
    const selector = new WorktreeIsolationSelector({ guard });
    const root = makeRoot();
    const { worktree, temp } = sealedWorktree(root, "wt-guard", true);

    const decision = await selector.resolve(requestFor(worktree, temp));

    expect(decision).toMatchObject({ kind: "run", tier: "worktree", guard: "C", mode: "stripped", badge: "weaker_sandbox_yellow" });
    expect(decision.kind === "run" ? decision.provider : null).toBe(guard);
    expect(decision.kind === "run" && decision.direct).toBeFalsy();
  });

  it("skips the guard for a worktree that was not sealed with enforced ACLs, and runs it directly", async () => {
    const guard = namedGuardDouble();
    const selector = new WorktreeIsolationSelector({ guard });
    const root = makeRoot();
    const notEnforced = sealedWorktree(root, "wt-open", false);
    const unsealed = path.join(root, "attempts", "wt-none");
    fs.mkdirSync(unsealed, { recursive: true });

    const open = await selector.resolve(requestFor(notEnforced.worktree, notEnforced.temp));
    const none = await selector.resolve(requestFor(unsealed, `${unsealed}${ATTEMPT_TEMP_SUFFIX}`));

    expect(open).toMatchObject({ kind: "run", tier: "worktree", guard: "none", direct: true });
    expect(none).toMatchObject({ kind: "run", tier: "worktree", guard: "none", direct: true });
    expect(guard.commands).toEqual([]);
  });

  it("skips the guard when the engine's temp folder is not the sealed one", async () => {
    const guard = namedGuardDouble();
    const selector = new WorktreeIsolationSelector({ guard });
    const root = makeRoot();
    const { worktree } = sealedWorktree(root, "wt-temp", true);

    const decision = await selector.resolve(requestFor(worktree, path.join(root, "elsewhere")));

    expect(decision).toMatchObject({ kind: "run", tier: "worktree", guard: "none", direct: true });
  });

  it("never holds a task: with no hardening and no guard it returns a direct run", async () => {
    const selector = new WorktreeIsolationSelector({ hardening: namedHardening({ kind: "hold", executed: false, hold: { held: true, executed: false, reason: "sandbox_tier_insufficient", explanation: "held", offers: [], alternative: "held" } }) });
    const root = makeRoot();
    const { worktree, temp } = sealedWorktree(root, "wt-held", false);

    const decision = await selector.resolve(requestFor(worktree, temp));

    expect(decision.kind).toBe("run");
    expect(decision).toMatchObject({ tier: "worktree", guard: "none", direct: true });
  });

  it("ignores a Tier C decision from the hardening selector, because the guard is decided here", async () => {
    const selector = new WorktreeIsolationSelector({ hardening: namedHardening(runDecision("C")) });
    const root = makeRoot();
    const { worktree, temp } = sealedWorktree(root, "wt-c", false);

    const decision = await selector.resolve(requestFor(worktree, temp));

    expect(decision).toMatchObject({ tier: "worktree", guard: "none", direct: true });
  });
});

describe("HarnessRunEngine with worktree isolation (real host execution)", () => {
  function openEngine(root: string, isolation: IsolationResolver) {
    const artifacts = new LocalArtifactManager(path.join(root, "artifacts"));
    const telemetry = new TelemetryDb(path.join(root, "telemetry.db"));
    const engine = new HarnessRunEngine({
      artifacts,
      tracer: new InMemoryLocalTracer(),
      denialLog: new MemoryDenialLogger(),
      telemetry,
      isolation,
    });
    closers.push(() => {
      telemetry.close();
      engine.close();
    });
    return engine;
  }

  it("runs a command inside a worktree whose path has spaces, with no guard, and reports tier worktree with guard none", async () => {
    const root = makeRoot("efh spaces ");
    const worktree = path.join(root, "agent worktree one");
    const temp = path.join(root, "agent temp one");
    fs.mkdirSync(path.join(worktree, "node_modules"), { recursive: true });
    fs.mkdirSync(temp, { recursive: true });
    const script = path.join(worktree, "where.js");
    fs.writeFileSync(script, "require('node:fs').writeFileSync('where.txt', process.cwd());\n");
    const engine = openEngine(root, new WorktreeIsolationSelector());

    const result = await engine.executeSandboxedCommand({
      attemptId: "attempt-spaces",
      worktreePath: worktree,
      attemptTempDir: temp,
      command: [process.execPath, script],
    });

    expect(result.exitCode).toBe(0);
    expect(result.tier).toBe("worktree");
    expect(result.guard).toBe("none");
    expect(fs.realpathSync(fs.readFileSync(path.join(worktree, "where.txt"), "utf8"))).toBe(fs.realpathSync(worktree));
  });

  it("does not pass the daemon environment into a direct worktree command", async () => {
    const key = "EF_HARNESS_RELEASE_PROOF_SENTINEL";
    const previous = process.env[key];
    const root = makeRoot("efh-env-proof-");
    const worktree = path.join(root, "worktree");
    const temp = path.join(root, "attempt-temp");
    fs.mkdirSync(path.join(worktree, "node_modules"), { recursive: true });
    fs.mkdirSync(temp, { recursive: true });
    process.env[key] = "synthetic-secret-sentinel";
    const script = path.join(worktree, "read-env.js");
    fs.writeFileSync(
      script,
      `require('node:fs').writeFileSync('env.txt', process.env.${key} ?? '<absent>');\n`,
    );
    const engine = openEngine(root, new WorktreeIsolationSelector());

    try {
      const result = await engine.executeSandboxedCommand({
        attemptId: "attempt-env-proof",
        worktreePath: worktree,
        attemptTempDir: temp,
        command: [process.execPath, script],
      });

      expect(result.exitCode).toBe(0);
      expect(fs.readFileSync(path.join(worktree, "env.txt"), "utf8")).toBe("<absent>");
    } finally {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
  });

  it("runs through the guard when the worktree is sealed, and does not run the guard for an unsealed one", async () => {
    const root = makeRoot();
    const guard = namedGuardDouble();
    const sealed = sealedWorktree(root, "wt-engine", true);
    const engine = openEngine(root, new WorktreeIsolationSelector({ guard }));
    fs.mkdirSync(path.join(sealed.worktree, "node_modules"), { recursive: true });

    const guarded = await engine.executeSandboxedCommand({
      attemptId: "wt-engine",
      worktreePath: sealed.worktree,
      attemptTempDir: sealed.temp,
      command: [process.execPath, "-e", "0"],
    });

    expect(guarded.tier).toBe("worktree");
    expect(guarded.guard).toBe("C");
    expect(guard.commands).toHaveLength(1);

    const open = path.join(root, "attempts", "wt-open");
    fs.mkdirSync(path.join(open, "node_modules"), { recursive: true });
    const direct = await engine.executeSandboxedCommand({
      attemptId: "wt-open",
      worktreePath: open,
      attemptTempDir: path.join(root, "open-temp"),
      command: [process.execPath, "-e", "0"],
    });

    expect(direct.tier).toBe("worktree");
    expect(direct.guard).toBe("none");
    expect(guard.commands).toHaveLength(1);
  });
});
