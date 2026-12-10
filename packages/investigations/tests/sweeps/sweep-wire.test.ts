// covers: AREA-STEER — sweep path leases and briefs: stores a promoted sweep lease as granted
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bindTaskLeases, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import {
  KnowledgePacketSlicer,
  SqliteSliceGraph,
  createSliceDatabase,
  insertNode,
  insertRuntime,
  type ProjectPrefix,
} from "@ef-harness/planner";
import { afterEach, describe, expect, it } from "vitest";
import {
  compileBriefWithSweepMap,
  PostSweepBriefSymbolUpdater,
} from "../../src/sweep-guards/post-sweep-brief-symbol-updater.js";
import { SweepLeaseCoordinator } from "../../src/sweeps/sweep-lease-coordinator.js";
import { TaskLeaseSweepAdapter } from "../../src/sweeps/task-lease-adapter.js";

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
