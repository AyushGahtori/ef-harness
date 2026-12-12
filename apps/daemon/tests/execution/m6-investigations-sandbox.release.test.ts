// covers: AREA-EXEC — release: investigation sweeps and harness.run in sandbox
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ArchitectModelPort } from "@ef-harness/planner";
import { acp } from "@ef-harness/runtime-adapters";
import { HarnessRunEngine, LocalArtifactManager } from "@ef-harness/sandbox";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { hostCommandSandboxChoice, TIER_D_DOUBLE_PROVIDER_TITLE } from "./tier-d-host-double.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";

const cleanupDirs: string[] = [];

function track(prefix: string): string {
  const dir = tempProfile(prefix);
  cleanupDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): string {
  const res = spawnSync("git", [...args], { cwd, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function seedAttempt(db: ReturnType<ProjectRuntimeManager["createProject"]> extends Promise<infer R> ? R["stateDb"] : never): void {
  const hash = crypto.createHash("sha256").update("m6").digest("hex");
  const revRow = db.writer.prepare("SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets").get([]) as
    | { n?: unknown }
    | undefined;
  const rev = Number(revRow?.n ?? 0) + 1;
  db.writer
    .prepare(
      "INSERT INTO change_sets(id, rev, origin, author, created_at, summary) VALUES ('cs-m6', ?, 'planner', 'planner', 1, 'm6')",
    )
    .run([rev]);
  db.writer
    .prepare(
      `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES ('feat-m6', 'feature', 1, ?, 'feat', '', '{}', 'active', 'cs-m6', 1, 1)`,
    )
    .run([hash]);
  db.writer
    .prepare(
      `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES ('task-m6', 'task', 1, ?, 'task', '', '{}', 'active', 'cs-m6', 1, 1)`,
    )
    .run([hash]);
  db.writer
    .prepare(
      `INSERT INTO task_runtime(task, feature, state, level, holder_attempt, epoch, submission_pending, updated_rev)
       VALUES ('task-m6', 'feat-m6', 'READY', 'L1', NULL, 1, 0, 1)`,
    )
    .run([]);
  db.writer
    .prepare(
      `INSERT INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, base_commit, state, started_at)
       VALUES ('att-m6', 'task-m6', 1, 1, 1, 'native', 'none', 'vault', 'abc', 'running', 1)`,
    )
    .run([]);
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (!dir) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // A sandbox child can keep the profile directory open for a moment.
    }
  }
});

