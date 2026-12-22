import { renderToStaticMarkup } from "react-dom/server";
import { renderCanvasSurface } from "./canvas-surface.js";
import { InteractiveArchitectureCanvas } from "./interactive-architecture-canvas.js";
import { MemoryGraphEventStream, defaultCanvasFilters, defaultViewport } from "./local-ports.js";
import type {
  CanvasLayoutPersistencePort,
  KnowledgeGraphRepoPort,
  ShellLayoutContextPort,
} from "./ports.js";
import { SavedNodePositionStore } from "./saved-node-position-store.js";
import { projectCanvasNode } from "./state-db-node.js";
import type {
  CanonicalGraphEdge,
  CanonicalGraphNode,
  ImpactEdgeType,
  SavedLayoutPosition,
  SemanticZoomLevel,
  ShellLayoutCanvasSlice,
} from "./types.js";

/**
 * Live adapter for the daemon `sections.architecture` document.
 *
 * `CanvasDaemonSession.architectureSnapshot()` answers with `{ revision, layout, outline }`. This
 * module validates that payload without trusting it, projects the published revision into the
 * canonical canvas graph, and renders it through the same `InteractiveArchitectureCanvas` the
 * Canvas tab mounts.
 */
export interface ArchitectureCanvasViewModel {
  readonly revisionId: string;
  readonly projectId: string | null;
  readonly viewLevel: SemanticZoomLevel;
  readonly publishedAt: number | null;
  readonly hasExistingCode?: boolean;
  readonly nodes: readonly CanonicalGraphNode[];
  readonly edges: readonly CanonicalGraphEdge[];
  readonly layout: readonly SavedLayoutPosition[];
}

/** The daemon tags a revision without a level as level 1 (`architectureSnapshot`). */
const FALLBACK_REVISION_LEVEL: SemanticZoomLevel = 1;

interface ParsedNode {
  readonly node: CanonicalGraphNode;
  readonly level: SemanticZoomLevel;
  readonly x: number | null;
  readonly y: number | null;
}

export function parseArchitecturePayload(payload: unknown): ArchitectureCanvasViewModel | null {
  if (!isRecord(payload)) return null;
  const revision = payload.revision;
  if (!isRecord(revision)) return null;
  const revisionId = readNonEmpty(revision.revisionId);
  if (revisionId === null) return null;
  const nodeEntries = revision.nodes;
  const edgeEntries = revision.edges;
  if (!Array.isArray(nodeEntries) || !Array.isArray(edgeEntries)) return null;
  const viewLevel = readLevel(revision.viewLevel) ?? FALLBACK_REVISION_LEVEL;

  const parsed: ParsedNode[] = [];
  const nodeIds = new Set<string>();
  for (const entry of nodeEntries) {
    const node = readNode(entry, viewLevel);
    if (node === null) continue;
    parsed.push(node);
    nodeIds.add(node.node.id);
  }

  const edges: CanonicalGraphEdge[] = [];
  const seenEdges = new Set<string>();
  for (const entry of edgeEntries) {
    const edge = readEdge(entry);
    // The daemon publishes the whole architecture edge set but only canvas-eligible nodes, so an
    // edge may point at a node the revision does not carry. Dangling edges stay out of the graph.
    if (edge === null || !nodeIds.has(edge.src) || !nodeIds.has(edge.dst)) continue;
    const key = `${edge.src}\u0000${edge.type}\u0000${edge.dst}`;
    if (seenEdges.has(key)) continue;
    seenEdges.add(key);
    edges.push(edge);
  }

  return {
    revisionId,
    projectId: readNonEmpty(revision.projectId),
    viewLevel,
    publishedAt: readNumber(revision.publishedAt),
    ...(typeof payload.hasExistingCode === "boolean"
      ? { hasExistingCode: payload.hasExistingCode }
      : typeof revision.hasExistingCode === "boolean"
        ? { hasExistingCode: revision.hasExistingCode }
        : {}),
    nodes: parsed.map((entry) => entry.node),
    edges,
    layout: readLayout(payload.layout, parsed, nodeIds),
  };
}

/**
 * `layout` rows win because they carry the user's pins; a published node without a row falls back
 * to the coordinates the revision itself published so `reproject()` never stacks nodes at 0,0.
 */
