import { MarkerType } from "@xyflow/react";
import type {
  BrownfieldLayer,
  CanonicalGraphEdge,
  CanonicalGraphNode,
  CanvasStatusFilter,
  SemanticZoomLevel,
} from "./graph/types.js";
import {
  OVERVIEW_GROUPS,
  categorySpec,
  classifyNode,
  diagramKindOf,
  formatEdgeLabel,
  groupForCategory,
  isConflictNode,
  isDelegatedNode,
  isDiagramNode,
  isOpenDecisionNode,
  matchesStatusChip,
  nodeSubtitle,
  nodeVisibleAtCanvasLevel,
  plainNodeTitle,
} from "./categories.js";
import type { CanvasFlowNode, ContextLargeFlowNode, DesignCardFlowNode, DiagramThumbFlowNode, GroupContainerFlowNode } from "./nodes.js";
import type { DesignFlowEdge } from "./edges.js";
import { parseMermaidFlowchart } from "./mermaid-to-flow.js";

export interface BuiltCanvasView {
  readonly nodes: CanvasFlowNode[];
  readonly edges: DesignFlowEdge[];
  readonly fallbackMermaid?: { readonly id: string; readonly source: string } | null;
  readonly decisionCounts?: {
    readonly conflicts: number;
    readonly open: number;
    readonly delegated: number;
    readonly seams: number;
  };
}

export interface OverviewBuildOptions {
  readonly allNodes: readonly CanonicalGraphNode[];
  readonly allEdges: readonly CanonicalGraphEdge[];
  readonly semanticLevel: SemanticZoomLevel;
  readonly statusFilter: CanvasStatusFilter;
  readonly brownfieldLayer: BrownfieldLayer;
  readonly selectedIds: ReadonlySet<string>;
  readonly searchMatchIds: ReadonlySet<string>;
  readonly searchActive: boolean;
  readonly impactHighlightIds: ReadonlySet<string>;
  readonly pinnedPositions: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
  readonly onOpenDiagram: (nodeId: string) => void;
}

const CARD_W = 236;
const CARD_H = 88;
const CARD_GAP_X = 28;
const CARD_GAP_Y = 22;
const GROUP_PAD_X = 20;
const GROUP_PAD_TOP = 44;
const GROUP_PAD_BOTTOM = 22;

function toDesignCard(
  node: CanonicalGraphNode,
  x: number,
  y: number,
  opts: {
    selectedIds: ReadonlySet<string>;
    searchMatchIds: ReadonlySet<string>;
    searchActive: boolean;
    impactHighlightIds: ReadonlySet<string>;
    semanticLevel: SemanticZoomLevel;
  },
): DesignCardFlowNode {
  const cat = classifyNode(node);
  const spec = categorySpec(cat);
  const selected = opts.selectedIds.has(node.id);
  const matched = opts.searchActive && opts.searchMatchIds.has(node.id);
  const impacted = opts.impactHighlightIds.has(node.id);
  const dimmed = (opts.searchActive && !matched) || (opts.impactHighlightIds.size > 0 && !impacted && !selected);

  return {
    id: node.id,
    type: "designCard",
    position: { x, y },
    draggable: true,
    selectable: true,
    data: {
      nodeId: node.id,
      rawId: node.id,
      title: plainNodeTitle(node),
      subtitle: nodeSubtitle(node),
      category: cat,
      chipLabel: spec.chipLabel,
      accent: spec.accent,
      dimmed,
      highlighted: matched || impacted,
      selected,
      conflict: isConflictNode(node),
      openDecision: isOpenDecisionNode(node),
      delegated: isDelegatedNode(node),
      taskBadge: node.taskBadge,
      semanticLevel: opts.semanticLevel,
    },
  };
}

