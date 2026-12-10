// covers: AREA-PLAN — executes generated sqlite ddl
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { collectSlice } from "../../src/slicer/collect.js";
import { buildWorkerBriefPacket } from "../../src/slicer/packet.js";
import { readTaskFiles } from "../../src/plan-quality/task-files.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import { renderSchemaSql } from "../../src/views-export/gold-plans/render-schema-sql.js";
import type { SliceGraph, SliceNode } from "../../src/slicer/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function fixtureFeaturePlan(featureId: string, taskCount: number) {
  return {
    schema: "feature-planner@1",
    featureId,
    tasks: Array.from({ length: taskCount }, (_unused, index) => ({
      id: `${featureId.toLowerCase()}-task-${index + 1}`,
      goal: `Goal ${index + 1}`,
      writeScope: ["src/app.ts"],
      files: ["src/app.ts"],
      touches: [],
      requirementIds: [],
      dependsOn: [],
      level: "Mid",
      behaviors: [],
      taskType: "leaf",
      integrationSlot: null,
      contractIds: [],
      entityIds: [],
      checks: [],
    })),
    integration: null,
    journeyCheck: null,
  };
}

describe("gold plan pack", () => {
  it("executes generated sqlite ddl", () => {
    const sql = renderSchemaSql([
      {
        id: "entity:User",
        table: "users",
        owner: "F-Auth",
        columns: [
          { name: "id", type: "TEXT", nullable: false },
          { name: "email", type: "TEXT", nullable: false },
        ],
        relations: [],
      },
      {
        id: "entity:Order",
        table: "orders",
        owner: "F-Checkout",
        columns: [
          { name: "id", type: "TEXT", nullable: false },
          { name: "user_id", type: "TEXT", nullable: false },
        ],
        relations: [],
      },
    ]);
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'orders')").all();
    expect(tables).toHaveLength(2);
    db.close();
  });

  it("re-exports a saved checkpoint fixture without calling a model", () => {
    // A small checkpoint and feature plans built here. Nothing is read from the user's app data, so the result
    // depends only on this file. The fixture has fewer than 48 tasks, so the numbering stays below Task 048.
    const nodes = [
      { id: "entity:AccountDeletionRequest", kind: "entity", title: "AccountDeletionRequest", text: "Deletion request row", status: "active", fields: { arch_role: "entity", table: "account_deletion_requests", owner: "F-Deck", columns: [{ name: "id", type: "TEXT", nullable: false }] } },
      { id: "tech:next", kind: "tech", title: "Next.js", text: "Next.js App Router for the web client", status: "active", fields: {} },
    ];
    const featurePlans = [fixtureFeaturePlan("F-Deck", 3)];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-"));
    dirs.push(dir);
    renderGoldPlanPack(dir, { nodes: nodes as never, draft: { stack: [{ name: "Next.js", version: "15", boundary: "web client" }] } as never, featurePlans: featurePlans as never, tasks: [] });
    const architecture = fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8");
    const tasks = readTaskFiles(dir);
    const sql = fs.readFileSync(path.join(dir, "schema.sql"), "utf8");
    expect(architecture).toContain("docs/data-model.md");
    expect(fs.readFileSync(path.join(dir, "docs", "data-model.md"), "utf8")).toContain("### account_deletion_requests");
    expect(architecture).toContain("Next.js");
    expect(fs.existsSync(path.join(dir, "tasks--2.md"))).toBe(false);
    expect(tasks).toContain("#### Scope And Implementation Requirements");
    expect(tasks).toContain("Task 001");
    expect(tasks).not.toContain("Task 048");
    expect(tasks).not.toContain("apply the settled rule and show a confirmation status");
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    db.close();
    // No entity here declares a state machine, so no stub state diagram is written and nothing links to one.
    expect(fs.existsSync(path.join(dir, "diagrams", "state-machine.mmd"))).toBe(false);
    expect(architecture).not.toContain("state-machine.mmd");
    for (const name of ["context.mmd", "data-flow.mmd", "architecture-overview.mmd", "dependency-graph.mmd"]) {
      const body = fs.readFileSync(path.join(dir, "diagrams", name), "utf8");
      expect(body.split("\n").length).toBeLessThan(350);
    }
    expect(fs.existsSync(path.join(dir, "DECISIONS.md"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "features", "F-Deck.md"))).toBe(true);
  });
});

describe("worker brief collection", () => {
  it("keeps an entity reached by documents and a visible check two hops away", () => {
    const graph: SliceGraph = {
      taskId: "T1",
      featureId: "F-Deck",
      level: "mid",
      baseBranch: "main",
      baseCommit: "abc",
      epoch: 1,
      writeScope: ["src/features/deck/**"],
      readScope: ["src/**"],
      moduleCards: [],
      nodes: [
        node("T1", "task", "plan the deck"),
        node("LEAF-1", "spec_item", "a shopper loads the deck"),
        node("CHK-1", "check", "expect(res.status).toBe(200)", { feature: "F-Deck", visibility: "visible" }),
        node("CHK-SEAL", "check", "hidden", { feature: "F-Deck", visibility: "sealed" }),
        node("entity:Deck", "arch_node", "decks", { arch_role: "entity", table: "decks", columns: [{ name: "id", type: "TEXT", nullable: false }] }),
      ],
      edges: [
        edge("T1", "implements", "LEAF-1"),
        edge("CHK-1", "verifies", "LEAF-1"),
        edge("CHK-SEAL", "verifies", "LEAF-1"),
        edge("T1", "documents", "entity:Deck"),
      ],
    };
    const collected = collectSlice(graph, []);
    expect(collected.items.some((item) => item.kind === "entity" && item.text.includes("decks"))).toBe(true);
    expect(collected.items.some((item) => item.id === "CHK-1")).toBe(true);
    expect(collected.items.some((item) => item.id === "CHK-SEAL")).toBe(false);
    expect(collected.hiddenChecks).toBeGreaterThan(0);
    const packet = buildWorkerBriefPacket({
      level: "mid",
      must: collected.items.filter((item) => item.band === "must"),
      should: [],
      could: [],
      taskId: "T1",
      attemptId: null,
      epoch: 1,
      briefVersion: 1,
      baseBranch: "main",
      baseCommit: "HEAD",
      goal: "plan the deck",
      writeScope: graph.writeScope,
      readScope: graph.readScope,
      hiddenChecks: collected.hiddenChecks,
    });
    expect(packet.checks_visible).toContain("CHK-1");
    expect(packet.budget.usd).toBeGreaterThan(0);
    expect(packet.base.commit).not.toBe("0".repeat(40));
  });
});

function node(id: string, kind: string, text: string, fields: Record<string, unknown> = {}): SliceNode {
  return { id, kind, version: 1, contentHash: id, title: id, text, status: "active", fields };
}

function edge(src: string, type: string, dst: string) {
  return { src, type, dst, dstVersionPin: null };
}
