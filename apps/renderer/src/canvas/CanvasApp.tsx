import { UpdatedAgo } from "./updated-ago.js";
import { ReplyGate, replyTimeoutMs } from "../shell/reply-gate.js";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type NodeMouseHandler,
  type OnNodeDrag,
  type Viewport,
} from "@xyflow/react";
import type {
  BrownfieldLayer,
  CanonicalGraphEdge,
  CanonicalGraphNode,
  CanvasStatusFilter,
  SavedLayoutPosition,
  SemanticZoomLevel,
} from "./graph/types.js";
import { SEMANTIC_ZOOM_THRESHOLDS } from "./graph/types.js";
import { CanvasSearchAndFilterBar } from "./graph/canvas-search-and-filter-bar.js";
import { ElkIncrementalLayoutEngine } from "./graph/elk-incremental-layout-engine.js";
import { spatialNeighbor, tabOrderIds } from "./graph/keyboard-navigation.js";
import {
  CATEGORY_SPECS,
  classifyNode,
  diagramKindOf,
  isConflictNode,
  isDelegatedNode,
  isDiagramNode,
  isOpenDecisionNode,
  matchesStatusChip,
  plainNodeTitle,
  type CanvasCategoryId,
} from "./categories.js";
import { CANVAS_NODE_TYPES, CategoryIcon, type CanvasFlowNode } from "./nodes.js";
import { CANVAS_EDGE_TYPES, type DesignFlowEdge } from "./edges.js";
import {
  buildDecisionsView,
  buildDiagramView,
  buildFocusView,
  buildOverviewView,
  type BuiltCanvasView,
} from "./view-builders.js";
import { NodeInspector, type InspectorMutationKind } from "./NodeInspector.js";
import { MermaidView } from "./MermaidView.js";
import {
  IconAutoArrange,
  IconChevron,
  IconClose,
  IconFit,
  IconFullscreen,
  IconMinimap,
  IconMinus,
  IconPlus,
  IconSearch,
  IconSidebar,
  IconWarning,
} from "./icons.js";

export type CanvasConnectionStatus = "loading" | "up_to_date" | "updating" | "offline";

export interface CanvasRpcReply {
  readonly requestId?: number;
  readonly method: string;
  readonly body: unknown;
  readonly receivedAt: number;
}

export interface CanvasLiveProgress {
  readonly active: boolean;
  readonly stage: string;
  readonly headline: string;
  readonly detail?: string | undefined;
  readonly model?: string | undefined;
  readonly stepCount?: number | undefined;
  readonly error?: string | null | undefined;
}

export interface CanvasAppProps {
  readonly projectName: string;
  readonly projectId: string;
  readonly nodes: readonly CanonicalGraphNode[];
  readonly edges: readonly CanonicalGraphEdge[];
  readonly layout: readonly SavedLayoutPosition[];
  readonly hasExistingCode?: boolean;
  readonly theme?: "dark" | "light";
  readonly connectionStatus?: CanvasConnectionStatus;
  readonly errorMessage?: string | null;
  readonly liveProgress?: CanvasLiveProgress | null;
  readonly onRetryPlan?: () => void;
  readonly latestRpcReply?: CanvasRpcReply | null;
  readonly onDispatchRpc?: (method: string, params: Record<string, unknown>) => number | void;
  readonly onOpenFile?: (filePath: string, line?: number) => void;
  readonly onRetryLoad?: () => void;
}

type ActiveViewMode =
  | { readonly kind: "overview" }
  | { readonly kind: "focus"; readonly nodeId: string }
  | { readonly kind: "decisions" }
  | { readonly kind: "diagram"; readonly diagramId: string };

interface PendingMutationModal {
  readonly kind: InspectorMutationKind;
  readonly nodeIds: readonly string[];
  readonly affectedIds: readonly string[];
  readonly draft: string;
}

function levelFromZoom(zoom: number): SemanticZoomLevel {
  if (zoom < SEMANTIC_ZOOM_THRESHOLDS.level1Max) return 1;
  if (zoom < SEMANTIC_ZOOM_THRESHOLDS.level2Max) return 2;
  if (zoom < SEMANTIC_ZOOM_THRESHOLDS.level3Max) return 3;
  return 4;
}

function zoomForLevel(level: SemanticZoomLevel): number {
  if (level === 1) return 0.4;
  if (level === 2) return 0.72;
  if (level === 3) return 1.0;
  return 1.4;
}

function statusPillLabel(status: CanvasConnectionStatus): string {
  switch (status) {
    case "loading":
      return "Loading";
    case "updating":
      return "Updating";
    case "offline":
      return "Offline";
    default:
      return "Up to date";
  }
}

function computeLocalImpact(
  seedIds: readonly string[],
  edges: readonly CanonicalGraphEdge[],
): string[] {
  const seen = new Set<string>(seedIds);
  const queue = [...seedIds];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const edge of edges) {
      if (edge.src === cur && !seen.has(edge.dst)) {
        seen.add(edge.dst);
        queue.push(edge.dst);
      }
      if (edge.dst === cur && !seen.has(edge.src)) {
        seen.add(edge.src);
        queue.push(edge.src);
      }
    }
  }
  return [...seen].filter((id) => !seedIds.includes(id));
}

function extractReplyText(body: unknown): string {
  if (typeof body === "string") return body;
  if (body && typeof body === "object") {
    const rec = body as Record<string, unknown>;
    if (typeof rec.answer === "string" && rec.answer.trim()) return rec.answer;
    if (typeof rec.summary === "string" && rec.summary.trim()) return rec.summary;
    if (typeof rec.message === "string" && rec.message.trim()) return rec.message;
    if (typeof rec.text === "string" && rec.text.trim()) return rec.text;
    if (typeof rec.explanation === "string" && rec.explanation.trim()) return rec.explanation;
  }
  return "Request sent to EF Harness.";
}

