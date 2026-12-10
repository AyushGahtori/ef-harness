import { createElement, type ReactNode } from "react";
import { MermaidView } from "../MermaidView.js";
import { renderAccessibleCanvasList } from "./accessible-list-view.js";
import { h } from "./dom.js";
import { ReactFlowCanvasView } from "./react-flow-canvas-view.js";
import type { CanvasGraphSnapshot, GraphViewNode } from "./types.js";

const ZOOM_PILLS = ["Level 1", "Level 2", "Level 3", "Level 4"] as const;
const STATUS_FILTERS = [
  "All",
  "Open / Needs Decision",
  "Conflicts",
  "Chosen For You (Delegated)",
  "Working",
  "Held",
  "Done",
] as const;
const LAYER_TOGGLES = ["Today", "Change", "Both"] as const;

/**
 * The architecture diagrams as drawn pictures, not as the raw Mermaid text (BUG-021). Shown only when a visible diagram
 * node carries a source; a Canvas with none renders nothing here.
 */
export function renderDiagramsSection(nodes: readonly GraphViewNode[]): ReactNode {
  const diagrams = nodes.filter((node) => !node.dimmed && node.diagramSource !== undefined);
  if (diagrams.length === 0) return null;
  return h(
    "section",
    { "aria-label": "Diagrams" },
    ...diagrams.map((node) =>
      createElement(
        "figure",
        { key: node.id, "data-diagram-node": node.id },
        createElement("figcaption", null, node.label),
        createElement(MermaidView, { id: node.id, source: node.diagramSource ?? "" }),
      ),
    ),
  );
}

export function renderCanvasSurface(snapshot: CanvasGraphSnapshot): ReactNode {
  return h(
    "section",
    {
      "aria-label": "Architecture canvas",
      "data-semantic-level": String(snapshot.semanticLevel),
      "data-minimap": snapshot.minimapCollapsed ? "collapsed" : "expanded",
      "data-minimap-corner": "bottom-right",
      "data-search-armed": snapshot.searchArmed ? "true" : "false",
      "data-panning": snapshot.panning ? "true" : "false",
    },
    h("input", { type: "search", "aria-label": "Search canvas", defaultValue: "" }),
    h(
      "div",
      { role: "group", "aria-label": "Status filters" },
      ...STATUS_FILTERS.map((label) => h("button", { type: "button", "aria-label": label }, label)),
    ),
    h(
      "div",
      { role: "group", "aria-label": "Brownfield layer" },
      ...LAYER_TOGGLES.map((label) => h("button", { type: "button", "aria-label": label }, label)),
    ),
    h(
      "div",
      { role: "group", "aria-label": "Semantic zoom" },
      ...ZOOM_PILLS.map((label) => h("button", { type: "button", "aria-label": label }, label)),
    ),
    h("button", { type: "button", "aria-label": "Auto-arrange layout" }, "Auto-arrange layout"),
    h(
      "button",
      { type: "button", "aria-label": snapshot.minimapCollapsed ? "Show minimap" : "Hide minimap" },
      "Minimap",
    ),
    createElement(ReactFlowCanvasView, { snapshot }),
    renderDiagramsSection(snapshot.nodes),
    renderAccessibleCanvasList(snapshot.nodes),
  );
}
