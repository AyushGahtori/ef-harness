// covers: AREA-EXEC — a build with no API key, on the model the app's subscription provides
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { createModelGateway, type HostModelRequest } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";
import { seedMultiFeatureProject } from "./execution-test-helpers.js";

const cleanup: string[] = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Windows can hold a worktree open for a moment.
    }
  }
});

const toolReply = (name: string, args: Record<string, unknown>): string =>
  JSON.stringify({ say: "working", tool_calls: [{ name, arguments: args }] });

describe("build on an app subscription", () => {
  it("writes, submits and lands a task with no API key saved", async () => {
    const profileDir = tempProfile("ef-sub-prof-");
    const workspaceDir = tempProfile("ef-sub-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    const requests: HostModelRequest[] = [];
    // What the developer picks on the EF settings page for "Workers".
    opened.broker.setSetting("role_models", JSON.stringify({ worker: "opencode:anthropic/claude-test" }));
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Subscription" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      seedMultiFeatureProject(runtime.stateDb, [
        {
          featureId: "feat-alpha",
          taskId: "task-alpha",
          title: "Export alpha",
          writeScope: ["src/alpha.ts", "src/index.ts"],
          check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", input: "x", expected: "alpha:x" },
        },
      ]);
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
      const gateway = createModelGateway({ projectId: runtime.projectId });
      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const coordinator = new BuildCoordinator({
        projectRuntime: manager,
        modelGateway: gateway,
        pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: "no-such-opencode-binary",
        onEvents: (batch) => events.push(...batch),
        hostBridge: {
          hasHost: () => true,
          requestModel: async (request) => {
            requests.push(request);
            const text =
              requests.length === 1
                ? JSON.stringify({
                    say: "writing both files",
                    tool_calls: [
                      {
                        name: "write_new_file",
                        arguments: { path: "src/alpha.ts", content: "export function alpha(value: string): string {\n  return `alpha:${value}`;\n}\n" },
                      },
                      // The entry imports it: the final audit rightly rejects code nothing uses.
                      {
                        name: "write_new_file",
                        arguments: { path: "src/index.ts", content: 'import { alpha } from "./alpha.js";\n\nexport const app = alpha("a");\n' },
                      },
                    ],
                  })
                : toolReply("harness.submit_candidate", {});
            return { text, tokens: { input: 100, output: 20 } };
          },
        },
      });

      const result = await coordinator.startBuild(runtime, { skipPhase0: true, maxRetriesPerTask: 0 });

      expect(result, JSON.stringify({ result, events: events.slice(-12) })).toMatchObject({ status: "completed" });
      expect(requests[0]).toMatchObject({ providerID: "anthropic", modelID: "claude-test", expectJson: true });
      expect(requests[0]!.layout.stageGuide).toContain("write_new_file");
      // The second call carries what the first tool did.
      const { history, volatile } = requests[1]!.layout;
      expect(JSON.stringify([...history, ...volatile])).toContain("tool=write_new_file");
      expect(JSON.stringify([...history, ...volatile])).toContain("src/alpha.ts");
      const landed = spawnSync("git", ["show", "harness/integration:src/alpha.ts"], {
        cwd: runtime.workspaceDir,
        encoding: "utf8",
        windowsHide: true,
      }).stdout;
      expect(landed).toContain("export function alpha");
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });
});
