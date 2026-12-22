import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ActiveProjectRuntime } from "../../project/project-runtime.js";
import { analyzeProjectContinuation } from "../continuation-analyzer.js";

const createdDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `ef-${prefix}-`));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of createdDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface MockDbOptions {
  readonly nodes?: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly fields: Record<string, unknown> }>;
  readonly runtimeTasks?: ReadonlyArray<{ readonly task: string; readonly state: string }>;
  readonly meta?: Record<string, string>;
}

function makeMockStateDb(options: MockDbOptions = {}): ActiveProjectRuntime["stateDb"] {
  const meta = new Map<string, string>(Object.entries(options.meta ?? {}));
  const nodes = (options.nodes ?? []).map((n) => ({
    id: n.id,
    kind: n.kind,
    fields: JSON.stringify(n.fields),
  }));
  const runtimeTasks = [...(options.runtimeTasks ?? [])];
  return {
    getMeta: (key: string) => meta.get(key) ?? null,
    setMeta: (key: string, value: string) => void meta.set(key, value),
    writer: {
      all: (sql: string) => {
        if (sql.includes("FROM nodes")) return nodes;
        if (sql.includes("FROM task_runtime")) return runtimeTasks;
        return [];
      },
    },
  } as unknown as ActiveProjectRuntime["stateDb"];
}

function writeRel(root: string, rel: string, content = "export const ok = true;\n"): void {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, "utf8");
}

function makePlanSnapshot(
  features: ReadonlyArray<{ readonly id: string; readonly title: string }>,
  tasks: ReadonlyArray<{ readonly taskId: string; readonly featureId: string; readonly writeScope: readonly string[] }>,
  status: "ready" | "running" | "idle" = "ready",
): string {
  return JSON.stringify({
    status,
    planId: "plan-1",
    workItemId: "wi-1",
    projectKind: "greenfield",
    stage: "plan_preview",
    features: features.map((f) => ({ id: f.id, title: f.title, dependsOn: [] })),
    tasks: tasks.map((t) => ({
      taskId: t.taskId,
      featureId: t.featureId,
      title: t.taskId,
      band: "M",
      level: "Mid",
      writeScope: [...t.writeScope],
      dependsOn: [],
      implementsRequirementIds: [],
      sliceSha256: "abc",
    })),
    traceabilityPassed: true,
    exportedFiles: [],
    planPreview: null,
    estimatedCostMicroUsd: "30000",
    error: null,
    updatedAt: Date.now(),
  });
}

