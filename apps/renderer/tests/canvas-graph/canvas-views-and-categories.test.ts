import { describe, expect, it } from "vitest";
import { projectCanvasNode } from "../../src/canvas/graph/state-db-node.js";
import type { CanonicalGraphEdge, CanonicalGraphNode } from "../../src/canvas/graph/types.js";
import {
  classifyNode,
  isConflictNode,
  isDelegatedNode,
  isOpenDecisionNode,
  nodeVisibleAtCanvasLevel,
  plainNodeTitle,
} from "../../src/canvas/categories.js";
import { parseMermaidFlowchart } from "../../src/canvas/mermaid-to-flow.js";
import { buildDecisionsView, buildFocusView, buildOverviewView } from "../../src/canvas/view-builders.js";

function makeNode(
  id: string,
  kind: string,
  title: string,
  fields: Record<string, unknown> = {},
  status: CanonicalGraphNode["status"] = "active",
): CanonicalGraphNode {
  return projectCanvasNode({ id, kind, title, text: `${title} description`, status, fields });
}

describe("Canvas categories, Mermaid parser, and 5-view builders", () => {
  it("classifies roles accurately, strips raw prefixes, and keeps open questions separate from conflicts", () => {
    const seam = makeNode("seam:auth-api", "arch_node", "seam: Auth API", { arch_role: "seam" });
    const openQ = makeNode("q-1", "arch_node", "Choose export format", { arch_role: "open_question" });
    const conflict = makeNode("c-1", "decision", "Retention policy clash", { conflict: true });
    const delegated = makeNode("d-1", "decision", "Use SQLite", { basis: "delegated" });
    const unknown = makeNode("u-1", "arch_node", "Custom note (arch_node)", { arch_role: "mystery_role" });

    expect(classifyNode(seam)).toBe("seams");
    expect(plainNodeTitle(seam)).toBe("Auth API");
    expect(plainNodeTitle(unknown)).toBe("Custom note");
    expect(classifyNode(unknown)).toBe("more");

    // Open question is NOT a conflict
    expect(isOpenDecisionNode(openQ)).toBe(true);
    expect(isConflictNode(openQ)).toBe(false);
    expect(isConflictNode(conflict)).toBe(true);
    expect(isOpenDecisionNode(conflict)).toBe(false);
    expect(isDelegatedNode(delegated)).toBe(true);
  });

  it("enforces Section 7 semantic zoom levels 1..4", () => {
    const feat = makeNode("F-1", "feature", "Expenses", { arch_role: "feature" });
    const mod = makeNode("M-1", "arch_node", "Ledger Engine", { arch_role: "module" });
    const ent = makeNode("E-1", "entity", "Expense", { arch_role: "entity" });
    const tool = makeNode("T-1", "arch_node", "Vitest", { arch_role: "stack" });

    expect(nodeVisibleAtCanvasLevel(feat, 1)).toBe(true);
    expect(nodeVisibleAtCanvasLevel(mod, 1)).toBe(false);
    expect(nodeVisibleAtCanvasLevel(mod, 2)).toBe(true);
    expect(nodeVisibleAtCanvasLevel(ent, 2)).toBe(false);
    expect(nodeVisibleAtCanvasLevel(ent, 3)).toBe(true);
    expect(nodeVisibleAtCanvasLevel(tool, 3)).toBe(false);
    expect(nodeVisibleAtCanvasLevel(tool, 4)).toBe(true);
  });

  it("parses Mermaid flowcharts into React Flow nodes matched to real design nodes and falls back on non-flowcharts", () => {
    const designNodes = [
      makeNode("F-Ledger", "feature", "Expense Ledger", { arch_role: "feature" }),
      makeNode("E-Tx", "entity", "Transaction Store", { arch_role: "entity" }),
    ];
    const parsed = parseMermaidFlowchart(
      `flowchart LR
        User[Account Owner] -->|adds expense| F-Ledger[Expense Ledger]
        F-Ledger -->|writes| E-Tx[Transaction Store]`,
      designNodes,
    );
    expect(parsed.parsed).toBe(true);
    expect(parsed.nodes.length).toBe(3);
    expect(parsed.edges.length).toBe(2);
    expect(parsed.edges[0]?.label).toBe("adds expense");
    expect(parsed.nodes.find((n) => n.id === "F-Ledger")?.matchedNode?.id).toBe("F-Ledger");

    const fallback = parseMermaidFlowchart("sequenceDiagram\n  Alice->>Bob: Hi", designNodes);
    expect(fallback.parsed).toBe(false);
  });

  it("builds Overview, Focus, and Decisions views with distinct non-overlapping card positions and handles 300 nodes", () => {
    const nodes: CanonicalGraphNode[] = [
      makeNode("scr-1", "arch_node", "Dashboard", { arch_role: "screen", route: "/" }),
      makeNode("F-1", "feature", "Expense Tracking", { arch_role: "feature", task_state: "working" }),
      makeNode("ent-1", "entity", "Expense", { arch_role: "entity" }),
      makeNode("seam-1", "arch_node", "seam: CSV Exporter", { arch_role: "seam" }),
      makeNode("c-1", "decision", "Currency rounding clash", { conflict: true }),
      makeNode("d-1", "decision", "Local storage default", { basis: "delegated" }),
      makeNode("diagram:context", "arch_node", "Context", {
        arch_role: "diagram",
        mermaid: "flowchart LR\n  User --> App",
      }),
    ];
    const edges: CanonicalGraphEdge[] = [
      { src: "scr-1", type: "triggers", dst: "F-1" },
      { src: "F-1", type: "writes", dst: "ent-1" },
      { src: "ent-1", type: "exposes", dst: "seam-1" },
      { src: "c-1", type: "contradicts", dst: "F-1" },
    ];

    const overview = buildOverviewView({
      allNodes: nodes,
      allEdges: edges,
      semanticLevel: 4,
      statusFilter: "all",
      brownfieldLayer: "both",
      selectedIds: new Set(),
      searchMatchIds: new Set(),
      searchActive: false,
      impactHighlightIds: new Set(),
      pinnedPositions: new Map(),
      onOpenDiagram: () => undefined,
    });
    const cards = overview.nodes.filter((n) => n.type === "designCard");
    expect(cards.length).toBe(6);
    expect(overview.nodes.some((n) => n.type === "diagramThumb")).toBe(true);
    // Distinct positions
    const posSet = new Set(cards.map((c) => `${c.position.x},${c.position.y}`));
    expect(posSet.size).toBe(cards.length);

    const focus = buildFocusView("F-1", nodes, edges, {
      selectedIds: new Set(["F-1"]),
      semanticLevel: 4,
      impactHighlightIds: new Set(),
    });
    const focusIds = new Set(focus.nodes.map((n) => n.id));
    expect(focusIds.has("F-1")).toBe(true);
    expect(focusIds.has("scr-1")).toBe(true);
    expect(focusIds.has("ent-1")).toBe(true);
    expect(focusIds.has("seam-1")).toBe(true);
    expect(focusIds.has("d-1")).toBe(false); // unrelated node hidden

    const decisions = buildDecisionsView(nodes, edges, {
      selectedIds: new Set(),
      semanticLevel: 4,
      impactHighlightIds: new Set(),
    });
    expect(decisions.decisionCounts).toEqual({ conflicts: 1, open: 0, delegated: 1, seams: 1 });

    // 300-node stress test
    const bigNodes: CanonicalGraphNode[] = Array.from({ length: 300 }, (_, i) =>
      makeNode(`N-${String(i)}`, i % 3 === 0 ? "feature" : "arch_node", `Node ${String(i)}`, {
        arch_role: i % 3 === 0 ? "feature" : i % 3 === 1 ? "module" : "entity",
      }),
    );
    const t0 = performance.now();
    const bigOverview = buildOverviewView({
      allNodes: bigNodes,
      allEdges: [],
      semanticLevel: 4,
      statusFilter: "all",
      brownfieldLayer: "both",
      selectedIds: new Set(),
      searchMatchIds: new Set(),
      searchActive: false,
      impactHighlightIds: new Set(),
      pinnedPositions: new Map(),
      onOpenDiagram: () => undefined,
    });
    expect(bigOverview.nodes.filter((n) => n.type === "designCard").length).toBe(300);
    expect(performance.now() - t0).toBeLessThan(250);
  });

  it("parses production .mmd flowcharts with YAML frontmatter, subgraphs, hexagons and classDefs", () => {
    const prodDiagram = [
      "---",
      "title: Architecture overview — features, contracts and data stores",
      "---",
      "flowchart LR",
      '  subgraph FEAT["Features"]',
      '    F_TaskList["Task list core"]',
      "  end",
      '  subgraph CTR["Contracts"]',
      '    contract_list{{"GET /local/tasks"}}',
      "  end",
      '  subgraph DATA["Data stores"]',
      '    tasks[("tasks")]',
      "  end",
      "  F_TaskList -->|produces| contract_list",
      "  F_TaskList -->|owns| tasks",
      "  classDef core fill:#daeae4,stroke:#316d5b,color:#173b30,stroke-width:2px",
      "  class F_TaskList core",
    ].join("\n");
    const parsed = parseMermaidFlowchart(prodDiagram, [
      makeNode("F-TaskList", "feature", "Task list core"),
    ]);
    expect(parsed.parsed).toBe(true);
    expect(parsed.nodes.map((n) => n.id)).toEqual(["F_TaskList", "contract_list", "tasks"]);
    expect(parsed.nodes[1]?.label).toBe("GET /local/tasks");
    expect(parsed.nodes[0]?.matchedNode?.id).toBe("F-TaskList");
    expect(parsed.edges).toHaveLength(2);
    expect(parsed.edges[0]?.label).toBe("produces");
  });
});
