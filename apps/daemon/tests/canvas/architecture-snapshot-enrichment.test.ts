import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph, closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  closeOpenProjectStateDbs();
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows handle release delay
    }
  }
});

describe("CanvasDaemonSession.architectureSnapshot enrichment", () => {
  it("enriches feature nodes with live task_runtime states, includes real decisions/conflicts, detects greenfield vs brownfield, and preserves real edges", async () => {
    const rootDir = makeTempDir("ef-canvas-snap-");
    const profileDir = makeTempDir("ef-canvas-profile-");
    const state = openProjectStateDb({ rootDir, projectId: "proj-canvas-test" });
    const session = openCanvasDaemonSession({ state, profileDir });
    const kg = bindKnowledgeGraph(state);

    // Publish base architecture revision (features, entity, screen, event)
    session.publishArchitectureRevision({
      revisionId: "rev-1",
      projectId: "proj-canvas-test",
      viewLevel: 4,
      nodes: [
        { id: "F-Tasks", kind: "feature", title: "Task Management", text: "Manage tasks", fields: { arch_role: "feature" } },
        { id: "F-About", kind: "feature", title: "About Page", text: "Static info", fields: { arch_role: "feature" } },
        { id: "ent-task", kind: "entity", title: "Task Record", text: "Stored task", fields: { arch_role: "entity" } },
        { id: "scr-home", kind: "arch_node", title: "Task List Page", text: "Main screen", fields: { arch_role: "screen", route: "/" } },
      ],
      edges: [{ src: "F-Tasks", type: "consumes_contract", dst: "ent-task" }],
    });

    // Add real decision (delegated), conflict, task, and real state.db edge (F-Tasks -> scr-home)
    kg.commitChangeSet({
      origin: "planner",
      author: "test",
      summary: "add decisions, tasks, and links",
      nodes: [
        {
          op: "create",
          id: "dec-delegated",
          kind: "decision",
          title: "Use local storage",
          text: "Delegated storage choice",
          status: "active",
          fields: { basis: "delegated", options: ["LocalStorage", "IndexedDB"] },
        },
        {
          op: "create",
          id: "dec-conflict",
          kind: "decision",
          title: "Sort order clash",
          text: "Two features disagree on default sort",
          status: "active",
          fields: { conflict: true, basis: "proposed" },
        },
        {
          op: "create",
          id: "task-1",
          kind: "task",
          title: "Implement task list",
          text: "Build task list UI",
          status: "active",
          fields: { feature: "F-Tasks" },
        },
        {
          op: "create",
          id: "task-2",
          kind: "task",
          title: "Implement about page",
          text: "Build about page",
          status: "active",
          fields: { feature: "F-About" },
        },
      ],
      edges: [
        { op: "create", src: "F-Tasks", type: "documents", dst: "scr-home" },
        { op: "create", src: "dec-conflict", type: "cites", dst: "F-Tasks" },
      ],
    });

    // Seed task_runtime rows: F-Tasks is CODING (working), F-About is ACCEPTED (done)
    state.writer
      .prepare(
        `INSERT OR REPLACE INTO task_runtime (task, feature, level, state, epoch, holder_attempt, lease_expires_at, submission_pending, updated_rev)
         VALUES (:task, :feature, :level, :state, 1, NULL, NULL, 0, 1)`,
      )
      .run({ task: "task-1", feature: "F-Tasks", level: "L2", state: "CODING" });
    state.writer
      .prepare(
        `INSERT OR REPLACE INTO task_runtime (task, feature, level, state, epoch, holder_attempt, lease_expires_at, submission_pending, updated_rev)
         VALUES (:task, :feature, :level, :state, 1, NULL, NULL, 0, 1)`,
      )
      .run({ task: "task-2", feature: "F-About", level: "L1", state: "ACCEPTED" });

    const snap = session.architectureSnapshot(4);
    expect(snap.hasExistingCode).toBe(false);
    expect(snap.revision).not.toBeNull();

    const byId = new Map(snap.revision!.nodes.map((n) => [n.id, n]));
    // Gap 1: live build states attached to feature nodes
    expect(byId.get("F-Tasks")?.fields.task_state).toBe("working");
    expect(byId.get("F-About")?.fields.task_state).toBe("done");

    // Gap 2: real delegated & conflict decisions included with real options
    expect(byId.get("dec-delegated")?.fields.basis).toBe("delegated");
    expect(byId.get("dec-delegated")?.fields.options).toEqual(["LocalStorage", "IndexedDB"]);
    expect(byId.get("dec-conflict")?.fields.conflict).toBe(true);

    // Gap 4: real state.db edges survive; no fake edge invented between F-About and ent-task
    const edgeKeys = new Set(snap.revision!.edges.map((e) => `${e.src}->${e.type}->${e.dst}`));
    expect(edgeKeys.has("F-Tasks->consumes_contract->ent-task")).toBe(true);
    expect(edgeKeys.has("F-Tasks->documents->scr-home")).toBe(true);
    expect(edgeKeys.has("dec-conflict->cites->F-Tasks")).toBe(true);
    expect(snap.revision!.edges.some((e) => e.src === "F-About" || e.dst === "F-About")).toBe(false);

    // Gap 3: once an observed/brownfield node exists, hasExistingCode flips to true
    kg.commitChangeSet({
      origin: "planner",
      author: "test",
      summary: "add observed module",
      nodes: [
        {
          op: "create",
          id: "mod-legacy",
          kind: "arch_node",
          title: "Legacy Router",
          text: "Existing router",
          status: "active",
          fields: { arch_role: "module", basis: "observed", layer: "today" },
        },
      ],
    });
    const snap2 = session.architectureSnapshot(4);
    expect(snap2.hasExistingCode).toBe(true);

    await session.close();
  });
});
