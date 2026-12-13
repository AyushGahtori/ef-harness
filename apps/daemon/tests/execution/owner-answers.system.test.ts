// covers: AREA-EXEC — an answer to an agent's question is kept, searchable and given to later agents
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inProcessDaemon } from "@ef-harness/test-kit/daemon.js";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator, type BuildTaskExecutor } from "../../src/execution/build-coordinator.js";
import { createWorkerKnowledge, fileWorkerNote } from "../../src/execution/worker-tools.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { answerQuestion, formatQuestions, ownerQuestions } from "../../src/pipeline/owner-answers.js";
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

describe("owner answers", () => {
  it("keeps the answer and hands it to a later agent", async () => {
    const profileDir = tempProfile("ef-answer-prof-");
    const workspaceDir = tempProfile("ef-answer-ws-");
    cleanup.push(profileDir, workspaceDir);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Answers" });
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      seedMultiFeatureProject(runtime.stateDb, [
        {
          featureId: "feat-alpha",
          taskId: "task-alpha",
          title: "Add alpha",
          writeScope: ["src/alpha.ts", "src/index.ts"],
          check: { checkId: "check-alpha", entryPoint: "src/alpha.ts", exportName: "alpha", input: "x", expected: "alpha:x" },
        },
      ]);
      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
      fileWorkerNote(runtime.stateDb, { taskId: "task-alpha", subject: "Which database should alpha use?", detail: "", now: 1000 });
      fileWorkerNote(runtime.stateDb, { taskId: "task-alpha", subject: "Which colour?", detail: "", now: 2000 });

      expect(formatQuestions(ownerQuestions(runtime.stateDb))).toContain("#1 Which database");
      const first = ownerQuestions(runtime.stateDb)[0]!;
      expect(answerQuestion(runtime.stateDb, first.id, "Use Postgres.", 3000)).toMatchObject({ number: 1, status: "answered" });
      expect(answerQuestion(runtime.stateDb, first.id, "again", 4000)).toBeNull();
      // Numbers stay with their questions.
      expect(ownerQuestions(runtime.stateDb).map((item) => item.number)).toEqual([2]);
      const found = createWorkerKnowledge(runtime.stateDb).lookup({ query: "database Postgres" });
      expect(found.map((record) => record.text).join("\n")).toContain("Use Postgres.");

      const briefs: string[] = [];
      const taskExecutor: BuildTaskExecutor = async ({ worktreePath, brief }) => {
        briefs.push(brief);
        fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
        fs.writeFileSync(path.join(worktreePath, "src", "alpha.ts"), "export function alpha(value: string): string {\n  return `alpha:${value}`;\n}\n");
        fs.writeFileSync(path.join(worktreePath, "src", "index.ts"), 'import { alpha } from "./alpha.js";\nexport const app = alpha("a");\n');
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
      expect(result.status).toBe("completed");
      expect(briefs[0]).toContain("Which database should alpha use? -> Use Postgres.");
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });

  it("lists and answers over the daemon's inbox methods", async () => {
    const daemon = await inProcessDaemon();
    try {
      await daemon.hello();
      await daemon.project("answers");
      const listed = await daemon.call<{ items: unknown[] }>("inbox.list", {});
      expect(listed.items).toEqual([]);
      await expect(daemon.call("inbox.resolve", { id: "nothing", resolution: "answered", answer: "x" }, "answer-1")).rejects.toThrow(/not open/);
    } finally {
      await daemon.close();
    }
  });
});
