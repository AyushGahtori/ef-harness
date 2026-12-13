// covers: AREA-EXEC — a slow task holds back only what depends on it
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { scopesOverlap } from "../../src/execution/build-coordinator-loop.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

const cleanup: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a worktree open for a moment.
    }
  }
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe("continuous scheduling", () => {
  it("knows which write scopes can name the same file", () => {
    expect(scopesOverlap(["src/a.ts"], ["src/b.ts"])).toBe(false);
    expect(scopesOverlap(["src/a.ts"], ["src"])).toBe(true);
    expect(scopesOverlap(["src/x/**"], ["src/x/y.ts"])).toBe(true);
    expect(scopesOverlap(["src/ab.ts"], ["src/a"])).toBe(false);
  });

  it("starts a dependent task while an unrelated slow one is still running", async () => {
    // More than one agent slot, whatever memory this machine has free.
    vi.stubEnv("EF_HARNESS_AGENT_RESERVE_MB", "1");
    const profileDir = tempProfile("ef-sched-prof-");
    const workspaceDir = tempProfile("ef-sched-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Schedule" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      const feature = (name: string, dependsOn: readonly string[] = []) => ({
        featureId: `feat-${name}`,
        taskId: `task-${name}`,
        title: `Add ${name}`,
        writeScope: [`src/${name}.ts`],
        dependsOn,
        check: { checkId: `check-${name}`, entryPoint: `src/${name}.ts`, exportName: name, input: "x", expected: `${name}:x` },
      });
      seedMultiFeatureProject(runtime.stateDb, [feature("slow"), feature("fast"), feature("after", ["task-fast"])]);
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");

      const order: string[] = [];
      const taskExecutor: BuildTaskExecutor = async ({ taskId, worktreePath }) => {
        const name = taskId.replace("task-", "");
        order.push(`start ${name}`);
        const until = async (entry: string, limit: number) => {
          for (let waited = 0; waited < limit && !order.includes(entry); waited += 200) await sleep(200);
        };
        // Both must be at work together, or the order below proves nothing.
        if (name === "fast") await until("start slow", 30_000);
        // The slow agent is still typing when the dependent task's turn comes.
        if (name === "slow") await until("start after", 60_000);
        fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
        fs.writeFileSync(path.join(worktreePath, "src", `${name}.ts`), `export function ${name}(value: string): string {\n  return \`${name}:\${value}\`;\n}\n`);
        order.push(`end ${name}`);
      };
      const gateway = createModelGateway({ projectId: runtime.projectId });
      const coordinator = new BuildCoordinator({
        projectRuntime: manager,
        modelGateway: gateway,
        pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: "no-such-opencode-binary",
      });
      const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor });
      expect(result.acceptedTaskIds, JSON.stringify(order)).toHaveLength(3);
      expect(order.indexOf("start slow"), JSON.stringify(order)).toBeLessThan(order.indexOf("end fast"));
      expect(order.indexOf("start after"), JSON.stringify(order)).toBeLessThan(order.indexOf("end slow"));
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });
});
