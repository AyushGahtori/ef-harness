import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoizedCanvasNode } from "../../src/canvas/graph/canvas-node-component.js";
import { CanvasSearchAndFilterBar } from "../../src/canvas/graph/canvas-search-and-filter-bar.js";
import { projectCanvasGraph, sourcePlaceOf } from "../../src/canvas/graph/graph-projection.js";
import { SavedNodePositionStore } from "../../src/canvas/graph/saved-node-position-store.js";
import { SemanticZoomController } from "../../src/canvas/graph/semantic-zoom.js";
import type { GraphViewNode } from "../../src/canvas/graph/types.js";
import { node } from "./fixtures.js";
import { FixtureCanvasLayoutPersistence } from "./memory-ports.js";

function viewNode(partial: Partial<GraphViewNode>): GraphViewNode {
  return {
    id: "n-7",
    label: "Postgres service",
    kind: "brownfield_module",
    basis: "observed",
    dimmed: false,
    highlighted: false,
    conflictBubble: false,
    aggregateBadge: null,
    taskBadge: null,
    agentId: null,
    skeletonLocked: false,
    x: 0,
    y: 0,
    ...partial,
  };
}

describe("canvas nodes carry the source place they describe", () => {
  it("sourcePlaceOf reads fields.path and a positive integer fields.line", () => {
    const place = sourcePlaceOf(
      node({ id: "m1", kind: "brownfield_module", title: "schema", fields: { path: "db/schema.sql", line: 12 } }),
    );
    expect(place).toEqual({ filePath: "db/schema.sql", line: 12 });
  });

  it("a path with no usable line keeps only the file, with no line key", () => {
    const place = sourcePlaceOf(
      node({ id: "m2", kind: "brownfield_module", title: "app", fields: { path: "  src/App.tsx  ", line: 0 } }),
    );
    expect(place).toEqual({ filePath: "src/App.tsx" });
    expect("line" in place).toBe(false);
  });

  it("a record that names no file gives no keys at all", () => {
    expect(sourcePlaceOf(node({ id: "d1", kind: "decision", title: "d", fields: {} }))).toEqual({});
    expect(sourcePlaceOf(node({ id: "d2", kind: "decision", title: "d", fields: { path: "   " } }))).toEqual({});
  });

  it("projectCanvasGraph puts the place on a module node and never on a feature node", () => {
    const store = new SavedNodePositionStore(new FixtureCanvasLayoutPersistence());
    const snap = projectCanvasGraph({
      nodes: [
        node({ id: "F1", kind: "feature", title: "Orders", feature: "F1", phase: "build", fields: { path: "x.ts" } }),
        node({ id: "M1", kind: "brownfield_module", title: "Postgres", fields: { path: "db/schema.sql", line: 12 } }),
      ],
      edges: [],
      viewport: { x: 0, y: 0, zoom: 0.35 },
      zoomController: new SemanticZoomController(),
      positions: store,
      filters: new CanvasSearchAndFilterBar(),
      focusNodeId: null,
      focusNeighborhood: false,
    });
    const module = snap.nodes.find((item) => item.id === "M1");
    const feature = snap.nodes.find((item) => item.id === "F1");
    expect(module?.filePath).toBe("db/schema.sql");
    expect(module?.line).toBe(12);
    expect(feature).toBeDefined();
    expect(feature && "filePath" in feature).toBe(false);
    expect(feature && "line" in feature).toBe(false);
  });

  it("the canvas node element names its file and line in data attributes when they are known", () => {
    const html = renderToStaticMarkup(
      createElement(MemoizedCanvasNode, { node: viewNode({ filePath: "db/schema.sql", line: 12 }), theme: "light" }),
    );
    expect(html).toContain('data-node-id="n-7"');
    expect(html).toContain('data-file="db/schema.sql"');
    expect(html).toContain('data-line="12"');
  });

  it("without a known file the element has no data-file or data-line attribute", () => {
    const html = renderToStaticMarkup(createElement(MemoizedCanvasNode, { node: viewNode({}), theme: "light" }));
    expect(html).toContain('data-node-id="n-7"');
    expect(html).not.toContain("data-file");
    expect(html).not.toContain("data-line");
  });
});
