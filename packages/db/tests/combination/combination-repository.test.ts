// covers: AREA-DB — combinationrepository & markdown views (real sqlite)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalAssetAbsolute,
  type CombinationTaskSpec,
  type InventoryUnit,
  type SeamFinding,
} from "@ef-harness/shared-contracts";
import {
  AppendOnlyViolationError,
  COMBINATION_VIEW_FILES,
  CombinationRepository,
  appendFixingRunMarkdown,
  defaultCombinationViewsDir,
  materializeCombinationViews,
} from "../../src/combination/index.js";
import { createNodeSqliteBackend, openDatabase } from "../../src/driver/index.js";
import type { SqliteConnection } from "../../src/driver/types.js";
import { connectGlobalBrokerDb } from "../../src/migrations/needs-repair.js";
import { productionMigrations } from "../../src/migrations/production.js";
import { MigrationRunner } from "../../src/migrations/runner.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-combo-db-"));
  tempDirs.push(dir);
  return dir;
}

function openMigratedDbs(dir: string): Promise<{
  stateConn: SqliteConnection;
  globalConn: SqliteConnection;
  closeAll: () => void;
}> {
  const statePath = path.join(dir, "state.db");
  const globalPath = path.join(dir, "global.db");
  const stateInit = createNodeSqliteBackend({ location: statePath });
  try {
    // One transaction: on its own, each of the tables is a write that waits for the disk.
    stateInit.exec(`BEGIN;\n${fs.readFileSync(canonicalAssetAbsolute("stateSql"), "utf8")}\nCOMMIT;`);
    stateInit.exec("PRAGMA user_version = 1");
    stateInit
      .prepare(
        "INSERT INTO schema_migrations(version, name, kind, app_version, applied_at) VALUES (1, 'state-schema-v1', 'additive', '0.0.0', 1)",
      )
      .run();
  } finally {
    stateInit.close();
  }

  const globalInit = createNodeSqliteBackend({ location: globalPath });
  try {
    globalInit.exec(`BEGIN;\n${fs.readFileSync(canonicalAssetAbsolute("globalSql"), "utf8")}\nCOMMIT;`);
    globalInit.exec("PRAGMA user_version = 1");
    globalInit
      .prepare(
        "INSERT INTO schema_migrations(version, name, kind, app_version, applied_at) VALUES (1, 'global-schema-v1', 'additive', '0.0.0', 1)",
      )
      .run();
    globalInit
      .prepare(
        "INSERT INTO projects(id, path, display_name, schema_version, status, last_opened_at, last_seen_at) VALUES ('proj-1', ?, 'Test', 1, 'ok', 1, 1)",
      )
      .run(statePath);
  } finally {
    globalInit.close();
  }

  const runner = new MigrationRunner({
    globalDbPath: globalPath,
    globalDb: connectGlobalBrokerDb(globalPath),
    migrations: productionMigrations,
    appVersion: "0.0.0",
    readers: {
      drainAndClose: async () => {},
      activeCount: () => 0,
    },
    clock: { now: () => 1000 },
  });

  return runner.migrateOnStartup().then(async (startup) => {
    if (!startup.ok) throw new Error(`global migration failed: ${JSON.stringify(startup)}`);
    const opened = await runner.openProject({ id: "proj-1", stateDbPath: statePath });
    if (!opened.ok) throw new Error(`state migration failed: ${JSON.stringify(opened)}`);
    const stateConn = openDatabase({
      location: statePath,
      role: "state",
      backend: createNodeSqliteBackend,
    });
    const globalConn = openDatabase({
      location: globalPath,
      role: "global",
      backend: createNodeSqliteBackend,
    });
    return {
      stateConn,
      globalConn,
      closeAll: () => {
        stateConn.close();
        globalConn.close();
      },
    };
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});

describe("CombinationRepository & markdown views (real SQLite)", () => {
  it("persists runs, inventory, patches, chunks, findings, plans, logs, receipts, handoffs, and diagnostic queries", async () => {
    const dir = makeTempDir();
    const { stateConn, globalConn, closeAll } = await openMigratedDbs(dir);
    try {
      const repo = new CombinationRepository(stateConn);
      const run = repo.createRun({
        id: "run-001",
        projectId: "proj-1",
        triggerMode: "manual_trigger",
        sizingTier: "M",
        mainSha: "1".repeat(40),
        integrationHeadSha: "2".repeat(40),
        integrationWorktreePath: dir,
        osPlatformStarted: "win32",
        now: 1000,
      });
      expect(run.status).toBe("INVENTORY_SCANNING");
      expect(run.validatorPassed).toBe(false);

      const unit1: InventoryUnit = {
        id: "run-001:task-001:task/001-a",
        runId: "run-001",
        taskNum: "001",
        branchName: "task/001-a",
        commitSha: "3".repeat(40),
        shortSha: "3333333",
        commitSubject: "Add feature A",
        worktreePath: null,
        classification: "active_unmerged",
        exclusionReason: null,
        changedFiles: [{ status: "M", path: "packages/db/src/index.ts" }],
        ownedRoots: ["packages/db"],
        handoffSha256: null,
        assignedChunkId: "run-001:pass-01:chunk-001",
        assignedTaskId: null,
      };
      const unit2: InventoryUnit = {
        id: "run-001:task-002:task/002-superseded",
        runId: "run-001",
        taskNum: "002",
        branchName: "task/002-superseded",
        commitSha: "1".repeat(40),
        shortSha: "1111111",
        commitSubject: "Empty branch",
        worktreePath: null,
        classification: "superseded_empty",
        exclusionReason: "No diff against main",
        changedFiles: [],
        ownedRoots: [],
        handoffSha256: null,
        assignedChunkId: null,
        assignedTaskId: null,
      };
      repo.upsertInventoryUnits("run-001", [unit1, unit2], 1010);

      repo.recordDirtyPatch({
        id: "run-001:patch:task-001",
        runId: "run-001",
        unitId: unit1.id,
        branchName: unit1.branchName,
        dirtyFiles: ["packages/db/src/index.ts"],
        patchRelPath: "dirty_worktree_patches/task-001.patch",
        patchSha256: `sha256:${"a".repeat(64)}`,
        byteSize: 256,
        captureMethod: "git_diff_head_binary",
        applyStatus: "pending",
        appliedInTaskId: null,
        createdAt: 1020,
      });

      expect(repo.getUnmappedInventoryUnits("run-001")).toHaveLength(1);
      expect(repo.getUnboundDirtyPatches("run-001")).toHaveLength(1);

      repo.upsertAuditChunk(
        {
          id: "run-001:pass-01:chunk-001",
          runId: "run-001",
          passNumber: 1,
          chunkNumber: 1,
          domainLabel: "db-exports",
          unitIds: [unit1.id],
          filesInspected: ["packages/db/src/index.ts"],
          radarHits: [{ ruleId: "R1_EMPTY_IDENTITY_BARREL" }],
          reportMarkdownSha256: null,
          status: "done",
          tokensInput: 1000,
          tokensOutput: 250,
          tokensCached: 500,
          completedAt: 1030,
        },
        1030,
      );

      const finding: SeamFinding = {
        id: "run-001:F-001",
        runId: "run-001",
        findingCode: "F-001",
        chunkId: "run-001:pass-01:chunk-001",
        status: "CONFIRMED",
        severity: "CRITICAL",
        category: "INTEGRATION_SEAM",
        radarClass: 1,
        affectedUnits: ["001"],
        filesAndSymbols: [
          {
            path: "packages/db/src/index.ts",
            lineStart: 1,
            lineEnd: 10,
            symbol: "packageIdentity",
          },
        ],
        actualImplementation: "Barrel does not export CombinationRepository.",
        requiredArchitecture: "architecture-deep-review.md:10 requires barrel exports.",
        authorityRankResolved: 1,
        evidence: "Missing export in packages/db/src/index.ts",
        whyDefect: "Downstream callers fail to import CombinationRepository.",
        requiredCorrection: "Export CombinationRepository from packages/db/src/index.ts",
        dependencies: [],
        verificationRule: "pnpm --filter @ef-harness/db build passes",
        integrationPriority: 1,
        resolvedCommitSha: null,
        resolvedAt: null,
      };
      repo.upsertFinding(finding, 1040);

      expect(repo.getUnresolvedPlanFindings("run-001")).toHaveLength(1);
      expect(repo.getRadarHeatmap("run-001")).toEqual([
        {
          radarClass: 1,
          totalHits: 1,
          openHits: 1,
          resolvedHits: 0,
          openCritical: 1,
        },
      ]);

      const spec1: CombinationTaskSpec = {
        id: "C01",
        waveIndex: 0,
        waveLabel: "Wave 0 — Contracts & DB",
        title: "Land DB barrel exports",
        riskTier: "pro",
        isMilestoneGate: false,
        estimatedTouchesSecurityOrDb: true,
        unitBranches: [
          {
            taskNum: "001",
            branch: "task/001-a",
            shortSha: "3333333",
            mergeAction: "merge_no_ff",
            dirtyPatchIds: ["run-001:patch:task-001"],
            ownedRoots: ["packages/db"],
          },
        ],
        architectureInvariants: ["Single-writer SQLite transactions only."],
        landNotes: ["Merge task/001-a with --no-ff and apply dirty patch."],
        freezeContracts: ["CombinationRepository"],
        seamFixes: [
          {
            findingId: "F-001",
            summary: "Export CombinationRepository",
            producerSide: "packages/db/src/combination/index.ts",
            consumerSide: "packages/db/src/index.ts",
            exactEdit: "Re-export ./combination/index.js",
            proofAssertion: "pnpm --filter @ef-harness/db build passes",
          },
        ],
        localDefects: [],
        sharedFiles: ["packages/db/src/index.ts"],
        lockfilePolicy: "no_dep_edits",
        doNotRules: ["Do not modify schema/*.sql v1."],
        verificationCommands: {
          innerLoopScoped: ["pnpm --filter @ef-harness/db test"],
          waveOrCommitGate: ["pnpm --filter @ef-harness/db build"],
          schemaAndDiagramChecks: ["node schema/schema-test.js"],
        },
        commitRule: "Commit on feat/combo-contracts-db",
        contextCarryForward: ["state.db at v7"],
        stopConditions: ["Stop if schema-test fails"],
      };

      const spec2: CombinationTaskSpec = {
        ...spec1,
        id: "C02",
        title: "Wave 0 Gate",
        riskTier: "std",
        isMilestoneGate: true,
        unitBranches: [],
        seamFixes: [],
      };

      repo.savePlan(
        "run-001",
        [
          {
            id: "run-001:wave-0",
            runId: "run-001",
            waveIndex: 0,
            waveLabel: "Wave 0 — Contracts & DB",
            milestoneCode: "M1",
            dependencyRationale: "Contracts and DB must land first.",
            proofGateSpec: "Build, test, and schema-test pass.",
          },
        ],
        [
          {
            id: "run-001:C01",
            runId: "run-001",
            taskCode: "C01",
            sequenceOrder: 1,
            waveId: "run-001:wave-0",
            title: spec1.title,
            riskRoute: "pro",
            riskScore: 80,
            isMilestoneGate: false,
            spec: spec1,
            renderedNonBlankLines: 44,
            specSha256: `sha256:${"b".repeat(64)}`,
          },
          {
            id: "run-001:C02",
            runId: "run-001",
            taskCode: "C02",
            sequenceOrder: 2,
            waveId: "run-001:wave-0",
            title: spec2.title,
            riskRoute: "std",
            riskScore: 20,
            isMilestoneGate: true,
            spec: spec2,
            renderedNonBlankLines: 42,
            specSha256: `sha256:${"c".repeat(64)}`,
          },
        ],
        [{ taskId: "run-001:C01", findingId: "run-001:F-001", resolutionKind: "seam" }],
        true,
        1050,
      );

      // Map unit1 to C01 & bind patch
      repo.upsertInventoryUnits(
        "run-001",
        [{ ...unit1, assignedTaskId: "run-001:C01" }, unit2],
        1051,
      );
      repo.updateDirtyPatchStatus("run-001:patch:task-001", "bound_to_task", "run-001:C01");

      expect(repo.getUnmappedInventoryUnits("run-001")).toHaveLength(0);
      expect(repo.getUnboundDirtyPatches("run-001")).toHaveLength(0);
      expect(repo.getUnresolvedPlanFindings("run-001")).toHaveLength(0);

      const overview = repo.getActiveRunOverview("proj-1");
      expect(overview?.totalTasks).toBe(2);
      expect(overview?.openFindings).toBe(1);

      const next = repo.getNextPendingTask("run-001");
      expect(next?.taskCode).toBe("C01");
      expect(repo.getScoutLookaheadQueue("run-001", 1, 3).map((r) => r.taskCode)).toEqual(["C02"]);

      // Complete C01 & C02
      repo.updateTaskStatus("run-001:C01", "done", 1060, {
        attemptsCount: 1,
        commitSha: "4".repeat(40),
        proofSummary: "db build + test passed",
        startedAt: 1055,
        completedAt: 1060,
      });
      repo.updateDirtyPatchStatus("run-001:patch:task-001", "applied", "run-001:C01");
      repo.resolveFinding("run-001:F-001", "4".repeat(40), 1060);

      const log1 = repo.appendExecutionLog({
        runId: "run-001",
        taskId: "run-001:C01",
        waveId: "run-001:wave-0",
        actorRole: "integrator_worker",
        modelId: "pro-model",
        entryKind: "task_complete",
        baseHeadSha: "2".repeat(40),
        newHeadSha: "4".repeat(40),
        branchesMerged: ["task/001-a"],
        patchesApplied: ["run-001:patch:task-001"],
        findingsFixed: ["F-001"],
        filesChanged: ["packages/db/src/index.ts"],
        commandsRun: [
          {
            cmd: "pnpm --filter @ef-harness/db test",
            exitCode: 0,
            durationMs: 1200,
            summary: "All tests passed",
          },
        ],
        narrativeMarkdown: "Merged task/001-a and verified DB barrel exports.",
        createdAt: 1061,
      });
      expect(log1.id).toBe(1);

      repo.updateTaskStatus("run-001:C02", "done", 1070, {
        attemptsCount: 1,
        commitSha: "5".repeat(40),
        proofSummary: "Wave 0 certified",
        startedAt: 1065,
        completedAt: 1070,
      });

      repo.recordWaveGateReceipt({
        id: "receipt-w0",
        runId: "run-001",
        waveId: "run-001:wave-0",
        executionOs: "linux",
        verifiedCommitSha: "5".repeat(40),
        buildPassed: true,
        typecheckPassed: true,
        lintPassed: true,
        lintHeapMb: 4096,
        schemaTestPassed: true,
        diagramsCheckPassed: true,
        productExecuted: true,
        suitesSummary: [{ suite: "@ef-harness/db", files: 2, passed: 20, failed: 0, skipped: 0 }],
        deferredOsAssertions: [
          {
            suiteName: "sandbox-win32",
            testName: "KILL_ON_JOB_CLOSE",
            requiredOs: "win32",
            justification: "Linux container cannot execute Windows JobObject",
            preservedIntact: true,
          },
        ],
        workingTreeClean: true,
        createdAt: 1071,
      });

      expect(repo.getDeferredOsAssertions("run-001")).toHaveLength(1);
      const readyCheck = repo.getReadyToLandCheck("run-001");
      expect(readyCheck).toMatchObject({
        runId: "run-001",
        incompleteTasks: 0,
        openFindings: 0,
        pendingPatches: 0,
        latestProductExecuted: true,
        unverifiedCrossOsGates: 1,
      });

      const summary = repo.getRunSummary("run-001");
      expect(summary).toMatchObject({
        runId: "run-001",
        unitCount: 2,
        pendingPatches: 0,
        openFindings: 0,
        tasksDone: 2,
        tasksTotal: 2,
        gatesWithDeferredOsChecks: 1,
      });

      // Global handoff persistence
      repo.upsertGlobalHandoff(globalConn, {
        runId: "run-001",
        projectId: "proj-1",
        remoteRepoUrl: "https://example.invalid/repo.git",
        handoffBranch: "harness/audit-and-handoff",
        handoffHeadSha: "6".repeat(40),
        lastIntegrationSha: "5".repeat(40),
        nextTaskCode: null,
        deferredOsChecksCount: 1,
        updatedAt: 1072,
      });
      expect(repo.getGlobalHandoff(globalConn, "run-001")?.handoffBranch).toBe(
        "harness/audit-and-handoff",
      );

      // Materialize markdown views & verify append-only fixing_run.md
      const viewsDir = defaultCombinationViewsDir(dir);
      const files = materializeCombinationViews(repo, "run-001", viewsDir);
      for (const name of COMBINATION_VIEW_FILES) {
        expect(fs.existsSync(files[name])).toBe(true);
      }

      const taskMd = fs.readFileSync(files["combination_task.md"], "utf8");
      for (const heading of [
        "#### Architecture.",
        "#### Land.",
        "#### Freeze.",
        "#### Seams.",
        "#### Local defects.",
        "#### Shared files.",
        "#### Do not.",
        "#### Done when.",
        "#### Stop.",
      ]) {
        expect(taskMd).toContain(heading);
      }

      const fixingBefore = fs.readFileSync(files["fixing_run.md"], "utf8");
      const log2 = repo.appendExecutionLog({
        runId: "run-001",
        taskId: "run-001:C02",
        waveId: "run-001:wave-0",
        actorRole: "gate_auditor",
        modelId: "pro-model",
        entryKind: "wave_gate",
        baseHeadSha: "4".repeat(40),
        newHeadSha: "5".repeat(40),
        branchesMerged: [],
        patchesApplied: [],
        findingsFixed: [],
        filesChanged: [],
        commandsRun: [
          { cmd: "node schema/schema-test.js", exitCode: 0, durationMs: 400, summary: "68/68" },
        ],
        narrativeMarkdown: "Certified Wave 0 gate.",
        createdAt: 1080,
      });
      appendFixingRunMarkdown(viewsDir, [log1, log2]);
      const fixingAfter = fs.readFileSync(files["fixing_run.md"], "utf8");
      expect(fixingAfter.startsWith(fixingBefore)).toBe(true);
      expect(fixingAfter).toContain("## Log #2 — wave_gate");

      // Tampering with header triggers AppendOnlyViolationError
      fs.writeFileSync(files["fixing_run.md"], "# Tampered\n", "utf8");
      expect(() => appendFixingRunMarkdown(viewsDir, [log2])).toThrow(AppendOnlyViolationError);
    } finally {
      closeAll();
    }
  });
});