function makeEdge(
  edge: CanonicalGraphEdge,
  index: number,
  nodeMap: ReadonlyMap<string, CanonicalGraphNode>,
  dimmed: boolean,
  hideLabel = false,
): DesignFlowEdge {
  const srcNode = nodeMap.get(edge.src);
  const dstNode = nodeMap.get(edge.dst);
  const conflict =
    edge.type === "contradicts" ||
    (srcNode ? isConflictNode(srcNode) : false) ||
    (dstNode ? isConflictNode(dstNode) : false);
  const open =
    !conflict &&
    ((srcNode ? isOpenDecisionNode(srcNode) : false) || (dstNode ? isOpenDecisionNode(dstNode) : false));
  const srcAccent = srcNode ? categorySpec(classifyNode(srcNode)).accent : "purple";
  const tone = conflict
    ? "conflict"
    : open
      ? "open"
      : srcAccent === "blue" || srcAccent === "teal" || srcAccent === "amber" || srcAccent === "purple"
        ? srcAccent
        : "default";

  return {
    id: `e-${String(index)}-${edge.src}-${edge.type}-${edge.dst}`,
    source: edge.src,
    target: edge.dst,
    type: "designEdge",
    markerEnd: { type: MarkerType.ArrowClosed, width: 14, height: 14 },
    data: {
      label: formatEdgeLabel(edge.type),
      tone,
      dimmed,
      hideLabel,
    },
  };
}