function CanvasAppInner(props: CanvasAppProps) {
  const {
    projectName,
    nodes: allNodes,
    edges: allEdges,
    layout: savedLayout,
    hasExistingCode,
    theme = "dark",
    connectionStatus = "up_to_date",
    errorMessage = null,
    latestRpcReply = null,
    onDispatchRpc,
    onOpenFile,
    onRetryLoad,
  } = props;

  const reactFlow = useReactFlow<CanvasFlowNode, DesignFlowEdge>();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const programmaticMoveRef = useRef(false);
  const lastHandledReplyRef = useRef<CanvasRpcReply | null>(null);
  const replyGate = useRef(new ReplyGate());
  const answeredRef = useRef(new Set<number>());

  // Responsive layout width via ResizeObserver on container (never window.innerWidth)
  const [layoutMode, setLayoutMode] = useState<"wide" | "medium" | "narrow">("wide");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [expandedCategories, setExpandedCategories] = useState<ReadonlySet<CanvasCategoryId>>(
    () => new Set<CanvasCategoryId>(["features"]),
  );

  // Filters, search, semantic level, minimap, zoom
  const [statusFilter, setStatusFilter] = useState<CanvasStatusFilter>("all");
  const [brownfieldLayer, setBrownfieldLayer] = useState<BrownfieldLayer>("both");
  // Default to Level 2 (Features + Building Blocks) so initial open is crisp & fast; user can freely switch Levels 1-4.
  const [semanticLevel, setSemanticLevel] = useState<SemanticZoomLevel>(2);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const [showMinimap, setShowMinimap] = useState(true);
  const [zoomPercent, setZoomPercent] = useState(100);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // View & selection state
  const [activeDiagramId, setActiveDiagramId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);
  const [focusedKeyNodeId, setFocusedKeyNodeId] = useState<string | null>(null);
  const [pinnedPositions, setPinnedPositions] = useState<Map<string, { readonly x: number; readonly y: number }>>(
    () => new Map(),
  );

  // Intent responses & modals
  const [askReply, setAskReply] = useState<string | null>(null);
  const [impactResult, setImpactResult] = useState<{
    readonly summary: string;
    readonly impactedIds: readonly string[];
  } | null>(null);
  const [impactHighlightIds, setImpactHighlightIds] = useState<ReadonlySet<string>>(() => new Set());
  const [mutationModal, setMutationModal] = useState<PendingMutationModal | null>(null);
  const [busy, setBusy] = useState(false);

  // Hydrate pinned positions from daemon saved layout
  useEffect(() => {
    const next = new Map<string, { readonly x: number; readonly y: number }>();
    for (const row of savedLayout) {
      if (row.pinnedByUser) {
        next.set(row.nodeId, { x: row.x, y: row.y });
      }
    }
    setPinnedPositions(next);
  }, [savedLayout]);

  // Container ResizeObserver for narrow side panel responsiveness
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const applyWidth = (width: number) => {
      if (width <= 0) return;
      if (width < 700) {
        setLayoutMode("narrow");
        setSidebarOpen(false);
      } else if (width < 1100) {
        setLayoutMode("medium");
        setSidebarOpen(false);
      } else {
        setLayoutMode("wide");
        setSidebarOpen(true);
      }
    };
    applyWidth(el.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) applyWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Process each incoming RPC reply from daemon exactly once
  useEffect(() => {
    if (!latestRpcReply || lastHandledReplyRef.current === latestRpcReply) return;
    lastHandledReplyRef.current = latestRpcReply;
    const { method, body, requestId } = latestRpcReply;
    // An older selection's answer, or one that came after we gave up, must not replace what is on screen.
    if (!replyGate.current.accepts(method, requestId)) return;
    if (requestId !== undefined) answeredRef.current.add(requestId);
    if (method === "canvas.intent.ask") {
      setBusy(false);
      setAskReply(extractReplyText(body));
    } else if (method === "canvas.intent.impact") {
      setBusy(false);
      const rec = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
      const impacted = Array.isArray(rec.impactedNodeIds)
        ? rec.impactedNodeIds.filter((v): v is string => typeof v === "string")
        : Array.isArray(rec.nodeIds)
          ? rec.nodeIds.filter((v): v is string => typeof v === "string")
          : null;
      if (impacted) {
        setImpactHighlightIds(new Set(impacted));
        setImpactResult({
          summary: extractReplyText(body),
          impactedIds: impacted,
        });
      } else {
        setImpactResult((prev) => ({
          summary: extractReplyText(body),
          impactedIds: prev?.impactedIds ?? [],
        }));
      }
    } else if (method === "canvas.intent.reopen" || method === "canvas.tabs.insertNodes") {
      setBusy(false);
      setAskReply(extractReplyText(body));
      onDispatchRpc?.("canvas.architecture.snapshot", {});
    }
  }, [latestRpcReply, onDispatchRpc]);

  const nonDiagramNodes = useMemo(() => allNodes.filter((n) => !isDiagramNode(n)), [allNodes]);
  const nodeMap = useMemo(() => new Map(allNodes.map((n) => [n.id, n])), [allNodes]);

  // Brownfield detection: disable Today | Change | Both if no existing code
  const brownfieldAvailable = useMemo(() => {
    if (hasExistingCode === true) return true;
    return nonDiagramNodes.some((n) => n.brownfieldLayer === "today" || n.basis === "observed");
  }, [hasExistingCode, nonDiagramNodes]);

  // Search index via existing CanvasSearchAndFilterBar
  const searchBar = useMemo(() => {
    const bar = new CanvasSearchAndFilterBar();
    bar.rebuildIndex(nonDiagramNodes);
    return bar;
  }, [nonDiagramNodes]);

  const searchMatches = useMemo(() => {
    if (searchQuery.trim().length === 0) return [];
    return searchBar.searchMatches(searchQuery);
  }, [searchBar, searchQuery]);

  const searchMatchSet = useMemo(() => new Set(searchMatches), [searchMatches]);

  // Real counts for status chips
  const statusCounts = useMemo(() => {
    let open = 0;
    let conflicts = 0;
    let delegated = 0;
    let working = 0;
    let held = 0;
    let done = 0;
    for (const n of nonDiagramNodes) {
      if (isOpenDecisionNode(n)) open += 1;
      if (isConflictNode(n)) conflicts += 1;
      if (isDelegatedNode(n)) delegated += 1;
      if (n.taskBadge === "working" || n.taskBadge === "verifying") working += 1;
      if (n.taskBadge === "held") held += 1;
      if (n.taskBadge === "done") done += 1;
    }
    return { all: nonDiagramNodes.length, open, conflicts, delegated, working, held, done };
  }, [nonDiagramNodes]);

  // Sidebar grouped nodes (every non-diagram node is reachable)
  const sidebarGroups = useMemo(() => {
    const buckets = new Map<CanvasCategoryId, CanonicalGraphNode[]>();
    for (const spec of CATEGORY_SPECS) buckets.set(spec.id, []);
    for (const node of nonDiagramNodes) {
      const cat = classifyNode(node);
      buckets.get(cat)?.push(node);
    }
    return CATEGORY_SPECS.map((spec) => ({
      spec,
      items: buckets.get(spec.id) ?? [],
    })).filter((g) => g.items.length > 0);
  }, [nonDiagramNodes]);

  // Determine current active view mode among the 5 designs
  const viewMode: ActiveViewMode = useMemo(() => {
    if (activeDiagramId && nodeMap.has(activeDiagramId)) {
      return { kind: "diagram", diagramId: activeDiagramId };
    }
    if (statusFilter === "open" || statusFilter === "conflicts" || statusFilter === "delegated") {
      return { kind: "decisions" };
    }
    if (selectedIds.length === 1 && nodeMap.has(selectedIds[0]!)) {
      return { kind: "focus", nodeId: selectedIds[0]! };
    }
    return { kind: "overview" };
  }, [activeDiagramId, nodeMap, statusFilter, selectedIds]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const primarySelectedNode = useMemo(
    () => (selectedIds.length === 1 ? nodeMap.get(selectedIds[0]!) ?? null : null),
    [selectedIds, nodeMap],
  );

  const openDiagram = useCallback((diagramId: string) => {
    setActiveDiagramId(diagramId);
    setSelectedIds([]);
  }, []);

  // Build React Flow nodes & edges for the active view
  const builtView: BuiltCanvasView = useMemo(() => {
    if (viewMode.kind === "diagram") {
      const diag = nodeMap.get(viewMode.diagramId);
      if (diag) {
        return buildDiagramView(diag, allNodes, allEdges, {
          selectedIds: selectedSet,
          semanticLevel,
        });
      }
    }
    if (viewMode.kind === "decisions") {
      return buildDecisionsView(allNodes, allEdges, {
        selectedIds: selectedSet,
        semanticLevel,
        impactHighlightIds,
      });
    }
    if (viewMode.kind === "focus") {
      return buildFocusView(viewMode.nodeId, allNodes, allEdges, {
        selectedIds: selectedSet,
        semanticLevel,
        impactHighlightIds,
      });
    }
    return buildOverviewView({
      allNodes,
      allEdges,
      semanticLevel,
      statusFilter,
      brownfieldLayer: brownfieldAvailable ? brownfieldLayer : "both",
      selectedIds: selectedSet,
      searchMatchIds: searchMatchSet,
      searchActive: searchQuery.trim().length > 0,
      impactHighlightIds,
      pinnedPositions,
      onOpenDiagram: openDiagram,
    });
  }, [
    viewMode,
    nodeMap,
    allNodes,
    allEdges,
    selectedSet,
    semanticLevel,
    impactHighlightIds,
    statusFilter,
    brownfieldAvailable,
    brownfieldLayer,
    searchMatchSet,
    searchQuery,
    pinnedPositions,
    openDiagram,
  ]);

  const [flowNodes, setFlowNodes, onNodesChange] = useNodesState<CanvasFlowNode>([]);

  useEffect(() => {
    setFlowNodes(builtView.nodes);
  }, [builtView.nodes, setFlowNodes]);

  // Fit view smoothly when switching view modes, semantic levels (1-4), responsive widths, or when nodes first arrive
  useEffect(() => {
    if (builtView.nodes.length === 0) return undefined;
    const timer = window.setTimeout(() => {
      try {
        programmaticMoveRef.current = true;
        void reactFlow.fitView({ padding: 0.14, duration: 180, maxZoom: 1.25 });
      } catch {
        programmaticMoveRef.current = false;
      }
    }, 45);
    return () => window.clearTimeout(timer);
  }, [viewMode.kind, activeDiagramId, layoutMode, semanticLevel, builtView.nodes.length, reactFlow]);

  const centerOnNode = useCallback(
    (nodeId: string) => {
      const rfNode = reactFlow.getNode(nodeId);
      if (rfNode) {
        void reactFlow.setCenter(rfNode.position.x + 115, rfNode.position.y + 44, {
          zoom: Math.max(reactFlow.getZoom(), 0.9),
          duration: 180,
        });
      }
    },
    [reactFlow],
  );

  const selectNode = useCallback(
    (nodeId: string, multi = false) => {
      setAskReply(null);
      setImpactResult(null);
      setImpactHighlightIds(new Set());
      if (multi) {
        setSelectedIds((prev) =>
          prev.includes(nodeId) ? prev.filter((id) => id !== nodeId) : [...prev, nodeId],
        );
      } else {
        setSelectedIds([nodeId]);
        setFocusedKeyNodeId(nodeId);
        // Expand sidebar category containing this node if needed
        const target = nodeMap.get(nodeId);
        if (target && !isDiagramNode(target)) {
          const cat = classifyNode(target);
          setExpandedCategories((prev) => {
            if (prev.has(cat)) return prev;
            const next = new Set(prev);
            next.add(cat);
            return next;
          });
        }
        window.setTimeout(() => centerOnNode(nodeId), 40);
      }
    },
    [nodeMap, centerOnNode],
  );

  const returnToOverview = useCallback(() => {
    setActiveDiagramId(null);
    setSelectedIds([]);
    setStatusFilter("all");
    setImpactHighlightIds(new Set());
    setImpactResult(null);
    setAskReply(null);
  }, []);

  const handleNodeClick: NodeMouseHandler<CanvasFlowNode> = useCallback(
    (event, rfNode) => {
      if (rfNode.type === "groupContainer") return;
      if (rfNode.type === "diagramThumb") {
        openDiagram(rfNode.id);
        return;
      }
      const targetId =
        typeof rfNode.data.nodeId === "string" && nodeMap.has(rfNode.data.nodeId)
          ? rfNode.data.nodeId
          : rfNode.id;
      if (!nodeMap.has(targetId)) return;
      selectNode(targetId, event.ctrlKey || event.metaKey);
    },
    [nodeMap, openDiagram, selectNode],
  );

  const handleNodeDragStop: OnNodeDrag<CanvasFlowNode> = useCallback(
    (_event, rfNode) => {
      if (rfNode.type !== "designCard" && rfNode.type !== "contextLarge") return;
      const x = Math.round(rfNode.position.x);
      const y = Math.round(rfNode.position.y);
      setPinnedPositions((prev) => {
        const next = new Map(prev);
        next.set(rfNode.id, { x, y });
        return next;
      });
      onDispatchRpc?.("canvas.layout.upsert", {
        nodeId: rfNode.id,
        viewLevel: semanticLevel,
        x,
        y,
        pinnedByUser: true,
      });
    },
    [onDispatchRpc, semanticLevel],
  );

  const handleMoveEnd = useCallback((_event: unknown, viewport: Viewport) => {
    // Zooming and panning must NEVER forcibly change the user's chosen Level 1/2/3/4.
    setZoomPercent(Math.round(viewport.zoom * 100));
    programmaticMoveRef.current = false;
  }, []);

  const handleSetLevel = useCallback(
    (level: SemanticZoomLevel) => {
      setSemanticLevel(level);
      // Auto-focus is handled by the semanticLevel effect once the level's nodes mount.
    },
    [],
  );

  const handleAutoArrange = useCallback(async () => {
    onDispatchRpc?.("canvas.layout.clearUnpinned", { viewLevel: semanticLevel });
    // Run ELK over unpinned nodes (reusing existing ElkIncrementalLayoutEngine)
    const engine = new ElkIncrementalLayoutEngine();
    const unpinnedIds = nonDiagramNodes
      .filter((n) => !pinnedPositions.has(n.id))
      .map((n) => n.id);
    if (unpinnedIds.length > 0) {
      try {
        await engine.layoutIncremental({
          nodeIds: unpinnedIds,
          edges: allEdges,
          pinned: [...pinnedPositions.entries()].map(([nodeId, pos]) => ({
            nodeId,
            viewLevel: semanticLevel,
            x: pos.x,
            y: pos.y,
            pinnedByUser: true,
          })),
        });
      } catch {
        // Fallback cleanly to deterministic masonry layout
      }
    }
    setPinnedPositions(new Map());
    window.setTimeout(() => {
      try {
        void reactFlow.fitView({ padding: 0.14, duration: 200 });
      } catch {
        // ignore
      }
    }, 30);
  }, [onDispatchRpc, semanticLevel, nonDiagramNodes, pinnedPositions, allEdges, reactFlow]);

  const handleToggleFullscreen = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
      setIsFullscreen(false);
    } else if (typeof el.requestFullscreen === "function") {
      void el.requestFullscreen().then(
        () => setIsFullscreen(true),
        () => setIsFullscreen((prev) => !prev),
      );
    } else {
      setIsFullscreen((prev) => !prev);
    }
  }, []);

  /** Sends one intent call, remembers its id, and stops waiting for it after its time limit. */
  const sendIntent = useCallback(
    (method: string, params: Record<string, unknown>) => {
      const id = onDispatchRpc?.(method, params);
      const requestId = typeof id === "number" ? id : undefined;
      replyGate.current.expect(method, requestId);
      if (requestId === undefined) return;
      window.setTimeout(() => {
        const answered = answeredRef.current.has(requestId);
        if (answered || !replyGate.current.expire(method, requestId)) return;
        setBusy(false);
        setAskReply(`No reply from EF after ${String(replyTimeoutMs(method) / 1000)} seconds. Try again.`);
      }, replyTimeoutMs(method));
    },
    [onDispatchRpc],
  );

  // Intent actions
  const handleAsk = useCallback(
    (prompt: string, targetIds: readonly string[]) => {
      setBusy(true);
      setAskReply("Asking EF Harness…");
      sendIntent("canvas.intent.ask", {
        nodeIds: [...targetIds],
        prompt,
      });
      // If no daemon reply arrives in standalone/test harness, keep clear feedback
      if (!onDispatchRpc) {
        setBusy(false);
        setAskReply(`Sent question about ${targetIds.join(", ")}: "${prompt}"`);
      }
    },
    [onDispatchRpc],
  );

  const handleExplainImpact = useCallback(
    (targetIds: readonly string[]) => {
      const localAffected = computeLocalImpact(targetIds, allEdges);
      setImpactHighlightIds(new Set([...targetIds, ...localAffected]));
      setImpactResult({
        summary:
          localAffected.length > 0
            ? `${String(localAffected.length)} connected node${localAffected.length === 1 ? "" : "s"} would be affected.`
            : "No downstream nodes are currently linked to this selection.",
        impactedIds: localAffected,
      });
      setBusy(true);
      sendIntent("canvas.intent.impact", {
        nodeIds: [...targetIds],
      });
      if (!onDispatchRpc) setBusy(false);
    },
    [allEdges, onDispatchRpc],
  );

  const openMutationModal = useCallback(
    (kind: InspectorMutationKind, targetIds: readonly string[]) => {
      const affectedIds = computeLocalImpact(targetIds, allEdges);
      setMutationModal({ kind, nodeIds: targetIds, affectedIds, draft: "" });
    },
    [allEdges],
  );

  const confirmMutationModal = useCallback(() => {
    if (!mutationModal) return;
    const { kind, nodeIds, draft } = mutationModal;
    const summaryText = draft.trim() || `${kind} requested for ${nodeIds.join(", ")}`;
    setBusy(true);
    if (kind === "add_child") {
      sendIntent("canvas.tabs.insertNodes", {
        parentNodeId: nodeIds[0],
        nodes: [{ kind: "requirement", title: summaryText, text: summaryText }],
      });
    } else {
      sendIntent("canvas.intent.reopen", {
        intent: kind,
        nodeIds: [...nodeIds],
        draft: summaryText,
        confirmed: true,
      });
    }
    setMutationModal(null);
    if (!onDispatchRpc) {
      setBusy(false);
      setAskReply(`Confirmed ${kind} for ${nodeIds.join(", ")}.`);
    }
  }, [mutationModal, onDispatchRpc]);

  const handleViewCode = useCallback(
    (filePath: string, line?: number) => {
      if (onOpenFile) {
        onOpenFile(filePath, line);
      } else {
        onDispatchRpc?.("canvas.intent.highlight", { filePath, ...(line !== undefined ? { line } : {}) });
      }
    },
    [onOpenFile, onDispatchRpc],
  );

  // Keyboard shortcuts (Section 7): Tab, arrows, Enter, Escape, /, +/-
  const handleRootKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      const inInput =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable === true;

      if (event.key === "Escape") {
        if (mutationModal) {
          event.preventDefault();
          setMutationModal(null);
          return;
        }
        if (searchQuery.length > 0 && target === searchInputRef.current) {
          event.preventDefault();
          setSearchQuery("");
          setSearchIndex(0);
          return;
        }
        if (activeDiagramId) {
          event.preventDefault();
          setActiveDiagramId(null);
          return;
        }
        if (selectedIds.length > 0) {
          event.preventDefault();
          setSelectedIds([]);
          return;
        }
        if (statusFilter !== "all") {
          event.preventDefault();
          setStatusFilter("all");
          return;
        }
        return;
      }

      if (inInput) return;

      if (event.key === "/") {
        event.preventDefault();
        setSidebarOpen(true);
        window.setTimeout(() => searchInputRef.current?.focus(), 20);
        return;
      }
      if (event.key === "+" || event.key === "=") {
        event.preventDefault();
        void reactFlow.zoomIn({ duration: 150 });
        return;
      }
      if (event.key === "-") {
        event.preventDefault();
        void reactFlow.zoomOut({ duration: 150 });
        return;
      }

      const cardNodes = builtView.nodes.filter((n) => n.type === "designCard" || n.type === "contextLarge");
      if (cardNodes.length === 0) return;

      if (
        event.key === "ArrowRight" ||
        event.key === "ArrowLeft" ||
        event.key === "ArrowDown" ||
        event.key === "ArrowUp"
      ) {
        event.preventDefault();
        const dir =
          event.key === "ArrowRight"
            ? "right"
            : event.key === "ArrowLeft"
              ? "left"
              : event.key === "ArrowDown"
                ? "down"
                : "up";
        const nextId = spatialNeighbor(
          cardNodes.map((n) => ({ id: n.id, x: n.position.x, y: n.position.y })),
          focusedKeyNodeId ?? selectedIds[0] ?? null,
          dir,
        );
        if (nextId) {
          setFocusedKeyNodeId(nextId);
          centerOnNode(nextId);
        }
        return;
      }

      if (event.key === "Tab") {
        // Cycle focusable graph nodes when canvas itself has focus
        if (target?.closest(".ef-canvas-viewport")) {
          event.preventDefault();
          const nextId = tabOrderIds(
            cardNodes.map((n) => n.id),
            focusedKeyNodeId ?? selectedIds[0] ?? null,
            event.shiftKey ? "prev" : "next",
          );
          if (nextId) {
            setFocusedKeyNodeId(nextId);
            centerOnNode(nextId);
          }
        }
        return;
      }

      if (event.key === "Enter" && focusedKeyNodeId && nodeMap.has(focusedKeyNodeId)) {
        event.preventDefault();
        selectNode(focusedKeyNodeId, false);
      }
    },
    [
      mutationModal,
      searchQuery,
      activeDiagramId,
      selectedIds,
      statusFilter,
      reactFlow,
      builtView.nodes,
      focusedKeyNodeId,
      centerOnNode,
      nodeMap,
      selectNode,
    ],
  );

  // Also listen on window (capture phase) for Escape / '/' so outer shell shortcuts don't swallow Escape
  useEffect(() => {
    const onWinKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key === "Escape") {
        if (mutationModal) {
          event.preventDefault();
          event.stopPropagation();
          setMutationModal(null);
        } else if (searchQuery.length > 0 && target === searchInputRef.current) {
          event.preventDefault();
          event.stopPropagation();
          setSearchQuery("");
          setSearchIndex(0);
        } else if (activeDiagramId) {
          event.preventDefault();
          event.stopPropagation();
          setActiveDiagramId(null);
        } else if (selectedIds.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setSelectedIds([]);
        } else if (statusFilter !== "all") {
          event.preventDefault();
          event.stopPropagation();
          setStatusFilter("all");
        }
      } else if (event.key === "/") {
        if (event.defaultPrevented) return;
        const inInput =
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement ||
          target?.isContentEditable === true;
        if (!inInput) {
          event.preventDefault();
          setSidebarOpen(true);
          window.setTimeout(() => searchInputRef.current?.focus(), 20);
        }
      }
    };
    window.addEventListener("keydown", onWinKey, true);
    return () => window.removeEventListener("keydown", onWinKey, true);
  }, [mutationModal, searchQuery, activeDiagramId, selectedIds.length, statusFilter]);

  // Diagram overlays (real data only — never hardcoded)
  const activeDiagramNode = activeDiagramId ? nodeMap.get(activeDiagramId) ?? null : null;
  const activeDiagramKind = activeDiagramNode ? diagramKindOf(activeDiagramNode) : null;
  const userFlowNodes = useMemo(
    () => nonDiagramNodes.filter((n) => classifyNode(n) === "user_actions"),
    [nonDiagramNodes],
  );
  const stackNodes = useMemo(
    () => nonDiagramNodes.filter((n) => classifyNode(n) === "tools"),
    [nonDiagramNodes],
  );
  const qualityNodes = useMemo(
    () => nonDiagramNodes.filter((n) => classifyNode(n) === "quality_promises"),
    [nonDiagramNodes],
  );

  const viewBreadcrumbName = useMemo(() => {
    if (viewMode.kind === "diagram" && activeDiagramNode) return plainNodeTitle(activeDiagramNode);
    if (viewMode.kind === "decisions") return "Decisions & Conflicts";
    if (viewMode.kind === "focus" && primarySelectedNode) return plainNodeTitle(primarySelectedNode);
    return null;
  }, [viewMode.kind, activeDiagramNode, primarySelectedNode]);

  const statusChips: readonly { id: CanvasStatusFilter; label: string; count: number }[] = [
    { id: "all", label: "All", count: statusCounts.all },
    { id: "open", label: "Open / Needs Decision", count: statusCounts.open },
    { id: "conflicts", label: "Conflicts", count: statusCounts.conflicts },
    { id: "delegated", label: "Chosen For You (Delegated)", count: statusCounts.delegated },
    { id: "working", label: "Working", count: statusCounts.working },
    { id: "held", label: "Held", count: statusCounts.held },
    { id: "done", label: "Done", count: statusCounts.done },
  ];

  return (
    <div
      ref={rootRef}
      className="ef-canvas-root"
      data-canvas-theme={theme}
      data-layout={layoutMode}
      data-view-mode={viewMode.kind}
      data-fullscreen={String(isFullscreen)}
      tabIndex={-1}
      onKeyDown={handleRootKeyDown}
    >
      {/* Header */}
      <header className="ef-canvas-header">
        <div className="ef-canvas-header-left">
          <button
            type="button"
            className="ef-canvas-icon-btn"
            aria-label={sidebarOpen ? "Collapse sidebar" : "Expand sidebar"}
            aria-pressed={sidebarOpen}
            data-testid="canvas-sidebar-toggle"
            onClick={() => setSidebarOpen((prev) => !prev)}
          >
            <IconSidebar size={15} />
          </button>

          <nav className="ef-canvas-breadcrumbs" aria-label="Canvas navigation">
            <span className="ef-canvas-crumb" title={projectName}>
              {projectName}
            </span>
            <span className="ef-canvas-crumb-sep">/</span>
            {viewBreadcrumbName ? (
              <>
                <button
                  type="button"
                  className="ef-canvas-crumb-btn"
                  data-testid="canvas-back-overview"
                  onClick={returnToOverview}
                >
                  Canvas
                </button>
                <span className="ef-canvas-crumb-sep">&gt;</span>
                <span className="ef-canvas-crumb-active" title={viewBreadcrumbName}>
                  {viewBreadcrumbName}
                </span>
              </>
            ) : (
              <span className="ef-canvas-crumb-active">Canvas</span>
            )}
          </nav>
        </div>

        <div
          className="ef-canvas-status-pill"
          data-status={connectionStatus}
          data-testid="canvas-status-pill"
          role="status"
        >
          <span className="ef-canvas-status-dot" aria-hidden="true" />
          <span>{statusPillLabel(connectionStatus)}</span>
        </div>
      </header>

      {/* Main Body */}
      <div className="ef-canvas-body">
        {/* Left Sidebar (~300px, collapsible) */}
        <aside
          className="ef-canvas-sidebar"
          data-collapsed={String(!sidebarOpen)}
          aria-label="Canvas nodes"
          data-testid="canvas-sidebar"
        >
          <div className="ef-canvas-search-box">
            <div className="ef-canvas-search-field">
              <span className="ef-canvas-search-icon">
                <IconSearch size={14} />
              </span>
              <input
                ref={searchInputRef}
                type="search"
                className="ef-canvas-search-input"
                aria-label="Search nodes"
                placeholder="Search nodes… (/)"
                value={searchQuery}
                onChange={(event) => {
                  const next = event.target.value;
                  setSearchQuery(next);
                  setSearchIndex(0);
                  const matches = searchBar.searchMatches(next);
                  if (matches[0]) centerOnNode(matches[0]);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && searchMatches.length > 0) {
                    event.preventDefault();
                    const nextIdx = (searchIndex + 1) % searchMatches.length;
                    setSearchIndex(nextIdx);
                    const targetId = searchMatches[nextIdx];
                    if (targetId) centerOnNode(targetId);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setSearchQuery("");
                    setSearchIndex(0);
                  }
                }}
              />
              {searchQuery.trim().length > 0 ? (
                <span className="ef-canvas-search-meta" data-testid="canvas-search-count">
                  <span>
                    {searchMatches.length > 0
                      ? `${String((searchIndex % searchMatches.length) + 1)}/${String(searchMatches.length)}`
                      : "0"}
                  </span>
                  <button
                    type="button"
                    className="ef-canvas-search-clear"
                    aria-label="Clear search"
                    onClick={() => {
                      setSearchQuery("");
                      setSearchIndex(0);
                    }}
                  >
                    <IconClose size={12} />
                  </button>
                </span>
              ) : null}
            </div>
          </div>

          <div className="ef-canvas-sidebar-list">
            {sidebarGroups.map(({ spec, items }) => {
              const expanded = expandedCategories.has(spec.id);
              return (
                <div
                  key={spec.id}
                  className="ef-canvas-cat-group"
                  data-category-row={spec.id}
                  data-accent={spec.accent}
                >
                  <button
                    type="button"
                    className="ef-canvas-cat-btn"
                    aria-expanded={expanded}
                    onClick={() => {
                      setExpandedCategories((prev) => {
                        const next = new Set(prev);
                        if (next.has(spec.id)) next.delete(spec.id);
                        else next.add(spec.id);
                        return next;
                      });
                    }}
                  >
                    <IconChevron direction={expanded ? "down" : "right"} size={13} />
                    <span className="ef-canvas-cat-icon">
                      <CategoryIcon category={spec.id} size={14} />
                    </span>
                    <span className="ef-canvas-cat-label">{spec.label}</span>
                    <span className="ef-canvas-cat-count">{items.length}</span>
                  </button>

                  {expanded ? (
                    <div className="ef-canvas-cat-items">
                      {items.map((item) => {
                        const isMatched = searchQuery.trim().length > 0 && searchMatchSet.has(item.id);
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className="ef-canvas-cat-item"
                            data-sidebar-node={item.id}
                            data-selected={String(selectedSet.has(item.id))}
                            data-matched={String(isMatched)}
                            title={`${plainNodeTitle(item)} (${item.id})`}
                            onClick={() => {
                              setActiveDiagramId(null);
                              setStatusFilter("all");
                              selectNode(item.id, false);
                              if (layoutMode !== "wide") setSidebarOpen(false);
                            }}
                          >
                            <span
                              className="ef-canvas-cat-item-dot"
                              style={{
                                background: isConflictNode(item)
                                  ? "var(--ef-red)"
                                  : isOpenDecisionNode(item)
                                    ? "var(--ef-amber)"
                                    : isDelegatedNode(item)
                                      ? "var(--ef-teal)"
                                      : "var(--ef-border-strong)",
                              }}
                            />
                            <span className="ef-canvas-cat-item-title">{plainNodeTitle(item)}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </aside>

        {/* Main Workspace */}
        <div className="ef-canvas-workspace">
          {/* Toolbar Row 1: Status Chips + Zoom/Fullscreen */}
          <div className="ef-canvas-toolbar-row" role="toolbar" aria-label="Status filters and zoom">
            <div className="ef-canvas-toolbar-group" role="group" aria-label="Status filters">
              {statusChips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  className="ef-canvas-chip"
                  data-filter={chip.id}
                  aria-pressed={statusFilter === chip.id}
                  onClick={() => {
                    setActiveDiagramId(null);
                    setStatusFilter(chip.id);
                    setImpactHighlightIds(new Set());
                    setImpactResult(null);
                    if (chip.id === "all") setSelectedIds([]);
                  }}
                >
                  <span>{chip.label}</span>
                  {chip.count > 0 ? <span className="ef-canvas-chip-count">{chip.count}</span> : null}
                </button>
              ))}
            </div>

            {props.nodes.length > 0 ? <UpdatedAgo changed={props.nodes} /> : null}

            <div className="ef-canvas-toolbar-group" role="group" aria-label="Zoom controls">
              <button
                type="button"
                className="ef-canvas-icon-btn"
                aria-label="Zoom out"
                onClick={() => {
                  void reactFlow.zoomOut({ duration: 150 });
                }}
              >
                <IconMinus size={14} />
              </button>
              <span className="ef-canvas-zoom-pct" data-testid="canvas-zoom-percent">
                {zoomPercent}%
              </span>
              <button
                type="button"
                className="ef-canvas-icon-btn"
                aria-label="Zoom in"
                onClick={() => {
                  void reactFlow.zoomIn({ duration: 150 });
                }}
              >
                <IconPlus size={14} />
              </button>
              <button
                type="button"
                className="ef-canvas-icon-btn"
                aria-label="Fit view"
                title="Fit to screen"
                onClick={() => {
                  void reactFlow.fitView({ padding: 0.14, duration: 180 });
                }}
              >
                <IconFit size={14} />
              </button>
              <button
                type="button"
                className="ef-canvas-icon-btn"
                aria-label="Toggle fullscreen"
                aria-pressed={isFullscreen}
                title="Fullscreen"
                onClick={handleToggleFullscreen}
              >
                <IconFullscreen size={14} />
              </button>
            </div>
          </div>

          {/* Toolbar Row 2: Today/Change/Both, Levels 1-4, Auto-arrange, Minimap */}
          <div className="ef-canvas-toolbar-row secondary" role="toolbar" aria-label="Layout and level controls">
            <div className="ef-canvas-toolbar-group">
              <div
                className="ef-canvas-segmented"
                role="group"
                aria-label="Codebase layer"
                title={
                  brownfieldAvailable
                    ? "Filter between existing code (Today) and planned changes (Change)"
                    : "No existing codebase detected — layer switch applies when working on an existing repo"
                }
              >
                {(["today", "change", "both"] as const).map((layer) => (
                  <button
                    key={layer}
                    type="button"
                    className="ef-canvas-seg-btn"
                    data-layer={layer}
                    disabled={!brownfieldAvailable}
                    aria-pressed={brownfieldLayer === layer}
                    onClick={() => setBrownfieldLayer(layer)}
                  >
                    {layer === "today" ? "Today" : layer === "change" ? "Change" : "Both"}
                  </button>
                ))}
              </div>

              <div className="ef-canvas-segmented" role="group" aria-label="Detail level">
                {([1, 2, 3, 4] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className="ef-canvas-seg-btn"
                    data-level={lvl}
                    aria-pressed={semanticLevel === lvl}
                    onClick={() => handleSetLevel(lvl)}
                  >
                    Level {lvl}
                  </button>
                ))}
              </div>
            </div>

            <div className="ef-canvas-toolbar-group">
              <button
                type="button"
                className="ef-canvas-icon-btn"
                data-action="auto-arrange"
                onClick={() => void handleAutoArrange()}
              >
                <IconAutoArrange size={14} />
                <span>Auto-arrange layout</span>
              </button>
              <button
                type="button"
                className="ef-canvas-icon-btn"
                data-action="toggle-minimap"
                aria-pressed={showMinimap}
                onClick={() => setShowMinimap((prev) => !prev)}
              >
                <IconMinimap size={14} />
                <span>Minimap</span>
              </button>
            </div>
          </div>

          {/* Decisions View Banner (Design 2 — real counts only) */}
          {viewMode.kind === "decisions" && builtView.decisionCounts ? (
            <div
              className="ef-canvas-banner"
              data-tone={statusFilter === "conflicts" ? "conflict" : statusFilter === "delegated" ? "delegated" : "open"}
              data-testid="canvas-decisions-banner"
            >
              <span className="ef-canvas-banner-left">
                <IconWarning size={15} />
                <span>
                  {builtView.decisionCounts.conflicts} conflict{builtView.decisionCounts.conflicts === 1 ? "" : "s"} ·{" "}
                  {builtView.decisionCounts.open} open decision{builtView.decisionCounts.open === 1 ? "" : "s"} ·{" "}
                  {builtView.decisionCounts.delegated} delegated · {builtView.decisionCounts.seams} seam
                  {builtView.decisionCounts.seams === 1 ? "" : "s"}
                </span>
              </span>
              <button type="button" className="ef-canvas-icon-btn" onClick={() => setStatusFilter("all")}>
                Reset filter
              </button>
            </div>
          ) : null}

          {/* Canvas Viewport */}
          <div className="ef-canvas-viewport" data-testid="canvas-viewport">
            {props.liveProgress && (props.liveProgress.active || props.liveProgress.error) ? (
              <div
                data-testid="canvas-live-progress"
                role="status"
                style={{
                  position: "absolute",
                  top: 12,
                  left: "50%",
                  transform: "translateX(-50%)",
                  zIndex: 25,
                  maxWidth: "min(680px, calc(100% - 32px))",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 14px",
                  borderRadius: 12,
                  background: props.liveProgress.error ? "rgba(38, 12, 20, 0.94)" : "rgba(10, 22, 42, 0.92)",
                  border: props.liveProgress.error
                    ? "1px solid rgba(251, 113, 133, 0.45)"
                    : "1px solid rgba(34, 211, 238, 0.42)",
                  boxShadow: "0 10px 28px rgba(0, 0, 0, 0.45)",
                  backdropFilter: "blur(8px)",
                  color: "#f1f5f9",
                  fontSize: 12.5,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    flexShrink: 0,
                    background: props.liveProgress.error ? "#fb7185" : "#22d3ee",
                    boxShadow: props.liveProgress.error ? "0 0 8px #fb7185" : "0 0 10px #22d3ee",
                  }}
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontWeight: 600, color: props.liveProgress.error ? "#fda4af" : "#e0f2fe", overflowWrap: "anywhere" }}>
                    {props.liveProgress.stage.toUpperCase()} · {props.liveProgress.headline}
                  </div>
                  {props.liveProgress.detail || props.liveProgress.model ? (
                    <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 2, overflowWrap: "anywhere", maxHeight: "6em", overflowY: "auto" }}>
                      {[
                        props.liveProgress.detail,
                        props.liveProgress.model ? `Model: ${props.liveProgress.model}` : "",
                        props.liveProgress.stepCount ? `${String(props.liveProgress.stepCount)} steps` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  ) : null}
                </div>
                {props.liveProgress.error && props.onRetryPlan ? (
                  <button
                    type="button"
                    className="ef-inspector-btn primary"
                    style={{ flexShrink: 0, padding: "4px 10px", fontSize: 11.5 }}
                    onClick={() => props.onRetryPlan?.()}
                  >
                    ↻ Retry
                  </button>
                ) : null}
              </div>
            ) : null}
            {errorMessage ? (
              <div className="ef-canvas-state" role="alert" data-testid="canvas-error-state">
                <IconWarning size={28} />
                <h3>Could not load design map</h3>
                <p>{errorMessage}</p>
                <button
                  type="button"
                  className="ef-inspector-btn primary"
                  onClick={() => {
                    onRetryLoad?.();
                    onDispatchRpc?.("canvas.architecture.snapshot", {});
                  }}
                >
                  Retry
                </button>
              </div>
            ) : connectionStatus === "loading" && allNodes.length === 0 ? (
              <div className="ef-canvas-state" role="status" data-testid="canvas-loading-state">
                <div className="ef-canvas-skeleton-grid" aria-hidden="true">
                  <div className="ef-canvas-skeleton-card" />
                  <div className="ef-canvas-skeleton-card" />
                  <div className="ef-canvas-skeleton-card" />
                  <div className="ef-canvas-skeleton-card" />
                  <div className="ef-canvas-skeleton-card" />
                  <div className="ef-canvas-skeleton-card" />
                </div>
                <p>Loading design map…</p>
              </div>
            ) : allNodes.length === 0 ? (
              <div className="ef-canvas-state" data-testid="canvas-empty-state">
                <h3>No design yet</h3>
                <p>No design yet. Answer the questions in chat and the map appears here.</p>
              </div>
            ) : builtView.fallbackMermaid ? (
              <div className="ef-mermaid-frame" data-testid="canvas-mermaid-fallback">
                <MermaidView id={builtView.fallbackMermaid.id} source={builtView.fallbackMermaid.source} />
              </div>
            ) : (
              <ReactFlow
                nodes={flowNodes}
                edges={builtView.edges}
                nodeTypes={CANVAS_NODE_TYPES}
                edgeTypes={CANVAS_EDGE_TYPES}
                onNodesChange={onNodesChange}
                onNodeClick={handleNodeClick}
                onNodeDragStop={handleNodeDragStop}
                onMoveEnd={handleMoveEnd}
                onPaneClick={() => {
                  if (selectedIds.length > 0 && viewMode.kind !== "focus") setSelectedIds([]);
                }}
                fitView
                fitViewOptions={{ padding: 0.14, maxZoom: 1.25 }}
                minZoom={0.08}
                maxZoom={2.5}
                onlyRenderVisibleElements
                proOptions={{ hideAttribution: true }}
              >
                <Background variant={BackgroundVariant.Dots} gap={24} size={1.2} color="var(--ef-dot)" />
                {showMinimap && viewMode.kind !== "focus" && viewMode.kind !== "diagram" ? (
                  <MiniMap
                    position="bottom-left"
                    pannable
                    zoomable
                    nodeColor={(n) => {
                      if (n.type === "groupContainer") return "rgba(124, 108, 240, 0.18)";
                      if (n.type === "diagramThumb") return "#2dd4bf";
                      const accent = (n.data as { accent?: string })?.accent;
                      if (accent === "teal") return "#2dd4bf";
                      if (accent === "blue") return "#5b9dff";
                      if (accent === "amber") return "#f5b740";
                      if (accent === "red") return "#ff5a47";
                      if (accent === "green") return "#34c77b";
                      return "#7c6cf0";
                    }}
                  />
                ) : null}
              </ReactFlow>
            )}

            {/* Floating Zoom Stack in Focus & Diagram Views (Design 1, 3, 4) */}
            {allNodes.length > 0 && (viewMode.kind === "focus" || viewMode.kind === "diagram") ? (
              <div className="ef-canvas-zoom-stack" aria-label="Viewport zoom controls">
                <button
                  type="button"
                  aria-label="Zoom in"
                  onClick={() => void reactFlow.zoomIn({ duration: 150 })}
                >
                  <IconPlus size={14} />
                </button>
                <button
                  type="button"
                  aria-label="Zoom out"
                  onClick={() => void reactFlow.zoomOut({ duration: 150 })}
                >
                  <IconMinus size={14} />
                </button>
                <button
                  type="button"
                  aria-label="Fit view"
                  onClick={() => void reactFlow.fitView({ padding: 0.14, duration: 180 })}
                >
                  <IconFit size={14} />
                </button>
              </div>
            ) : null}

            {/* Diagram Overlay Cards (Designs 3 & 4 — strictly real project nodes) */}
            {viewMode.kind === "diagram" && activeDiagramKind === "data_flow" && userFlowNodes.length > 0 ? (
              <div className="ef-canvas-diagram-overlays" data-testid="data-flow-user-interactions">
                <div className="ef-canvas-overlay-card">
                  <h4 className="ef-canvas-overlay-title">User Interactions</h4>
                  <ul className="ef-canvas-overlay-list">
                    {userFlowNodes.map((flow) => (
                      <li key={flow.id}>
                        <button
                          type="button"
                          className="ef-pill"
                          data-tone="amber"
                          title={flow.id}
                          onClick={() => {
                            setActiveDiagramId(null);
                            selectNode(flow.id, false);
                          }}
                        >
                          {plainNodeTitle(flow)}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}

            {viewMode.kind === "diagram" &&
            activeDiagramKind === "context" &&
            (stackNodes.length > 0 || qualityNodes.length > 0) ? (
              <div className="ef-canvas-diagram-overlays" data-testid="context-diagram-overlays">
                {stackNodes.length > 0 ? (
                  <div className="ef-canvas-overlay-card">
                    <h4 className="ef-canvas-overlay-title">Tools &amp; Stack</h4>
                    <ul className="ef-canvas-overlay-list">
                      {stackNodes.map((tool) => (
                        <li key={tool.id}>
                          <button
                            type="button"
                            className="ef-pill"
                            data-tone="purple"
                            title={tool.id}
                            onClick={() => {
                              setActiveDiagramId(null);
                              selectNode(tool.id, false);
                            }}
                          >
                            {plainNodeTitle(tool)}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {qualityNodes.length > 0 ? (
                  <div className="ef-canvas-overlay-card">
                    <h4 className="ef-canvas-overlay-title">Quality Promises</h4>
                    <ul className="ef-canvas-overlay-list">
                      {qualityNodes.map((q) => (
                        <li key={q.id}>
                          <button
                            type="button"
                            className="ef-pill"
                            data-tone="green"
                            title={q.id}
                            onClick={() => {
                              setActiveDiagramId(null);
                              selectNode(q.id, false);
                            }}
                          >
                            {plainNodeTitle(q)}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* Multi-select floating action bar (Ctrl-click) */}
            {selectedIds.length > 1 ? (
              <div className="ef-multiselect-bar" role="toolbar" aria-label="Multi-node actions" data-testid="canvas-multiselect-bar">
                <span style={{ fontSize: 12, fontWeight: 600 }}>{selectedIds.length} selected</span>
                <button
                  type="button"
                  className="ef-inspector-btn primary"
                  onClick={() => handleAsk(`Explain how these ${String(selectedIds.length)} nodes interact.`, selectedIds)}
                >
                  Ask
                </button>
                <button
                  type="button"
                  className="ef-inspector-btn"
                  onClick={() => openMutationModal("change", selectedIds)}
                >
                  Change
                </button>
                <button
                  type="button"
                  className="ef-inspector-btn"
                  onClick={() => handleExplainImpact(selectedIds)}
                >
                  Explain combined impact
                </button>
                <button
                  type="button"
                  className="ef-inspector-btn"
                  onClick={() => {
                    setSelectedIds([]);
                    setImpactHighlightIds(new Set());
                  }}
                >
                  Clear
                </button>
              </div>
            ) : null}
          </div>
        </div>

        {/* Right Node Inspector (Design 1, ~580px, only when a single node is selected) */}
        {primarySelectedNode ? (
          <NodeInspector
            node={primarySelectedNode}
            allNodes={allNodes}
            allEdges={allEdges}
            askReply={askReply}
            impactResult={impactResult}
            busy={busy}
            onClose={() => {
              setSelectedIds([]);
              setAskReply(null);
              setImpactResult(null);
              setImpactHighlightIds(new Set());
            }}
            onJumpToNode={(id) => {
              setActiveDiagramId(null);
              selectNode(id, false);
            }}
            onAsk={(prompt) => handleAsk(prompt, [primarySelectedNode.id])}
            onOpenMutation={(kind) => openMutationModal(kind, [primarySelectedNode.id])}
            onExplainImpact={() => handleExplainImpact([primarySelectedNode.id])}
            onViewCode={handleViewCode}
          />
        ) : null}
      </div>

      {/* Confirmation / Preview Modal before mutating design */}
      {mutationModal ? (
        <div className="ef-canvas-modal-backdrop" role="dialog" aria-modal="true" data-testid="canvas-mutation-modal">
          <div className="ef-canvas-modal">
            <h3>
              {mutationModal.kind === "change"
                ? "Preview Change"
                : mutationModal.kind === "add_child"
                  ? "Add Child Node"
                  : mutationModal.kind === "remove_defer"
                    ? "Remove / Defer Node"
                    : "Correct Node"}
            </h3>
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--ef-muted)" }}>
              Targets:{" "}
              {mutationModal.nodeIds
                .map((id) => {
                  const n = nodeMap.get(id);
                  return n ? plainNodeTitle(n) : id;
                })
                .join(", ")}
            </p>
            <p style={{ margin: 0, fontSize: 12.5, color: "var(--ef-muted)" }}>
              {mutationModal.affectedIds.length > 0
                ? `${String(mutationModal.affectedIds.length)} connected node${mutationModal.affectedIds.length === 1 ? "" : "s"} will be reviewed for ripple effects.`
                : "No downstream nodes are linked to this change."}
            </p>
            <textarea
              rows={3}
              aria-label="Describe the change"
              placeholder={
                mutationModal.kind === "add_child"
                  ? "Title or description for the new child node…"
                  : "Describe what should change…"
              }
              value={mutationModal.draft}
              onChange={(event) => setMutationModal({ ...mutationModal, draft: event.target.value })}
            />
            <div className="ef-canvas-modal-actions">
              <button type="button" className="ef-inspector-btn" onClick={() => setMutationModal(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="ef-inspector-btn primary"
                data-action="confirm-mutation"
                onClick={confirmMutationModal}
              >
                Confirm change
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Visually hidden accessible list of nodes for screen readers */}
      <ul className="ef-canvas-sr-only" aria-label="Accessible canvas node list">
        {nonDiagramNodes.map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => selectNode(n.id, false)}>
              {plainNodeTitle(n)} ({classifyNode(n)})
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function CanvasApp(props: CanvasAppProps) {
  return (
    <ReactFlowProvider>
      <CanvasAppInner {...props} />
    </ReactFlowProvider>
  );
}