function readLayout(
  value: unknown,
  parsed: readonly ParsedNode[],
  nodeIds: ReadonlySet<string>,
): SavedLayoutPosition[] {
  const layout: SavedLayoutPosition[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      const row = readLayoutRow(entry);
      if (row === null || !nodeIds.has(row.nodeId)) continue;
      const key = layoutKey(row.nodeId, row.viewLevel);
      if (seen.has(key)) continue;
      seen.add(key);
      layout.push(row);
    }
  }
  for (const entry of parsed) {
    if (entry.x === null || entry.y === null) continue;
    const key = layoutKey(entry.node.id, entry.level);
    if (seen.has(key)) continue;
    seen.add(key);
    layout.push({
      nodeId: entry.node.id,
      viewLevel: entry.level,
      x: entry.x,
      y: entry.y,
      pinnedByUser: false,
    });
  }
  return layout;
}

function readNode(value: unknown, fallbackLevel: SemanticZoomLevel): ParsedNode | null {
  if (!isRecord(value)) return null;
  const id = readNonEmpty(value.id);
  const kind = readNonEmpty(value.kind);
  if (id === null || kind === null) return null;
  if (typeof value.title !== "string") return null;
  return {
    node: projectCanvasNode({
      id,
      kind,
      title: value.title,
      text: typeof value.text === "string" ? value.text : "",
      status: "active",
      fields: isRecord(value.fields) ? value.fields : {},
    }),
    level: readLevel(value.viewLevel) ?? fallbackLevel,
    x: readNumber(value.x),
    y: readNumber(value.y),
  };
}

function readEdge(value: unknown): CanonicalGraphEdge | null {
  if (!isRecord(value)) return null;
  const src = readNonEmpty(value.src);
  const dst = readNonEmpty(value.dst);
  const type = readNonEmpty(value.type);
  if (src === null || dst === null || type === null) return null;
  return { src, dst, type };
}

function readLayoutRow(value: unknown): SavedLayoutPosition | null {
  if (!isRecord(value)) return null;
  const nodeId = readNonEmpty(value.nodeId);
  const viewLevel = readLevel(value.viewLevel);
  const x = readNumber(value.x);
  const y = readNumber(value.y);
  if (nodeId === null || viewLevel === null || x === null || y === null) return null;
  return { nodeId, viewLevel, x, y, pinnedByUser: value.pinnedByUser === true };
}

function layoutKey(nodeId: string, viewLevel: SemanticZoomLevel): string {
  return `${nodeId}@${String(viewLevel)}`;
}

function readNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readLevel(value: unknown): SemanticZoomLevel | null {
  return value === 1 || value === 2 || value === 3 || value === 4 ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Read-only graph repo over one published revision; mirrors `MemoryKnowledgeGraphRepo`. */
export class DaemonArchitectureRepo implements KnowledgeGraphRepoPort {
  private nodes: readonly CanonicalGraphNode[] = [];
  private edges: readonly CanonicalGraphEdge[] = [];

  constructor(viewModel: ArchitectureCanvasViewModel | null) {
    if (viewModel !== null) this.load(viewModel.nodes, viewModel.edges);
  }

  load(nodes: readonly CanonicalGraphNode[], edges: readonly CanonicalGraphEdge[]): void {
    this.nodes = [...nodes];
    this.edges = [...edges];
  }

  listActiveNodes(): readonly CanonicalGraphNode[] {
    return this.nodes.filter((node) => node.status === "active" || node.status === "draft");
  }

  listActiveEdges(): readonly CanonicalGraphEdge[] {
    return this.edges;
  }

  getNode(nodeId: string): CanonicalGraphNode | null {
    return this.nodes.find((node) => node.id === nodeId) ?? null;
  }

  impactWalk(nodeId: string, edgeTypes: readonly ImpactEdgeType[]): readonly string[] {
    const allowed = new Set<string>(edgeTypes);
    const seen = new Set<string>([nodeId]);
    const queue = [nodeId];
    while (queue.length > 0) {
      const current = queue.shift();
      if (!current) break;
      for (const edge of this.edges) {
        if (!allowed.has(edge.type)) continue;
        if (edge.src === current && !seen.has(edge.dst)) {
          seen.add(edge.dst);
          queue.push(edge.dst);
        }
        if (edge.dst === current && !seen.has(edge.src)) {
          seen.add(edge.src);
          queue.push(edge.src);
        }
      }
    }
    return [...seen];
  }
}

export function createDaemonArchitectureRepo(
  viewModel: ArchitectureCanvasViewModel | null,
): DaemonArchitectureRepo {
  return new DaemonArchitectureRepo(viewModel);
}

export interface DaemonCanvasSlot {
  readonly canvas: InteractiveArchitectureCanvas;
  render(): string;
}

/**
 * Canvas slot the surface registry can mount: `render()` re-reads the daemon payload, reloads the
 * repo and layout only when the published `revisionId` moved, and answers with the same static
 * markup `renderCanvasSurface` produces today. No revision means an honest empty canvas.
 */
export function createDaemonCanvasSlot(payload: () => unknown): DaemonCanvasSlot {
  const read = (): ArchitectureCanvasViewModel | null => parseArchitecturePayload(readPayload(payload));
  const initial = read();
  const shell = new SlotCanvasShell();
  const layout = new RevisionLayoutPersistence(initial?.layout ?? []);
  const positions = new SavedNodePositionStore(layout);
  const graph = createDaemonArchitectureRepo(initial);
  const canvas = new InteractiveArchitectureCanvas({
    graph,
    events: new MemoryGraphEventStream(),
    shell,
    positions,
    useLayoutWorker: false,
  });
  let revisionId = initial?.revisionId ?? null;

  if (initial === null) {
    canvas.reproject();
  } else {
    positions.hydrate(initial.viewLevel);
    canvas.setSemanticZoomPill(initial.viewLevel);
  }

  return {
    canvas,
    render(): string {
      const next = read();
      const nextRevisionId = next?.revisionId ?? null;
      if (nextRevisionId !== revisionId) {
        revisionId = nextRevisionId;
        graph.load(next?.nodes ?? [], next?.edges ?? []);
        layout.replace(next?.layout ?? []);
        if (next === null) {
          canvas.reproject();
        } else {
          positions.hydrate(next.viewLevel);
          canvas.setSemanticZoomPill(next.viewLevel);
        }
      }
      return renderSlotMarkup(canvas);
    },
  };
}

function renderSlotMarkup(canvas: InteractiveArchitectureCanvas): string {
  const snapshot = canvas.readSnapshot();
  if (snapshot === null) return "<p>Architecture canvas</p>";
  try {
    return renderToStaticMarkup(renderCanvasSurface(snapshot));
  } catch {
    return "<p>Architecture canvas</p>";
  }
}

function readPayload(payload: () => unknown): unknown {
  try {
    return payload();
  } catch {
    return null;
  }
}

class SlotCanvasShell implements ShellLayoutContextPort {
  private slice: ShellLayoutCanvasSlice = {
    viewport: defaultViewport(),
    filters: defaultCanvasFilters(),
  };

  readCanvas(): ShellLayoutCanvasSlice {
    return this.slice;
  }

  writeCanvas(next: Partial<ShellLayoutCanvasSlice>): void {
    this.slice = {
      viewport: next.viewport ?? this.slice.viewport,
      filters: next.filters ?? this.slice.filters,
    };
  }

  /** The slot seeds its own viewport from the revision level, so a session is always present. */
  hasSavedSession(): boolean {
    return true;
  }
}

class RevisionLayoutPersistence implements CanvasLayoutPersistencePort {
  private rows: SavedLayoutPosition[] = [];

  constructor(rows: readonly SavedLayoutPosition[]) {
    this.replace(rows);
  }

  replace(rows: readonly SavedLayoutPosition[]): void {
    this.rows = [...rows];
  }

  loadAll(viewLevel: number): readonly SavedLayoutPosition[] {
    return this.rows.filter((row) => row.viewLevel === viewLevel);
  }

  upsert(row: SavedLayoutPosition): void {
    this.rows = this.rows.filter(
      (item) => item.nodeId !== row.nodeId || item.viewLevel !== row.viewLevel,
    );
    this.rows.push(row);
  }

  clearUnpinned(viewLevel: number): void {
    this.rows = this.rows.filter((row) => row.viewLevel !== viewLevel || row.pinnedByUser);
  }

  clearLevel(viewLevel: number): void {
    this.rows = this.rows.filter((row) => row.viewLevel !== viewLevel);
  }
}