export function buildOverviewView(opts: OverviewBuildOptions): BuiltCanvasView {
  const diagrams = opts.allNodes.filter(isDiagramNode);
  const regular = opts.allNodes.filter((node) => {
    if (isDiagramNode(node)) return false;
    if (!nodeVisibleAtCanvasLevel(node, opts.semanticLevel)) return false;
    if (!matchesStatusChip(node, opts.statusFilter)) return false;
    if (opts.brownfieldLayer !== "both") {
      if (opts.brownfieldLayer === "today" && node.brownfieldLayer !== "today") return false;
      if (opts.brownfieldLayer === "change" && node.brownfieldLayer !== "change") return false;
    }
    return true;
  });

  const nodes: CanvasFlowNode[] = [];
  const visibleNodeMap = new Map<string, CanonicalGraphNode>();
  const byGroup = new Map<string, CanonicalGraphNode[]>();
  for (const grp of OVERVIEW_GROUPS) byGroup.set(grp.id, []);
  for (const node of regular) {
    const grp = groupForCategory(classifyNode(node));
    byGroup.get(grp.id)?.push(node);
    visibleNodeMap.set(node.id, node);
  }

  // Place groups in a crisp multi-column masonry layout (zero overlap)
  let colX = 40;
  let maxBottom = 60;
  const groupPositions = [
    { col: 0, row: 0 }, // Pages & User Entry
    { col: 1, row: 0 }, // Core Application Features
    { col: 2, row: 0 }, // Building Blocks
    { col: 1, row: 1 }, // Stored Data & Events
    { col: 2, row: 1 }, // Tools & Deps
  ];

  const colWidths = [0, 0, 0];
  const colHeights = [40, 40, 40];

  const nonEmptyGroups = OVERVIEW_GROUPS.map((grp, idx) => ({
    grp,
    items: byGroup.get(grp.id) ?? [],
    slot: groupPositions[idx] ?? { col: idx % 3, row: Math.floor(idx / 3) },
  })).filter((entry) => entry.items.length > 0);

  // Measure group dimensions first so columns never collide; scale columns cleanly for large Level 4 groups
  const measured = nonEmptyGroups.map((entry) => {
    const n = entry.items.length;
    const cols = n <= 4 ? 1 : n <= 12 ? 2 : n <= 32 ? 4 : n <= 80 ? 6 : 8;
    const rows = Math.ceil(n / cols);
    const width = GROUP_PAD_X * 2 + cols * CARD_W + (cols - 1) * CARD_GAP_X;
    const height = GROUP_PAD_TOP + rows * CARD_H + Math.max(0, rows - 1) * CARD_GAP_Y + GROUP_PAD_BOTTOM;
    colWidths[entry.slot.col] = Math.max(colWidths[entry.slot.col] ?? 0, width);
    return { ...entry, cols, rows, width, height };
  });

  const w0 = colWidths[0] ?? 0;
  const w1 = colWidths[1] ?? 0;
  const colStartX = [
    40,
    40 + (w0 > 0 ? w0 + 44 : 0),
    40 + (w0 > 0 ? w0 + 44 : 0) + (w1 > 0 ? w1 + 44 : 0),
  ];

  for (const entry of measured) {
    const gx = colStartX[entry.slot.col] ?? colX;
    const gy = colHeights[entry.slot.col] ?? 40;
    const groupNode: GroupContainerFlowNode = {
      id: entry.grp.id,
      type: "groupContainer",
      position: { x: gx, y: gy },
      style: { width: entry.width, height: entry.height, zIndex: 0 },
      draggable: false,
      selectable: false,
      focusable: false,
      data: {
        title: entry.grp.title,
        accent: entry.grp.accent,
        count: entry.items.length,
      },
    };
    nodes.push(groupNode);

    entry.items.forEach((item, idx) => {
      const c = idx % entry.cols;
      const r = Math.floor(idx / entry.cols);
      const pinned = opts.pinnedPositions.get(item.id);
      const x = pinned ? pinned.x : gx + GROUP_PAD_X + c * (CARD_W + CARD_GAP_X);
      const y = pinned ? pinned.y : gy + GROUP_PAD_TOP + r * (CARD_H + CARD_GAP_Y);
      nodes.push(toDesignCard(item, x, y, opts));
    });

    colHeights[entry.slot.col] = gy + entry.height + 36;
    maxBottom = Math.max(maxBottom, colHeights[entry.slot.col]!);
    colX = Math.max(colX, gx + entry.width + 44);
  }

  // Diagrams thumbnail group (Design 5) — placed cleanly below all columns so it never overlaps any group
  if (diagrams.length > 0) {
    const dx = 40;
    const dy = Math.max(maxBottom + 8, 40);
    const dw = GROUP_PAD_X * 2 + diagrams.length * 240 + Math.max(0, diagrams.length - 1) * 20;
    const dh = 186;
    nodes.push({
      id: "grp-diagrams",
      type: "groupContainer",
      position: { x: dx, y: dy },
      style: { width: dw, height: dh, zIndex: 0 },
      draggable: false,
      selectable: false,
      focusable: false,
      data: {
        title: "Architecture Diagrams",
        accent: "purple",
        count: diagrams.length,
      },
    });
    diagrams.forEach((diag, idx) => {
      const thumb: DiagramThumbFlowNode = {
        id: diag.id,
        type: "diagramThumb",
        position: { x: dx + GROUP_PAD_X + idx * 260, y: dy + GROUP_PAD_TOP },
        draggable: false,
        selectable: false,
        data: {
          nodeId: diag.id,
          title: plainNodeTitle(diag),
          subtitle: nodeSubtitle(diag),
          diagramKind: diagramKindOf(diag),
          onOpenDiagram: opts.onOpenDiagram,
        },
      };
      nodes.push(thumb);
    });
  }

  const candidateEdges = opts.allEdges.filter((edge) => visibleNodeMap.has(edge.src) && visibleNodeMap.has(edge.dst));
  const denseGraph = candidateEdges.length > 60;
  const LOW_PRIORITY_EDGE_TYPES = new Set(["expands", "belongs_to", "contains", "part_of"]);
  const filteredEdges = denseGraph
    ? candidateEdges
        .filter((edge) => {
          if (opts.selectedIds.has(edge.src) || opts.selectedIds.has(edge.dst)) return true;
          if (opts.impactHighlightIds.has(edge.src) || opts.impactHighlightIds.has(edge.dst)) return true;
          if (edge.type === "contradicts") return true;
          return !LOW_PRIORITY_EDGE_TYPES.has(edge.type);
        })
        .slice(0, 120)
    : candidateEdges;
  const hideLabels = filteredEdges.length > 32;
  const edges: DesignFlowEdge[] = filteredEdges.map((edge, idx) => {
    const dimmed =
      opts.searchActive &&
      !opts.searchMatchIds.has(edge.src) &&
      !opts.searchMatchIds.has(edge.dst);
    return makeEdge(edge, idx, visibleNodeMap, dimmed, hideLabels);
  });

  return { nodes, edges };
}

