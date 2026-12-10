// covers: AREA-SANDBOX — executes through an enforcing tier provider and reports non-UNSANDBOXED tier
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HarnessRunEngine, SandboxTierHoldError } from "../../src/index.js";
import { SandboxTierSelector } from "../../src/tier-c-d-selector/selector.js";
import type {
  CommandResult,
  CommandSpec,
  SandboxInstance,
  SandboxLaunchSpec,
  SandboxTierProvider,
} from "../../src/tier-c-d-selector/types.js";

const roots: string[] = [];

function makeRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "efh-tier-iso-"));
  roots.push(root);
  return root;
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop();
    if (!dir) continue;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createRecordingProvider(events: string[]): SandboxTierProvider {
  return {
    tier: "D",
    capabilities: {
      fileWritesEnforced: true,
      secretReadsDenied: true,
      networkEnforced: true,
      requiresAdmin: false,
    },
    async probe() {
      return {
        tier: "D",
        available: true,
        requiresAdmin: false,
        capabilities: this.capabilities,
      };
    },
    async acquireWarmInstance(spec: SandboxLaunchSpec): Promise<SandboxInstance> {
      events.push(`acquire:${spec.attemptId}`);
      return {
        id: `inst-${spec.attemptId}`,
        tier: "D",
        worktreePath: spec.worktreePath,
        tempPath: spec.tempPath,
      };
    },
    async executeCommand(instance: SandboxInstance, command: CommandSpec): Promise<CommandResult> {
      events.push(`exec:${instance.id}:${command.executable}`);
      return {
        exitCode: 0,
        stdout: "isolated-stdout\n",
        stderr: "",
        timedOut: false,
      };
    },
    async spawnWrappedProcess() {
      throw new Error("wrapped mode not used");
    },
    async disposeInstance(instance: SandboxInstance): Promise<void> {
      events.push(`dispose:${instance.id}`);
    },
  };
}

describe("HarnessRunEngine tier isolation execution", () => {
  it("executes through an enforcing tier provider and reports non-UNSANDBOXED tier", async () => {
    const root = makeRoot();
    const worktree = path.join(root, "wt");
    fs.mkdirSync(worktree, { recursive: true });
    const script = path.join(worktree, "ok.js");
    fs.writeFileSync(script, "process.stdout.write('ok\\n');");
    const events: string[] = [];
    const selector = new SandboxTierSelector({
      providers: { tierD: createRecordingProvider(events) },
      settings: { pinTierDForLinuxParity: false },
    });
    const engine = new HarnessRunEngine({
      isolation: selector,
      artifactRoot: path.join(root, "artifacts"),
      telemetryDbPath: path.join(root, "telemetry.db"),
    });
    try {
      const result = await engine.executeSandboxedCommand({
        attemptId: "att-tier-d",
        worktreePath: worktree,
        command: [process.execPath, script],
      });
      expect(result.tier).toBe("D");
      expect(result.tier).not.toBe("UNSANDBOXED");
      expect(result.exitCode).toBe(0);
      expect(result.summary).toContain("isolated-stdout");
      expect(events).toEqual([
        "acquire:att-tier-d",
        `exec:inst-att-tier-d:${process.execPath}`,
        "dispose:inst-att-tier-d",
      ]);
    } finally {
      engine.close();
    }
  });

  it("throws SandboxTierHoldError when no tier is available", async () => {
    const root = makeRoot();
    const worktree = path.join(root, "wt");
    fs.mkdirSync(worktree, { recursive: true });
    const script = path.join(worktree, "ok.js");
    fs.writeFileSync(script, "process.stdout.write('ok\\n');");
    const unavailableProvider: SandboxTierProvider = {
      tier: "D",
      capabilities: {
        fileWritesEnforced: false,
        secretReadsDenied: false,
        networkEnforced: false,
        requiresAdmin: false,
      },
      async probe() {
        return {
          tier: "D",
          available: false,
          reason: "not_installed",
          requiresAdmin: false,
          capabilities: this.capabilities,
        };
      },
      async acquireWarmInstance() {
        throw new Error("should not acquire");
      },
      async executeCommand() {
        throw new Error("should not execute");
      },
      async spawnWrappedProcess() {
        throw new Error("should not spawn");
      },
      async disposeInstance() {},
    };
    const selector = new SandboxTierSelector({
      providers: { tierD: unavailableProvider },
      settings: { pinTierDForLinuxParity: false },
    });
    const engine = new HarnessRunEngine({
      isolation: selector,
      artifactRoot: path.join(root, "artifacts"),
      telemetryDbPath: path.join(root, "telemetry.db"),
    });
    try {
      await expect(
        engine.executeSandboxedCommand({
          attemptId: "att-hold",
          worktreePath: worktree,
          command: [process.execPath, script],
        }),
      ).rejects.toThrow(SandboxTierHoldError);
    } finally {
      engine.close();
    }
  });
});
