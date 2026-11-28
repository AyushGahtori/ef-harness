import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bindTaskLeases, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import {
  KnowledgePacketSlicer,
  SqliteSliceGraph,
  createSliceDatabase,
  insertNode,
  insertRuntime,
  type ProjectPrefix,
} from "@ef-harness/planner";
import { HarnessRunEngine } from "@ef-harness/sandbox";
import { afterEach, describe, expect, it } from "vitest";
import {
  compileBriefWithSweepMap,
  PostSweepBriefSymbolUpdater,
} from "../../src/sweep-guards/post-sweep-brief-symbol-updater.js";
import { DeterministicCodemodRunner } from "../../src/sweeps/deterministic-codemod-runner.js";
import { createProductionCodemodBackend } from "../../src/sweeps/codemod-backends.js";
import { HarnessRunSandbox } from "../../src/sweeps/harness-run-sandbox.js";
import { readRepositoryHead } from "../../src/sweeps/repository-head.js";
import { SweepLeaseCoordinator } from "../../src/sweeps/sweep-lease-coordinator.js";
import { TaskLeaseSweepAdapter } from "../../src/sweeps/task-lease-adapter.js";
import { investigationModules } from "../../src/index.js";

const open: ProjectStateDb[] = [];
const dirs: string[] = [];

afterEach(() => {
  while (open.length > 0) open.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("sweep path leases and briefs", () => {
  it("stores a promoted sweep lease as granted", () => {
    const state = useState();
    const coordinator = new SweepLeaseCoordinator({
      leases: new TaskLeaseSweepAdapter(bindTaskLeases(state), state),
    });
    coordinator.acquirePathLease({
      leaseId: "L-sweep",
      sweepTask: "S-sweep",
      scope: { kind: "globs", globs: ["src/app/**"] },
      now: 10,
    });
    const promoted = coordinator.promoteSweepIntentToExclusive("L-sweep");
    expect(promoted).toEqual({ granted: true, mode: "granted", blockedBy: null });
    const mode = text(
      state.writer.get("SELECT mode FROM path_leases WHERE id = ?", ["L-sweep"]),
      "mode",
    );
    expect(mode).toBe("granted");
    const illegal = state.writer.get(
      "SELECT count(*) AS n FROM path_leases WHERE mode NOT IN ('intent', 'granted')",
    );
    expect(text(illegal, "n")).toBe("0");
  });

  it("persists READY and BLOCKED symbol maps and leaves other tasks unchanged", () => {
    const state = useState();
    seedTask(state, "T-ready", "READY", "F-open", "src/components/OrderCard.tsx");
    seedFeature(state, "F-blocked", "BLOCKED");
    seedTask(state, "T-held", "CODING", "F-blocked", "src/components/OrderCard.tsx");
    seedTask(state, "T-coding", "CODING", "F-open", "src/components/OrderCard.tsx");
    const updater = new PostSweepBriefSymbolUpdater({ state, now: () => 40 });
    const entry = {
      sweepId: "sweep-meal-order",
      pathMappings: { "src/components/OrderCard.tsx": "src/components/MealOrderCard.tsx" },
      symbolMappings: { OrderCard: "MealOrderCard" },
      persistedExclusions: ["order_items"],
    };
    const applied = updater.applyToReadyAndBlocked(entry);
    expect(applied.updated).toBe(2);
    expect(scopeOf(state, "T-ready")).toBe("src/components/MealOrderCard.tsx");
    expect(scopeOf(state, "T-held")).toBe("src/components/MealOrderCard.tsx");
    expect(scopeOf(state, "T-coding")).toBe("src/components/OrderCard.tsx");
    expect(text(state.writer.get("SELECT text FROM nodes WHERE id = ?", ["T-ready"]), "text")).toContain(
      "[RECENT SWEEP SYMBOL MAP]",
    );
    expect(text(state.writer.get("SELECT text FROM nodes WHERE id = ?", ["T-coding"]), "text")).toBe("");
    state.close();
    open.pop();
    const reopened = openProjectStateDb({
      projectId: "sweep-reopen",
      rootDir: stateRoot(state),
      appVersion: "0.0.0",
    });
    open.push(reopened);
    const row = reopened.writer.get(
      "SELECT new_symbol FROM sweep_symbol_maps WHERE sweep_id = ? AND old_symbol = ?",
      ["sweep-meal-order", "OrderCard"],
    );
    expect(text(row, "new_symbol")).toBe("MealOrderCard");
  });

  it("puts the symbol map on a KnowledgePacketSlicer brief", () => {
    const db = createSliceDatabase();
    insertNode(db, { id: "T-Api", kind: "task", title: "T-Api", text: "Edit the card" });
    insertRuntime(db, { task: "T-Api", feature: "F-Orders", level: "junior" });
    const project: ProjectPrefix = {
      projectId: "cafe",
      stackOverview: "typescript node sqlite",
      universalRules: ["integer money"],
    };
    const header = new PostSweepBriefSymbolUpdater().buildCompactHeader({
      sweepId: "sweep-meal-order",
      pathMappings: { "src/OrderCard.tsx": "src/MealOrderCard.tsx" },
      symbolMappings: { OrderCard: "MealOrderCard" },
      persistedExclusions: ["order_items"],
    });
    const text = compileBriefWithSweepMap({
      slicer: new KnowledgePacketSlicer(),
      graph: new SqliteSliceGraph(db).neighborhood("T-Api"),
      project,
      header,
    });
    expect(text).toContain("[RECENT SWEEP SYMBOL MAP]");
    expect(text).toContain("MealOrderCard");
  });

  it("leaves files untouched when a sandboxed codemod dry-run is requested", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "ef-sweep-dry-"));
    dirs.push(root);
    const file = path.join(root, "module.ts");
    const source = "export function getUser() { return 1; }\n";
    writeFileSync(file, source, "utf8");
    const engine = new HarnessRunEngine({ artifactRoot: path.join(root, "artifacts") });
    try {
      const runner = new DeterministicCodemodRunner({
        sandbox: new HarnessRunSandbox(engine, "sweep-dry"),
        codemods: createProductionCodemodBackend(),
      });
      const preview = await runner.runStep(root, {
        engine: "ts-morph",
        scopeGlobs: ["rename:getUser->getAccount", "*.ts"],
        dryRun: true,
      });
      expect(preview.ok).toBe(true);
      if (preview.ok) expect(preview.applied).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(source);
      const calls: string[][] = [];
      const recording = new DeterministicCodemodRunner({
        sandbox: {
          run: async (_cwd, command, args) => {
            calls.push([command, ...args]);
            return { exitCode: 0, stdout: "", stderr: "" };
          },
        },
        codemods: createProductionCodemodBackend(),
      });
      const skipped = await recording.runStep(root, {
        engine: "jscodeshift",
        scopeGlobs: ["transform.js"],
        dryRun: true,
      });
      expect(skipped).toMatchObject({ ok: true, applied: false });
      expect(calls.some((argv) => argv.includes("transform.js"))).toBe(false);
      expect(readFileSync(file, "utf8")).toBe(source);
    } finally {
      engine.close();
    }
  });

  it("reads HEAD through the git engine and exports sweep modules", async () => {
    const repo = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "..", "..");
    const head = await readRepositoryHead(repo);
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    expect(investigationModules.sweeps.SweepOrchestrator).toBeTypeOf("function");
    expect(investigationModules["sweep-guards"].PostSweepBriefSymbolUpdater).toBeTypeOf("function");
    expect(investigationModules.pipeline.MysteryBugInvestigationPipeline).toBeTypeOf("function");
    expect(investigationModules.localization.FlakeSafeGitBisector).toBeTypeOf("function");
  });
});