export function buildFocusView(
  focusNodeId: string,
  allNodes: readonly CanonicalGraphNode[],
  allEdges: readonly CanonicalGraphEdge[],
  opts: {
    selectedIds: ReadonlySet<string>;
    semanticLevel: SemanticZoomLevel;
    impactHighlightIds: ReadonlySet<string>;
  },
): BuiltCanvasView {
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  const centerNode = nodeMap.get(focusNodeId);
  if (!centerNode) return { nodes: [], edges: [] };

  const connectedEdges = allEdges.filter((e) => e.src === focusNodeId || e.dst === focusNodeId);
  const leftNodes: CanonicalGraphNode[] = [];
  const rightNodes: CanonicalGraphNode[] = [];
  const seamNodes: CanonicalGraphNode[] = [];
  const seen = new Set<string>([focusNodeId]);

  for (const edge of connectedEdges) {
    const otherId = edge.src === focusNodeId ? edge.dst : edge.src;
    if (seen.has(otherId)) continue;
    const other = nodeMap.get(otherId);
    if (!other || isDiagramNode(other)) continue;
    seen.add(otherId);
    const cat = classifyNode(other);
    if (cat === "seams") {
      seamNodes.push(other);
    } else if (cat === "pages" || cat === "user_actions" || edge.dst === focusNodeId) {
      leftNodes.push(other);
    } else {
      rightNodes.push(other);
    }
  }

  // Also include seams connected to any right-hand neighbor (1 hop beyond, matching Design 1)
  const rightIds = new Set(rightNodes.map((n) => n.id));
  const extraEdges: CanonicalGraphEdge[] = [];
  for (const edge of allEdges) {
    if (rightIds.has(edge.src) && !seen.has(edge.dst)) {
      const candidate = nodeMap.get(edge.dst);
      if (candidate && classifyNode(candidate) === "seams") {
        seen.add(candidate.id);
        seamNodes.push(candidate);
        extraEdges.push(edge);
      }
    } else if (rightIds.has(edge.dst) && !seen.has(edge.src)) {
      const candidate = nodeMap.get(edge.src);
      if (candidate && classifyNode(candidate) === "seams") {
        seen.add(candidate.id);
        seamNodes.push(candidate);
        extraEdges.push(edge);
      }
    }
  }

  const cardOpts = {
    selectedIds: opts.selectedIds,
    searchMatchIds: new Set<string>(),
    searchActive: false,
    impactHighlightIds: opts.impactHighlightIds,
    semanticLevel: opts.semanticLevel,
  };

  const nodes: CanvasFlowNode[] = [];
  const maxColCount = Math.max(1, leftNodes.length, rightNodes.length, seamNodes.length);
  const centerY = 60 + Math.floor(((maxColCount - 1) * (CARD_H + 26)) / 2);

  leftNodes.forEach((n, i) => {
    nodes.push(toDesignCard(n, 40, 60 + i * (CARD_H + 26), cardOpts));
  });
  nodes.push(toDesignCard(centerNode, 380, centerY, cardOpts));
  rightNodes.forEach((n, i) => {
    nodes.push(toDesignCard(n, 720, 60 + i * (CARD_H + 26), cardOpts));
  });
  seamNodes.forEach((n, i) => {
    nodes.push(toDesignCard(n, 1060, 60 + i * (CARD_H + 26), cardOpts));
  });

  const visibleEdges = [...connectedEdges, ...extraEdges].filter(
    (e) => seen.has(e.src) && seen.has(e.dst),
  );
  const edges = visibleEdges.map((edge, idx) => makeEdge(edge, idx, nodeMap, false));

  return { nodes, edges };
}

