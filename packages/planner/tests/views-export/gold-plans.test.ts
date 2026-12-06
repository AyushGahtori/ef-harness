import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { collectSlice } from "../../src/slicer/collect.js";
import { buildWorkerBriefPacket } from "../../src/slicer/packet.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import { renderSchemaSql } from "../../src/views-export/gold-plans/render-schema-sql.js";
import type { SliceGraph, SliceNode } from "../../src/slicer/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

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

  it("re-exports the saved SwipeMatch checkpoint without calling a model", () => {
    const live = "C:/Users/Ayush/AppData/Local/EFHarness/projects/proj-79be44318ea9e0ed/dev-checkpoints/WI-PROJECT.json";
    const plans = "C:/Users/Ayush/AppData/Local/EFHarness/workspaces/default/.ef-harness/plans/features";
    if (!fs.existsSync(live) || !fs.existsSync(plans)) return;
    const checkpoint = JSON.parse(fs.readFileSync(live, "utf8")) as {
      stages: {
        architecture: {
          accepted: {
            nodes: Array<{ id: string; kind: string; title: string; text: string; status: string; fields: Record<string, unknown> }>;
            synthesis?: { lastDraftRaw?: string };
          };
        };
      };
    };
    const featurePlans = fs.readdirSync(plans).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(plans, name), "utf8")) as unknown);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-"));
    dirs.push(dir);
    const draftRaw = checkpoint.stages.architecture.accepted.synthesis?.lastDraftRaw;
    renderGoldPlanPack(dir, {
      nodes: checkpoint.stages.architecture.accepted.nodes,
      draft: typeof draftRaw === "string" ? JSON.parse(draftRaw) as unknown : null,
      featurePlans,
      tasks: [],
    });
    const architecture = fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8");
    const tasks = fs.readFileSync(path.join(dir, "IMPLEMENTATION_TASKS.md"), "utf8");
    const sql = fs.readFileSync(path.join(dir, "schema.sql"), "utf8");
    expect(architecture).toContain("entity:AccountDeletionRequest");
    expect(architecture).toContain("Next.js");
    expect(fs.existsSync(path.join(dir, "tasks--2.md"))).toBe(false);
    expect(tasks).toContain("#### Scope And Implementation Requirements");
    expect(tasks).toContain("Task 001");
    expect(tasks).not.toContain("Task 048");
    expect(tasks).not.toContain("apply the settled rule and show a confirmation status");
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    db.close();
    for (const name of ["context.mmd", "data-flow.mmd", "state-machine.mmd", "architecture-overview.mmd", "dependency-graph.mmd"]) {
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