describe("analyzeProjectContinuation", () => {
  it("detects 0% architecture with existing code and selects full_architecture with unmapped subsystems", () => {
    const workspaceDir = tempDir("cont-zero-arch");
    const dbDir = tempDir("cont-zero-arch-db");
    writeRel(workspaceDir, "src/features/auth/login.ts");
    writeRel(workspaceDir, "src/features/billing/stripe.ts");

    const report = analyzeProjectContinuation({
      projectId: "proj-1",
      workItemId: "wi-1",
      title: "ExistingApp",
      phase: "discovering",
      workspaceDir,
      stateDbPath: path.join(dbDir, "state.db"),
      stateDb: makeMockStateDb(),
    });

    expect(report.architecturePct).toBe(0);
    expect(report.planningPct).toBe(0);
    expect(report.strategy).toBe("full_architecture");
    expect(report.codeMapping.totalCodeFiles).toBe(2);
    expect(report.codeMapping.unmappedSubsystems).toEqual(["src/features/auth", "src/features/billing"]);
    expect(report.contextBrief).toContain("src/features/auth");
    expect(report.contextBrief.length).toBeLessThanOrEqual(2_500);
  });

  it("detects 0% architecture on a clean workspace with no code files yet", () => {
    const workspaceDir = tempDir("cont-empty");
    const dbDir = tempDir("cont-empty-db");

    const report = analyzeProjectContinuation({
      projectId: "proj-empty",
      workItemId: "wi-1",
      title: "FreshApp",
      phase: "discovering",
      workspaceDir,
      stateDbPath: path.join(dbDir, "state.db"),
      stateDb: makeMockStateDb(),
    });

    expect(report.architecturePct).toBe(0);
    expect(report.strategy).toBe("full_architecture");
  });

  it("detects partial architecture (~80% done / unmapped code subsystems) and selects complete_partial_architecture", () => {
    const workspaceDir = tempDir("cont-partial-arch");
    const dbDir = tempDir("cont-partial-arch-db");
    writeRel(workspaceDir, ".ef-harness/plans/ARCHITECTURE.md", "# Architecture\n");
    writeRel(workspaceDir, ".ef-harness/plans/master-plan.md", "# Master Plan\n");
    writeRel(workspaceDir, ".ef-harness/plans/features/F-Tasks.json", "{}");
    writeRel(workspaceDir, ".ef-harness/plans/tasks/001-tasks.md", "# Task\n");
    // Mapped file + unmapped code subsystem written outside architecture
    writeRel(workspaceDir, "src/features/tasks/store.ts");
    writeRel(workspaceDir, "src/features/notifications/mailer.ts");
    writeRel(workspaceDir, "src/features/analytics/tracker.ts");

    const report = analyzeProjectContinuation({
      projectId: "proj-partial",
      workItemId: "wi-1",
      title: "PartialArchApp",
      phase: "building",
      workspaceDir,
      stateDbPath: path.join(dbDir, "state.db"),
      stateDb: makeMockStateDb({
        nodes: [
          { id: "F-Tasks", kind: "feature", fields: { status: "settled", arch_role: "feature" } },
          { id: "C-Task", kind: "contract", fields: { status: "settled", arch_role: "contract" } },
        ],
        runtimeTasks: [{ task: "t-tasks", state: "ACCEPTED" }],
        meta: {
          skeleton_locked: "true",
          pipeline_plan_snapshot: makePlanSnapshot(
            [{ id: "F-Tasks", title: "Tasks" }],
            [{ taskId: "t-tasks", featureId: "F-Tasks", writeScope: ["src/features/tasks/store.ts"] }],
          ),
        },
      }),
    });

    expect(report.architecturePct).toBeGreaterThan(0);
    expect(report.architecturePct).toBeLessThan(100);
    expect(report.strategy).toBe("complete_partial_architecture");
    expect(report.codeMapping.existingPlannedFiles).toEqual(["src/features/tasks/store.ts"]);
    expect(report.codeMapping.unmappedSubsystems).toEqual(["src/features/analytics", "src/features/notifications"]);
    expect(report.architectureGaps.join(" ")).toContain("map code to architecture");
    expect(report.contextBrief).toContain("Unmapped code subsystems");
  });

  it("detects 100% architecture + partial planning and selects continue_planning", () => {
    const workspaceDir = tempDir("cont-partial-plan");
    const dbDir = tempDir("cont-partial-plan-db");
    writeRel(workspaceDir, ".ef-harness/plans/ARCHITECTURE.md", "# Architecture\n");
    writeRel(workspaceDir, ".ef-harness/plans/features/F-Tasks.json", "{}");
    writeRel(workspaceDir, ".ef-harness/plans/tasks/001-tasks.md", "# Task 1\n");

    const report = analyzeProjectContinuation({
      projectId: "proj-plan",
      workItemId: "wi-1",
      title: "PartialPlanApp",
      phase: "planning",
      workspaceDir,
      stateDbPath: path.join(dbDir, "state.db"),
      stateDb: makeMockStateDb({
        nodes: [
          { id: "F-Tasks", kind: "feature", fields: { status: "settled", arch_role: "feature" } },
          { id: "F-Undo", kind: "feature", fields: { status: "settled", arch_role: "feature" } },
          { id: "F-Storage", kind: "feature", fields: { status: "settled", arch_role: "feature" } },
          { id: "C-Task", kind: "contract", fields: { status: "settled", arch_role: "contract" } },
        ],
        meta: {
          skeleton_locked: "true",
          pipeline_plan_snapshot: makePlanSnapshot(
            [{ id: "F-Tasks", title: "Tasks" }],
            [
              { taskId: "t-1", featureId: "F-Tasks", writeScope: ["src/features/tasks/a.ts"] },
              { taskId: "t-2", featureId: "F-Tasks", writeScope: ["src/features/tasks/b.ts"] },
            ],
            "running",
          ),
        },
      }),
    });

    expect(report.architecturePct).toBe(100);
    expect(report.planningPct).toBeLessThan(100);
    expect(report.strategy).toBe("continue_planning");
    expect(report.planningGaps.join(" ")).toContain("1/3");
  });

  it("detects 100% architecture + 100% plan + 0% code (todo2 shape) and selects continue_coding", () => {
    const workspaceDir = tempDir("cont-todo2");
    const dbDir = tempDir("cont-todo2-db");
    writeRel(workspaceDir, ".ef-harness/plans/ARCHITECTURE.md", "# Architecture\n");
    writeRel(workspaceDir, ".ef-harness/plans/master-plan.md", "# Master Plan\n");
    writeRel(workspaceDir, ".ef-harness/plans/features/F-Storage.json", "{}");
    writeRel(workspaceDir, ".ef-harness/plans/features/F-Tasks.json", "{}");
    writeRel(workspaceDir, ".ef-harness/plans/tasks/001-storage.md", "# Task 1\n");
    writeRel(workspaceDir, ".ef-harness/plans/tasks/002-tasks.md", "# Task 2\n");
    // Generated test harness files must NOT count as unmapped source code!
    writeRel(workspaceDir, "features/F-Tasks/journey.test.mjs", "// test\n");

    const report = analyzeProjectContinuation({
      projectId: "proj-todo2",
      workItemId: "wi-1",
      title: "todo2",
      phase: "plan_preview",
      workspaceDir,
      stateDbPath: path.join(dbDir, "state.db"),
      stateDb: makeMockStateDb({
        nodes: [
          { id: "feature.wi_project", kind: "feature", fields: {} },
          { id: "phase0-foundation", kind: "feature", fields: { arch_role: "feature" } },
          { id: "F-Storage", kind: "feature", fields: { status: "settled", arch_role: "feature" } },
          { id: "F-Tasks", kind: "feature", fields: { status: "settled", arch_role: "feature" } },
          { id: "C-Store", kind: "contract", fields: { status: "settled", arch_role: "contract" } },
        ],
        runtimeTasks: [
          { task: "storage-service", state: "READY" },
          { task: "tasks-store", state: "PENDING" },
        ],
        meta: {
          skeleton_locked: "true",
          pipeline_plan_snapshot: makePlanSnapshot(
            [
              { id: "F-Storage", title: "Storage" },
              { id: "F-Tasks", title: "Tasks" },
            ],
            [
              { taskId: "storage-service", featureId: "F-Storage", writeScope: ["src/features/storage/service.ts"] },
              { taskId: "tasks-store", featureId: "F-Tasks", writeScope: ["src/features/tasks/store.ts"] },
            ],
          ),
        },
      }),
    });

    expect(report.architecturePct).toBe(100);
    expect(report.planningPct).toBe(100);
    expect(report.codePct).toBe(0);
    expect(report.strategy).toBe("continue_coding");
    expect(report.codeMapping.unmappedCodeFiles).toEqual([]);
    expect(report.codeMapping.missingPlannedFiles).toEqual([
      "src/features/storage/service.ts",
      "src/features/tasks/store.ts",
    ]);
  });

  it("detects 100% architecture + 100% plan + 100% code and selects verify_and_maintain", () => {
    const workspaceDir = tempDir("cont-done");
    const dbDir = tempDir("cont-done-db");
    writeRel(workspaceDir, ".ef-harness/plans/ARCHITECTURE.md", "# Architecture\n");
    writeRel(workspaceDir, ".ef-harness/plans/master-plan.md", "# Master Plan\n");
    writeRel(workspaceDir, ".ef-harness/plans/features/F-Tasks.json", "{}");
    writeRel(workspaceDir, ".ef-harness/plans/tasks/001-tasks.md", "# Task 1\n");
    writeRel(workspaceDir, "src/features/tasks/store.ts");

    const report = analyzeProjectContinuation({
      projectId: "proj-done",
      workItemId: "wi-1",
      title: "DoneApp",
      phase: "done",
      workspaceDir,
      stateDbPath: path.join(dbDir, "state.db"),
      stateDb: makeMockStateDb({
        nodes: [
          { id: "F-Tasks", kind: "feature", fields: { status: "settled", arch_role: "feature" } },
          { id: "C-Task", kind: "contract", fields: { status: "settled", arch_role: "contract" } },
        ],
        runtimeTasks: [{ task: "tasks-store", state: "ACCEPTED" }],
        meta: {
          skeleton_locked: "true",
          pipeline_plan_snapshot: makePlanSnapshot(
            [{ id: "F-Tasks", title: "Tasks" }],
            [{ taskId: "tasks-store", featureId: "F-Tasks", writeScope: ["src/features/tasks/store.ts"] }],
          ),
        },
      }),
    });

    expect(report.architecturePct).toBe(100);
    expect(report.planningPct).toBe(100);
    expect(report.codePct).toBe(100);
    expect(report.strategy).toBe("verify_and_maintain");
    expect(report.codeMapping.missingPlannedFiles).toEqual([]);
    expect(report.codeMapping.existingPlannedFiles).toEqual(["src/features/tasks/store.ts"]);
  });

  it("matches glob writeScopes (e.g. src/auth/**) so files inside planned globs are NOT flagged as unmapped", () => {
    const workspaceDir = tempDir("cont-glob");
    const dbDir = tempDir("cont-glob-db");
    writeRel(workspaceDir, ".ef-harness/plans/ARCHITECTURE.md", "# Architecture\n");
    writeRel(workspaceDir, ".ef-harness/plans/master-plan.md", "# Master Plan\n");
    writeRel(workspaceDir, ".ef-harness/plans/features/F-Auth.json", "{}");
    writeRel(workspaceDir, ".ef-harness/plans/tasks/001-auth.md", "# Task 1\n");
    writeRel(workspaceDir, "src/auth/session.ts");
    writeRel(workspaceDir, "src/auth/middleware/guard.ts");

    const report = analyzeProjectContinuation({
      projectId: "proj-glob",
      workItemId: "wi-1",
      title: "GlobApp",
      phase: "building",
      workspaceDir,
      stateDbPath: path.join(dbDir, "state.db"),
      stateDb: makeMockStateDb({
        nodes: [
          { id: "F-Auth", kind: "feature", fields: { status: "settled", arch_role: "feature" } },
          { id: "C-Auth", kind: "contract", fields: { status: "settled", arch_role: "contract" } },
        ],
        runtimeTasks: [{ task: "auth-core", state: "READY" }],
        meta: {
          skeleton_locked: "true",
          pipeline_plan_snapshot: makePlanSnapshot(
            [{ id: "F-Auth", title: "Auth" }],
            [{ taskId: "auth-core", featureId: "F-Auth", writeScope: ["src/auth/**"] }],
          ),
        },
      }),
    });

    expect(report.architecturePct).toBe(100);
    expect(report.codeMapping.unmappedCodeFiles).toEqual([]);
    expect(report.codeMapping.existingPlannedFiles).toEqual([
      "src/auth/middleware/guard.ts",
      "src/auth/session.ts",
    ]);
  });
});