describe("M6 investigations and worker sandbox", () => {
  it("runs a leased rename sweep through the verifier and merge queue, and reports harness.run honestly", async () => {
    const profileDir = track("ef-m6-profile-");
    const workspaceDir = track("ef-m6-ws-");
    fs.mkdirSync(path.join(workspaceDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "README.md"), "# m6\n", "utf8");
    fs.writeFileSync(
      path.join(workspaceDir, "src", "greet.ts"),
      "export function greet(): string {\n  return \"hi\";\n}\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(workspaceDir, "src", "bug.ts"),
      "export function broken(): string {\n  return \"bug\";\n}\n",
      "utf8",
    );
    runGit(workspaceDir, ["init", "-b", "main"]);
    runGit(workspaceDir, ["config", "user.email", "m6@example.test"]);
    runGit(workspaceDir, ["config", "user.name", "M6"]);
    runGit(workspaceDir, ["config", "core.autocrlf", "false"]);
    runGit(workspaceDir, ["add", "README.md", "src/greet.ts", "src/bug.ts"]);
    runGit(workspaceDir, ["commit", "-m", "initial"]);
    const base = runGit(workspaceDir, ["rev-parse", "HEAD"]);
    runGit(workspaceDir, ["branch", "harness/integration", "HEAD"]);

    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-test");
    try {
      const runtimeMgr = new ProjectRuntimeManager({ profileDir, appVersion: "0.1.0-test", broker: opened.broker });
      const created = await runtimeMgr.createProject({ workspaceDir, title: "M6 Sweep" });
      // A folder that already holds code gets a new project subfolder, so the prepared repo is moved into it.
      for (const name of fs.readdirSync(workspaceDir)) {
        const from = path.join(workspaceDir, name);
        if (path.resolve(from) !== path.resolve(created.workspaceDir)) fs.cpSync(from, path.join(created.workspaceDir, name), { recursive: true, force: true });
      }
      const probed = hostCommandSandboxChoice();

      const gateway = createModelGateway({
        getBroker: () => opened.broker,
        getProject: () => created.stateDb,
        getTelemetry: () => opened.telemetry,
        profileDir,
      });
      const architect: ArchitectModelPort = { async complete() { return { text: "{}" }; } };
      const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
      const grantedLeases: Array<{ sweepId: string; mode: string }> = [];
      const coordinator = new BuildCoordinator({
        projectRuntime: runtimeMgr,
        modelGateway: gateway,
        pipelineOrchestrator: new PipelineOrchestrator({ modelGateway: gateway, architectModel: architect, profileDir }),
        profileDir,
        getBroker: () => opened.broker,
        onEvents: (batch) => {
          events.push(...batch);
          for (const event of batch) {
            if (event.type !== "sweep.progress") continue;
            const sweepId = event.payload.sweepId;
            if (typeof sweepId !== "string") continue;
            const row = created.stateDb.writer
              .prepare("SELECT mode FROM path_leases WHERE holder = ?")
              .get([sweepId]) as { mode?: unknown } | undefined;
            if (typeof row?.mode === "string") grantedLeases.push({ sweepId, mode: row.mode });
          }
        },
      });

      coordinator.sandboxChoice = probed;
      const refused = await coordinator.runInvestigationSweep(created, {
        kind: "rename",
        sweepId: "sweep-outside",
        slug: "outside-lease",
        label: "Rename outside the greet lease",
        scope: { kind: "globs", globs: ["src/greet.ts"] },
        oldName: "broken",
        newName: "escaped",
        file: "src/bug.ts",
      });
      expect(refused.ok).toBe(false);
      expect(refused.detail).toContain("outside the lease");
      expect(runGit(created.workspaceDir, ["show", "harness/integration:src/bug.ts"])).toContain("function broken");
      expect(grantedLeases.some((row) => row.sweepId === "sweep-outside" && row.mode === "granted")).toBe(true);

      const renamed = await coordinator.runInvestigationSweep(created, {
        kind: "rename",
        sweepId: "sweep-rename",
        slug: "rename-greet",
        label: "Rename greet to hello",
        scope: { kind: "globs", globs: ["src/greet.ts"] },
        oldName: "greet",
        newName: "hello",
        file: "src/greet.ts",
      });
      expect(renamed, JSON.stringify({ renamed, events })).toMatchObject({ ok: true });
      expect(runGit(created.workspaceDir, ["show", "harness/integration:src/greet.ts"])).toContain("function hello");
      const landed = events.find((event) => event.type === "sweep.landed" && event.payload.sweepId === "sweep-rename");
      expect(landed?.payload.integrationSha).toEqual(expect.any(String));
      const verified = events.find((event) => event.type === "sweep.verified" && event.payload.sweepId === "sweep-rename");
      expect(verified?.payload).toMatchObject({ tier: "D", unsandboxedOptIn: false, provider: TIER_D_DOUBLE_PROVIDER_TITLE });

      const fixed = await coordinator.runInvestigationSweep(created, {
        kind: "bug-fix",
        sweepId: "sweep-bugfix",
        slug: "fix-broken",
        label: "Rename broken to repaired",
        scope: { kind: "globs", globs: ["src/bug.ts"] },
        oldName: "broken",
        newName: "repaired",
        file: "src/bug.ts",
      });
      expect(fixed, JSON.stringify({ fixed, events: events.slice(-6) })).toMatchObject({ ok: true });
      expect(runGit(created.workspaceDir, ["show", "harness/integration:src/bug.ts"])).toContain("function repaired");
      expect(grantedLeases.some((row) => row.sweepId === "sweep-rename" && row.mode === "granted")).toBe(true);
      expect(grantedLeases.some((row) => row.sweepId === "sweep-bugfix" && row.mode === "granted")).toBe(true);
      expect(events.some((event) => event.type === "sweep.progress" && event.payload.sweepId === "sweep-rename")).toBe(
        true,
      );
      expect(events.some((event) => event.type === "sweep.progress" && event.payload.sweepId === "sweep-bugfix")).toBe(
        true,
      );
      const changed = runGit(created.workspaceDir, ["diff", "--name-only", base, "harness/integration"]);
      const files = changed.split(/\r?\n/).filter(Boolean);
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        expect(file.replaceAll("\\", "/").startsWith("src/")).toBe(true);
      }

      seedAttempt(created.stateDb);
      const choice = hostCommandSandboxChoice();
      const artifacts = new LocalArtifactManager(path.join(profileDir, "tool-artifacts"));
      const engine = new HarnessRunEngine({
        isolation: choice.selector,
        artifacts,
        artifactRoot: path.join(profileDir, "tool-artifacts"),
        telemetryDbPath: path.join(profileDir, "tool-telemetry.db"),
      });
      try {
        const toolbox = acp.createAttemptToolbox({
          stateDb: created.stateDb,
          projectId: created.projectId,
          taskId: "task-m6",
          attemptId: "att-m6",
          epoch: 1,
          worktreePath: workspaceDir,
          engine,
          artifacts,
        });
        const run = toolbox.runner.run({
          command: `node -e "process.stdout.write('ok')"`,
          projectId: created.projectId,
          taskId: "task-m6",
          attemptId: "att-m6",
          epoch: 1,
        });
        const result = await run;
        expect(result.exitCode).toBe(0);
        expect(result.tier).toBe("D");
        expect(result.provider).toBe("Container / WSL2");
        expect(result.unsandboxedOptIn).toBe(false);
      } finally {
        engine.close();
      }
      runtimeMgr.close();
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  });
});
