// covers: AREA-EXEC — release: sharded final project audit after build
import crypto from "node:crypto";
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { FinalAuditStore } from "@ef-harness/integrator";
import { afterEach, describe, expect, it } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { saveConnectionKey } from "../../src/connections/usage-and-keys.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { BuildCoordinator, type BuildCoordinatorEvent } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { tempProfile } from "../bootstrap/support.js";

const FAKE_OPENCODE_ACP = path.resolve(
  __dirname,
  "../../../../packages/runtime-adapters/tests/opencode/fake-opencode-acp.mjs",
);

const cleanupDirs: string[] = [];

function trackTempDir(prefix: string): string {
  const dir = tempProfile(prefix);
  cleanupDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (!dir) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    } catch {
      // Ignore transient Windows file lock during temp cleanup.
    }
  }
});

function hashOf(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function assertWindowsVaultSvcRunning(): void {
  if (process.platform !== "win32") return;
  const status = execSync(
    "powershell -NoProfile -Command \"(Get-Service VaultSvc).Status\"",
    { encoding: "utf8" },
  ).trim();
  if (status !== "Running") {
    throw new Error("VaultSvc is stopped: owner runs `Start-Service VaultSvc` as admin");
  }
}

function seedMultiFeatureProject(
  db: Awaited<ReturnType<ProjectRuntimeManager["createProject"]>>["stateDb"],
  features: ReadonlyArray<{
    readonly featureId: string;
    readonly taskId: string;
    readonly title: string;
    readonly state?: string;
    readonly writeScope: readonly string[];
    readonly dependsOn?: readonly string[];
    readonly check: {
      readonly checkId: string;
      readonly entryPoint: string;
      readonly exportName: string;
      readonly input: string;
      readonly expected: string;
    };
  }>,
): void {
  const csId = "cs-seed-final-audit";
  const revRow = db.writer.prepare("SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets").get([]) as
    | { n?: unknown }
    | undefined;
  const rev = Number(revRow?.n ?? 0) + 1;
  db.writer
    .prepare(
      "INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'planner', 'planner', 1000, 'seed final audit')",
    )
    .run([csId, rev]);
  db.writer.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('last_rev', ?)").run([String(rev)]);

  for (const feat of features) {
    const featFields = JSON.stringify({ feature: feat.featureId, surface: "cli" });
    db.writer
      .prepare(
        `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'feature', 1, ?, ?, '', ?, 'active', ?, ?, ?)`,
      )
      .run([feat.featureId, hashOf(featFields), `Feature ${feat.featureId}`, featFields, csId, rev, rev]);

    const reqId = `req-${feat.taskId}`;
    const reqFields = JSON.stringify({ feature: feat.featureId, text: feat.title });
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'spec_item', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([reqId, hashOf(reqFields), `Requirement for ${feat.taskId}`, feat.title, reqFields, csId, rev, rev]);

    const taskFields = JSON.stringify({
      feature: feat.featureId,
      write_scope: [...feat.writeScope],
      band: "wave1",
    });
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'task', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([feat.taskId, hashOf(taskFields), feat.title, feat.title, taskFields, csId, rev, rev]);

    db.writer
      .prepare(
        `INSERT OR REPLACE INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
         VALUES (?, ?, ?, 'L1', 1, 0, ?)`,
      )
      .run([feat.taskId, feat.featureId, feat.state ?? "READY", rev]);

    db.writer
      .prepare(
        `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
         VALUES (?, 'implements', ?, ?, ?)`,
      )
      .run([feat.taskId, reqId, csId, rev]);

    const checkFields = JSON.stringify({
      visibility: "visible",
      kind: "unit",
      entry_point: feat.check.entryPoint,
      export: feat.check.exportName,
      input: feat.check.input,
      expected: feat.check.expected,
      assertion: `${feat.check.checkId} observes ${feat.check.expected}`,
      feature: feat.featureId,
      verifies: [reqId],
      belongs_to: [feat.featureId],
    });
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'check', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([feat.check.checkId, hashOf(checkFields), feat.check.checkId, feat.check.checkId, checkFields, csId, rev, rev]);

    db.writer
      .prepare(
        `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
         VALUES (?, 'verifies', ?, ?, ?)`,
      )
      .run([feat.check.checkId, reqId, csId, rev]);

    for (const dep of feat.dependsOn ?? []) {
      db.writer
        .prepare(
          `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
           VALUES (?, 'depends_on', ?, ?, ?)`,
        )
        .run([feat.taskId, dep, csId, rev]);
    }
  }
}

describe("BuildCoordinator post-build final audit", () => {
  it("plans and audits shards via ShardedFinalProjectAuditor, persists FinalAuditStore rows, and surfaces Layer A/B/C evidence on build.completed", async () => {
    assertWindowsVaultSvcRunning();
    const profileDir = trackTempDir("ef-final-audit-prof-");
    const workspaceDir = trackTempDir("ef-final-audit-ws-");
    fs.mkdirSync(path.join(workspaceDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, "src", "index.ts"), "export const app = true;\n", "utf8");
    fs.writeFileSync(
      path.join(workspaceDir, "src", "beta.ts"),
      `export function beta(tag: string): string {\n  return \`[\${tag}]\`;\n}\n`,
      "utf8",
    );
    spawnSync("git", ["init"], { cwd: workspaceDir, windowsHide: true });
    spawnSync("git", ["config", "user.email", "test@ef.local"], { cwd: workspaceDir, windowsHide: true });
    spawnSync("git", ["config", "user.name", "EF Test"], { cwd: workspaceDir, windowsHide: true });
    spawnSync("git", ["add", "-A"], { cwd: workspaceDir, windowsHide: true });
    spawnSync("git", ["commit", "-m", "initial"], { cwd: workspaceDir, windowsHide: true });

    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir));
    const runtimeMgr = new ProjectRuntimeManager({ profileDir, broker: opened.broker });
    try {
      const runtime = await runtimeMgr.createProject({ workspaceDir, title: "Final Audit Multi-Feature" });
      await saveConnectionKey(
        { profileDir, broker: opened.broker, project: runtime.stateDb },
        {
          projectId: runtime.projectId,
          label: "Test OpenAI",
          rawKey: ["sk", "test", "vaultonly", "9876543210abcdef"].join("-"),
          provider: "openai",
        },
      );
      seedMultiFeatureProject(runtime.stateDb, [
        {
          featureId: "feat-alpha",
          taskId: "task-alpha",
          title: "Alpha greets by name",
          writeScope: ["src/alpha.ts", "src/index.ts"],
          check: {
            checkId: "check-alpha",
            entryPoint: "src/alpha.ts",
            exportName: "alpha",
            input: "Ada",
            expected: "Alpha:Ada",
          },
        },
        {
          featureId: "feat-beta",
          taskId: "task-beta",
          title: "Beta formats tag",
          state: "ACCEPTED",
          writeScope: ["src/beta.ts"],
          check: {
            checkId: "check-beta",
            entryPoint: "src/beta.ts",
            exportName: "beta",
            input: "v1",
            expected: "[v1]",
          },
        },
      ]);

      // Set project kind to cli_tool in plan snapshot so Layer B honestly skips non-UI projects.
      runtime.stateDb.writer
        .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('plan_project_kind', 'cli_tool')")
        .run([]);

      const observedPrompts: string[] = [];
      const modelGateway = createModelGateway({
        projectId: runtime.projectId,
        overrideAdapters: {
          discoveryStrongerReviewer: {
            async complete(req) {
              observedPrompts.push(req.prompt);
              if (req.prompt.includes("SHARD feature:feat-beta")) {
                // One grounded medium finding + one ungrounded finding (discarded by evidence gate).
                return {
                  text: JSON.stringify({
                    missing: [],
                    stubbed: [],
                    unhandled_edge_cases: [
                      {
                        requirement: "req-task-beta",
                        location: "src/beta.ts:1",
                        detail: "Whitespace-only tag input is not trimmed",
                      },
                      {
                        requirement: "req-task-beta",
                        location: "src/nonexistent.ts:42",
                        detail: "Hallucinated file reference should be discarded",
                      },
                    ],
                    weak_checks: [],
                    verdict: "incomplete",
                  }),
                };
              }
              return {
                text: JSON.stringify({
                  missing: [],
                  stubbed: [],
                  unhandled_edge_cases: [],
                  weak_checks: [],
                  verdict: "complete",
                }),
              };
            },
          },
        },
      });

      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });
      const orchestrator = new PipelineOrchestrator({
        projectRuntime: runtimeMgr,
        modelGateway,
        canvasSessionFor: (r) => openCanvasDaemonSession({ state: r.stateDb, profileDir }),
        disableZ3Wasm: true,
      });

      const events: BuildCoordinatorEvent[] = [];
      const coordinator = new BuildCoordinator({
        projectRuntime: runtimeMgr,
        modelGateway,
        pipelineOrchestrator: orchestrator,
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: FAKE_OPENCODE_ACP,
        onEvents: (batch) => events.push(...batch),
      });

      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
      const result = await coordinator.startBuild(runtime, {
        skipPhase0: true,
        taskExecutor: async (ctx) => {
          const srcDir = path.join(ctx.worktreePath, "src");
          fs.mkdirSync(srcDir, { recursive: true });
          if (ctx.taskId === "task-alpha") {
            fs.writeFileSync(
              path.join(srcDir, "alpha.ts"),
              `export function alpha(name: string): string {\n  return \`Alpha:\${name}\`;\n}\n`,
              "utf8",
            );
            fs.writeFileSync(
              path.join(srcDir, "index.ts"),
              `import { alpha } from "./alpha.js";\nimport { beta } from "./beta.js";\n\nexport const app = \`\${alpha("Ada")} \${beta("v1")}\`;\n`,
              "utf8",
            );
          } else {
            fs.writeFileSync(
              path.join(srcDir, "beta.ts"),
              `export function beta(tag: string): string {\n  return \`[\${tag}]\`;\n}\n`,
              "utf8",
            );
            fs.writeFileSync(
              path.join(srcDir, "main.ts"),
              `import { beta } from "./beta.js";\n\nexport const betaMain = beta("v1");\n`,
              "utf8",
            );
          }
        },
      });

      if (result.status !== "completed") {
        const failedEvents = events.filter((e) => e.type === "build.task_failed");
        throw new Error(
          `Expected completed, got ${result.status}: ${result.message} | failedEvents=${JSON.stringify(failedEvents)}`,
        );
      }
      expect(result.status).toBe("completed");
      expect(result.integrationCommits["task-alpha"]).toBeTruthy();
      if (!result.finalAudit.ran) {
        throw new Error(`finalAudit did not run: ${result.finalAudit.reason ?? "unknown"}`);
      }
      expect(result.finalAudit.ran).toBe(true);
      expect(result.finalAudit.runId).toBeTruthy();
      expect(result.finalAudit.layerA).toEqual({ passed: true, findingCount: 0 });
      expect(result.finalAudit.layerB?.ran).toBe(false);
      expect(result.finalAudit.layerB?.skipped).toBe(true);
      expect(result.finalAudit.layerC?.ran).toBe(true);
      expect(result.finalAudit.layerC?.shardCount).toBe(2);
      expect(result.finalAudit.layerC?.confirmedFindings).toBe(1);
      expect(result.finalAudit.layerC?.discardedFindings).toBe(1);
      expect(result.finalAudit.layerC?.llmTokens).toBeGreaterThan(0);

      // Verify prompts included real harness/integration files.
      expect(observedPrompts.some((p) => p.includes("src/alpha.ts") && p.includes("Alpha:"))).toBe(true);
      expect(observedPrompts.some((p) => p.includes("src/beta.ts") && p.includes("[${tag}]"))).toBe(true);

      // Verify FinalAuditStore persisted run, Layer A checks, and Layer C shards in runtime.stateDb.
      const store = FinalAuditStore.fromState(runtime.stateDb);
      const runId = result.finalAudit.runId!;
      expect(store.readCheck(runId, "A:static_audit")?.passed).toBe(true);
      expect(store.readCheck(runId, "A:secret_scan")?.passed).toBe(true);
      expect(store.listShardIds(runId).sort()).toEqual(["feature:feat-alpha", "feature:feat-beta"]);
      expect(store.readShard(runId, "feature:feat-beta")?.discarded).toBe(1);
      expect(store.readShard(runId, "feature:feat-beta")?.findings).toHaveLength(1);

      // Verify build.completed event payload carries structured finalAudit evidence.
      const completedEvent = events.find((e) => e.type === "build.completed");
      expect(completedEvent).toBeDefined();
      const eventAudit = completedEvent?.payload.finalAudit as typeof result.finalAudit;
      expect(eventAudit.layerC?.shardCount).toBe(2);
      expect(eventAudit.layerC?.confirmedFindings).toBe(1);
      expect(eventAudit.layerC?.discardedFindings).toBe(1);
    } finally {
      runtimeMgr.close();
      opened.broker.close();
    }
  });
});
