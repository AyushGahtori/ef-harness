// covers: AREA-EXEC — a plan saved before the starter stopped writing two test settings files still builds its setup
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { openProjectStateDb } from "@ef-harness/db/state-db/project-state-db.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import type { ActiveProjectRuntime } from "../../src/bootstrap/project-runtime.js";
import type { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { runPhase0IfNeeded } from "../../src/execution/build-coordinator-loop.js";
import { META_NETWORK_ALLOWED } from "../../src/execution/host-sandbox.js";
import { execGit } from "../../src/execution/git-exec.js";
import { META_PIPELINE_PLAN, emptyPlanSnapshot } from "../../src/pipeline/pipeline-plan-snapshot.js";
import { analyzeProjectContinuation } from "../../src/resume/continuation-analyzer.js";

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
    const root = tempDir("ef-old-plan");
    const workspaceDir = path.join(root, "work");
    const dataDir = path.join(root, "data");
    fs.mkdirSync(workspaceDir, { recursive: true });
    await git(workspaceDir, ["init", "-b", "main"]);
    await git(workspaceDir, ["commit", "--allow-empty", "-m", "start"]);
    await git(workspaceDir, ["branch", "harness/integration"]);
    const projectId = `old-plan-${String(process.pid)}`;
    const stateDb = openProjectStateDb({ projectId, rootDir: path.join(root, "records"), appVersion: "0.0.0" });
    try {
      stateDb.writer.run("INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES ('CS-1', 1, 'kernel', 'test', 0)");
      for (const task of OLD_TASKS) {
        const fields = JSON.stringify({ band: "phase0", level: "Junior", write_scope: task.writeScope });
        stateDb.writer.run(
          `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
           VALUES (?, 'task', 1, ?, 'Setup', '', ?, 'CS-1', 1, 1)`,
          [task.taskId, `h-${task.taskId}`, fields],
        );
        stateDb.writer.run("INSERT INTO task_runtime(task, feature, state, level, epoch, updated_rev) VALUES (?, 'F', 'READY', 'Junior', 0, 1)", [task.taskId]);
      }
      stateDb.setMeta(
        META_PIPELINE_PLAN,
        JSON.stringify({ ...emptyPlanSnapshot(), status: "ready", tasks: OLD_TASKS.map((task) => ({ ...task, featureId: "F", title: "Setup", band: "phase0", level: "Junior", dependsOn: [] })) }),
      );
      // On this test machine nothing blocks the internet: as if the person had said yes to that.
      stateDb.setMeta(META_NETWORK_ALLOWED, "true");
      const self = {
        emit: () => undefined,
        now: Date.now,
      } as unknown as BuildCoordinator;
      const runtime = { projectId, workspaceDir, stateDb, stateDbPath: path.join(dataDir, "state.db"), title: "T" } as unknown as ActiveProjectRuntime;

      const result = await runPhase0IfNeeded(self, runtime, { projectKind: "web_saas" } as never);

      expect(result?.status, JSON.stringify(result)).toBe("gate0_pass");
      const states = stateDb.writer.all("SELECT state FROM task_runtime") as { state: string }[];
      expect(states.map((row) => row.state)).toEqual(["MERGED_TO_FEATURE", "MERGED_TO_FEATURE"]);
      const written = await git(workspaceDir, ["ls-tree", "-r", "--name-only", "harness/integration"]);
      expect(written).toContain("package.json");
      expect(written).not.toContain("vitest.config.ts");

      await git(workspaceDir, ["merge", "harness/integration"]);
      const report = analyzeProjectContinuation({ workspaceDir, stateDb, stateDbPath: runtime.stateDbPath, workItemId: "w" });
      expect(report.codeMapping.missingPlannedFiles).toEqual([]);
    } finally {
      stateDb.close();
    }
  });
});
