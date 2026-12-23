// covers: AREA-EXEC — a task refused an allowance place does not stall the tasks that have one
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

const cleanup: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a worktree open for a moment.
    }
  }
});

describe("allowance pacing in a build", () => {
  // The model allowance starts at two places. The third ready task is refused one, and that must not stall the other two.
  it("finishes three ready tasks when the allowance has room for only two", async () => {
    vi.spyOn(os, "freemem").mockReturnValue(64 * 1024 ** 3);
    const profileDir = tempProfile("ef-pace-prof-");
    const workspaceDir = tempProfile("ef-pace-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    let coordinator: BuildCoordinator | null = null;
    let accepted = 0;
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Pacing" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      seedMultiFeatureProject(
        runtime.stateDb,
        ["one", "two", "three"].map((name) => ({
          featureId: `feat-${name}`,
          taskId: `task-${name}`,
          title: `Add ${name}`,
          writeScope: [`src/${name}.ts`],
          dependsOn: [],
          check: { checkId: `check-${name}`, entryPoint: `src/${name}.ts`, exportName: name, input: "x", expected: `${name}:x` },
        })),
      );
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
      const taskExecutor: BuildTaskExecutor = async ({ taskId, worktreePath }) => {
        const name = taskId.replace("task-", "");
        fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
        fs.writeFileSync(path.join(worktreePath, "src", `${name}.ts`), `export function ${name}(value: string): string {\n  return \`${name}:\${value}\`;\n}\n`);
      };
      const gateway = createModelGateway({ projectId: runtime.projectId });
      coordinator = new BuildCoordinator({
        projectRuntime: manager,
        modelGateway: gateway,
        pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: "no-such-opencode-binary",
        // A 32 GB host runs waves of three: one more than the allowance starts with.
        totalRamGb: 32,
        // The third accepted task is all this needs: stop there, before landing and the final audit.
        onEvents: (events) => {
          const before = accepted;
          accepted += events.filter((event) => event.type === "build.task_accepted").length;
          if (before < 3 && accepted === 3) void coordinator?.stop(runtime);
        },
      });
      let timer: NodeJS.Timeout | undefined;
      const result = await Promise.race([
        coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0, taskExecutor }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("the build stalled")), 150_000);
        }),
      ]).finally(() => clearTimeout(timer));
      expect(result.acceptedTaskIds, result.message).toHaveLength(3);
      // A task refused a place for a moment and then built is not still waiting.
      expect(result.heldTaskIds, result.message).toEqual([]);
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  }, 200_000);
});