// EF_BACKEND_PLAN N7: the finished design lives in the database; its exported files are only a copy.
describe("a finished plan whose files were deleted", () => {
  it("stays at architecture 100% and plan 100%, so nothing is redesigned", () => {
    const workspaceDir = tempDir("no-plan-files");
    const stateDb = makeMockStateDb({
      nodes: [
        { id: "F-Tasks", kind: "feature", fields: { arch_role: "feature" } },
        { id: "contract:tasks", kind: "contract", fields: {} },
      ],
      meta: {
        skeleton_locked: "true",
        pipeline_plan_snapshot: makePlanSnapshot(
          [{ id: "F-Tasks", title: "Tasks" }],
          [{ taskId: "T-1", featureId: "F-Tasks", writeScope: ["src/tasks.ts"] }],
        ),
      },
    });

    const report = analyzeProjectContinuation({
      projectId: "p",
      workItemId: "wi-1",
      title: "todo",
      phase: "plan_ready",
      workspaceDir,
      stateDbPath: path.join(workspaceDir, "state.db"),
      stateDb,
    });

    expect(report.architecturePct).toBe(100);
    expect(report.planningPct).toBe(100);
    expect(report.strategy).toBe("continue_coding");
    expect(report.stats.hasArchitectureMd).toBe(false);
  });
});