export function buildDecisionsView(
  allNodes: readonly CanonicalGraphNode[],
  allEdges: readonly CanonicalGraphEdge[],
  opts: {
    selectedIds: ReadonlySet<string>;
    semanticLevel: SemanticZoomLevel;
    impactHighlightIds: ReadonlySet<string>;
  },
): BuiltCanvasView {
  const nonDiag = allNodes.filter((n) => !isDiagramNode(n));
  const nodeMap = new Map(nonDiag.map((n) => [n.id, n]));

  const conflicts = nonDiag.filter(isConflictNode);
  const open = nonDiag.filter(isOpenDecisionNode);
  const delegated = nonDiag.filter((n) => !isConflictNode(n) && !isOpenDecisionNode(n) && isDelegatedNode(n));
  const seams = nonDiag.filter((n) => classifyNode(n) === "seams");

  const decisionIds = new Set<string>([
    ...conflicts.map((n) => n.id),
    ...open.map((n) => n.id),
    ...delegated.map((n) => n.id),
    ...seams.map((n) => n.id),
  ]);

  const affected: CanonicalGraphNode[] = [];
  const affectedSeen = new Set<string>(decisionIds);
  for (const edge of allEdges) {
    if (decisionIds.has(edge.src) && !affectedSeen.has(edge.dst)) {
      const target = nodeMap.get(edge.dst);
      if (target) {
        affectedSeen.add(target.id);
        affected.push(target);
      }
    }
    if (decisionIds.has(edge.dst) && !affectedSeen.has(edge.src)) {
      const source = nodeMap.get(edge.src);
      if (source) {
        affectedSeen.add(source.id);
        affected.push(source);
      }
    }
  }

  const cardOpts = {
    selectedIds: opts.selectedIds,
    searchMatchIds: new Set<string>(),
    searchActive: false,
    impactHighlightIds: opts.impactHighlightIds,
    semanticLevel: opts.semanticLevel,
  };

  const nodes: CanvasFlowNode[] = [];
  const sections: readonly { id: string; title: string; accent: "red" | "amber" | "teal" | "purple" | "blue"; items: CanonicalGraphNode[]; col: number }[] = [
    { id: "dec-conflicts", title: "Conflicts", accent: "red", items: conflicts, col: 0 },
    { id: "dec-open", title: "Open / Needs Decision", accent: "amber", items: open, col: 0 },
    { id: "dec-delegated", title: "Chosen For You (Delegated)", accent: "teal", items: delegated, col: 1 },
    { id: "dec-seams", title: "Integration Seams", accent: "purple", items: seams, col: 1 },
    { id: "dec-affected", title: "Affected Architecture Nodes", accent: "blue", items: affected, col: 2 },
  ];

  const colY = [40, 40, 40];
  const colX = [40, 340, 640];

  for (const sec of sections) {
    if (sec.items.length === 0) continue;
    const gx = colX[sec.col]!;
    const gy = colY[sec.col]!;
    const width = GROUP_PAD_X * 2 + CARD_W;
    const height = GROUP_PAD_TOP + sec.items.length * CARD_H + Math.max(0, sec.items.length - 1) * CARD_GAP_Y + GROUP_PAD_BOTTOM;
    nodes.push({
      id: sec.id,
      type: "groupContainer",
      position: { x: gx, y: gy },
      style: { width, height, zIndex: 0 },
      draggable: false,
      selectable: false,
      focusable: false,
      data: { title: sec.title, accent: sec.accent, count: sec.items.length },
    });
    sec.items.forEach((item, idx) => {
      nodes.push(toDesignCard(item, gx + GROUP_PAD_X, gy + GROUP_PAD_TOP + idx * (CARD_H + CARD_GAP_Y), cardOpts));
    });
    colY[sec.col] = gy + height + 30;
  }

  const edges: DesignFlowEdge[] = [];
  allEdges.forEach((edge, idx) => {
    if (!affectedSeen.has(edge.src) || !affectedSeen.has(edge.dst)) return;
    edges.push(makeEdge(edge, idx, nodeMap, false));
  });

  return {
    nodes,
    edges,
    decisionCounts: {
      conflicts: conflicts.length,
      open: open.length,
      delegated: delegated.length,
      seams: seams.length,
    },
  };
}