const roots = new Map<ProjectStateDb, string>();

function useState(): ProjectStateDb {
  const rootDir = mkdtempSync(path.join(tmpdir(), "ef-sweep-state-"));
  dirs.push(rootDir);
  const state = openProjectStateDb({ projectId: "sweep-reopen", rootDir, appVersion: "0.0.0" });
  roots.set(state, rootDir);
  open.push(state);
  return state;
}

function stateRoot(state: ProjectStateDb): string {
  const root = roots.get(state);
  if (!root) throw new Error("missing state root");
  return root;
}

function seedFeature(state: ProjectStateDb, id: string, featureState: string): void {
  const rev = nextRev(state);
  state.writer.run(
    "INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES (?, ?, 'planner', 'test', 0)",
    [`CS-${id}`, rev],
  );
  state.writer.run(
    `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
     VALUES (?, 'feature', 1, ?, ?, '', '{}', ?, ?, ?)`,
    [id, `h-${id}`, id, `CS-${id}`, rev, rev],
  );
  state.writer.run(
    "INSERT INTO feature_runtime(feature, state, epoch, updated_rev) VALUES (?, ?, 0, ?)",
    [id, featureState, rev],
  );
}

function seedTask(state: ProjectStateDb, id: string, taskState: string, feature: string, scope: string): void {
  const rev = nextRev(state);
  state.writer.run(
    "INSERT INTO change_sets(id, rev, origin, author, created_at) VALUES (?, ?, 'planner', 'test', 0)",
    [`CS-${id}`, rev],
  );
  state.writer.run(
    `INSERT INTO nodes(id, kind, version, content_hash, title, text, fields, change_set, created_rev, updated_rev)
     VALUES (?, 'task', 1, ?, ?, '', '{}', ?, ?, ?)`,
    [id, `h-${id}`, id, `CS-${id}`, rev, rev],
  );
  state.writer.run(
    "INSERT INTO task_runtime(task, feature, state, level, updated_rev) VALUES (?, ?, ?, 'Mid', ?)",
    [id, feature, taskState, rev],
  );
  state.writer.run("INSERT INTO task_scopes(task, path_prefix) VALUES (?, ?)", [id, scope]);
}

function nextRev(state: ProjectStateDb): number {
  return Number(text(state.writer.get("SELECT COALESCE(MAX(rev), 0) AS rev FROM change_sets"), "rev")) + 1;
}

function scopeOf(state: ProjectStateDb, task: string): string {
  return text(state.writer.get("SELECT path_prefix FROM task_scopes WHERE task = ?", [task]), "path_prefix");
}

function text(row: unknown, key: string): string {
  if (typeof row !== "object" || row === null || !(key in row)) return "";
  const value = (row as Record<string, unknown>)[key];
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return "";
}
