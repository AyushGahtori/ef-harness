// covers: AREA-EXEC — a plan saved before the starter stopped writing two test settings files still builds its setup
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { execGit } from "../../src/execution/git-exec.js";
import { META_NETWORK_ALLOWED } from "../../src/execution/host-sandbox.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { META_PIPELINE_PLAN, emptyPlanSnapshot } from "../../src/pipeline/pipeline-plan-snapshot.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { analyzeProjectContinuation } from "../../src/resume/continuation-analyzer.js";
import { assertNothingOpenIn } from "../bootstrap/support.js";

async function git(cwd: string, args: string[]): Promise<string> {
  const out = await execGit(["-c", "user.name=t", "-c", "user.email=t@t.invalid", ...args], { cwd });
  if (out.status !== 0) throw new Error(out.stderr);
  return out.stdout.trim();
}

/** The two setup tasks that changed, as a plan saved before the change lists them. */
const OLD_TASKS = [
  { taskId: "P0.1", writeScope: ["package.json", "pnpm-lock.yaml", "tsconfig.json", "eslint.config.mjs", "prettier.config.mjs", ".env.example", "vitest.config.ts", "tests/phase0/scaffold-smoke.test.ts", "src/server.ts", "README.md"] },
  { taskId: "P0.6", writeScope: ["tests/smoke/**", "tests/e2e/**", "playwright.config.ts", "test-env/**", ".github/workflows/ci.yml"] },
];

describe("a plan in the old form", () => {
  it("is set up and passes, and the files EF no longer writes are not reported as code still to write", async () => {
    const profileDir = tempDir("ef-old-plan-profile");
    const workspaceDir = tempDir("ef-old-plan-work");
    await git(workspaceDir, ["init", "-b", "main"]);
    await git(workspaceDir, ["commit", "--allow-empty", "-m", "start"]);
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "test");
    const manager = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await manager.createProject({ workspaceDir, title: "Old" });
      const stateDb = runtime.stateDb;
      new ApprovalGateStore(stateDb).approveStart({ explicitStartBuildClick: true });
      // On a test machine nothing blocks the internet: as if the person had said yes to that.
      stateDb.setMeta(META_NETWORK_ALLOWED, "true");
      stateDb.writer.run("INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES ('CS-old', 900, 'kernel', 'test', 0)");
      for (const task of OLD_TASKS) {
        const fields = JSON.stringify({ band: "phase0", level: "Junior", write_scope: task.writeScope });
        stateDb.writer.run(
          `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
           VALUES (?, 'task', 1, ?, 'Setup', '', ?, 'CS-old', 900, 900)`,
          [task.taskId, `h-${task.taskId}`, fields],
        );
        stateDb.writer.run("INSERT INTO task_runtime(task, feature, state, level, epoch, updated_rev) VALUES (?, 'F', 'READY', 'Junior', 0, 900)", [task.taskId]);
      }
      stateDb.setMeta(
        META_PIPELINE_PLAN,
        JSON.stringify({ ...emptyPlanSnapshot(), status: "ready", projectKind: "web_saas", tasks: OLD_TASKS.map((task) => ({ ...task, featureId: "F", title: "Setup", band: "phase0", level: "Junior", dependsOn: [] })) }),
      );
      const gateway = createModelGateway({ projectId: runtime.projectId });
      const events: { type: string; payload: Record<string, unknown> }[] = [];
      const coordinator = new BuildCoordinator({
        projectRuntime: manager,
        modelGateway: gateway,
        pipelineOrchestrator: new PipelineOrchestrator({ projectRuntime: manager, modelGateway: gateway }),
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: "no-such-opencode-binary",
        onEvents: (batch) => events.push(...batch),
      });

      const result = await coordinator.startBuild(runtime, { maxRetriesPerTask: 0, taskExecutor: async () => Promise.reject(new Error("nothing is left to code")) });

      expect(result.gate0Result?.status, JSON.stringify(events.slice(-8))).toBe("gate0_pass");
      const states = stateDb.writer.all("SELECT state FROM task_runtime WHERE task LIKE 'P0.%'") as { state: string }[];
      expect(states.map((row) => row.state)).toEqual(["MERGED_TO_FEATURE", "MERGED_TO_FEATURE"]);
      const written = await git(workspaceDir, ["ls-tree", "-r", "--name-only", "harness/integration"]);
      expect(written).toContain("package.json");
      expect(written).not.toContain("vitest.config.ts");
      // An older project gets the start files with its next build.
      expect(written).toContain("start-my-app.sh");

      await git(workspaceDir, ["merge", "harness/integration"]);
      const report = analyzeProjectContinuation({ projectId: runtime.projectId, title: "Old", phase: "build", workspaceDir, stateDb, stateDbPath: runtime.stateDbPath, workItemId: "w" });
      expect(report.codeMapping.missingPlannedFiles).toEqual([]);
    } finally {
      manager.close();
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
      opened.readers.closeAll();
      // Windows cannot delete a folder with an open database in it.
      assertNothingOpenIn(profileDir);
    }
  });
});