export function buildDiagramView(
  diagramNode: CanonicalGraphNode,
  allNodes: readonly CanonicalGraphNode[],
  allEdges: readonly CanonicalGraphEdge[],
  opts: {
    selectedIds: ReadonlySet<string>;
    semanticLevel: SemanticZoomLevel;
  },
): BuiltCanvasView {
  const source =
    typeof diagramNode.fields.mermaid === "string" && diagramNode.fields.mermaid.trim().length > 0
      ? diagramNode.fields.mermaid
      : diagramNode.text;
  const designNodes = allNodes.filter((n) => !isDiagramNode(n));
  const parsed = parseMermaidFlowchart(source, designNodes);
  if (!parsed.parsed) {
    return {
      nodes: [],
      edges: [],
      fallbackMermaid: { id: diagramNode.id, source },
    };
  }

  const kind = diagramKindOf(diagramNode);
  const nodes: CanvasFlowNode[] = [];

  for (const item of parsed.nodes) {
    const matched = item.matchedNode;
    if (kind === "context") {
      // Collect real contained/connected items for large Context cards (Design 4)
      const contained: string[] = [];
      if (matched) {
        for (const edge of allEdges) {
          if (edge.src === matched.id || edge.dst === matched.id) {
            const otherId = edge.src === matched.id ? edge.dst : edge.src;
            const other = designNodes.find((n) => n.id === otherId);
            if (other) contained.push(plainNodeTitle(other));
          }
        }
      }
      const ctxNode: ContextLargeFlowNode = {
        id: item.id,
        type: "contextLarge",
        position: { x: item.x, y: item.y },
        draggable: true,
        selectable: true,
        data: {
          nodeId: matched?.id ?? item.id,
          rawId: matched?.id ?? item.id,
          title: item.label,
          subtitle: matched ? nodeSubtitle(matched) : "System Component",
          accent: matched ? categorySpec(classifyNode(matched)).accent : "purple",
          items: [...new Set(contained)],
          selected: opts.selectedIds.has(matched?.id ?? item.id),
        },
      };
      nodes.push(ctxNode);
    } else {
      const cat = matched ? classifyNode(matched) : "building_blocks";
      const spec = categorySpec(cat);
      const card: DesignCardFlowNode = {
        id: item.id,
        type: "designCard",
        position: { x: item.x, y: item.y },
        draggable: true,
        selectable: true,
        data: {
          nodeId: matched?.id ?? item.id,
          rawId: matched?.id ?? item.id,
          title: item.label,
          subtitle: matched ? nodeSubtitle(matched) : "Flow Step",
          category: cat,
          chipLabel: spec.chipLabel,
          accent: spec.accent,
          dimmed: false,
          highlighted: false,
          selected: opts.selectedIds.has(matched?.id ?? item.id),
          conflict: matched ? isConflictNode(matched) : false,
          openDecision: matched ? isOpenDecisionNode(matched) : false,
          delegated: matched ? isDelegatedNode(matched) : false,
          taskBadge: matched?.taskBadge ?? null,
          semanticLevel: opts.semanticLevel,
        },
      };
      nodes.push(card);
    }
  }

  const edges: DesignFlowEdge[] = parsed.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    type: "designEdge",
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    data: {
      label: e.label,
      tone: kind === "data_flow" ? "teal" : "purple",
      dimmed: false,
    },
  }));

  return { nodes, edges, fallbackMermaid: null };
}
