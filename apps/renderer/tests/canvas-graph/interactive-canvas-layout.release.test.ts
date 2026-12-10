// covers: AREA-UI — a 300-node graph lays out in ELK with 600+ edges, keeps pinned anchors, and stays off the main thread (release: timing budget, not a fast test)
import { beforeAll, describe, expect, it } from "vitest";
import { threadId } from "node:worker_threads";
import { ElkIncrementalLayoutEngine } from "../../src/canvas/graph/elk-incremental-layout-engine.js";
import { projectCanvasGraph } from "../../src/canvas/graph/graph-projection.js";
import { SemanticZoomController } from "../../src/canvas/graph/semantic-zoom.js";
import { CanvasSearchAndFilterBar } from "../../src/canvas/graph/canvas-search-and-filter-bar.js";
import { SavedNodePositionStore } from "../../src/canvas/graph/saved-node-position-store.js";
import { FixtureCanvasLayoutPersistence } from "./memory-ports.js";
import { buildSyntheticGraph } from "./fixtures.js";
import { installNodeLayoutHost } from "./layout-host.js";

beforeAll(() => {
  installNodeLayoutHost();
});

describe("large graph layout", () => {
  it("lays out 300 nodes and 600+ edges without losing pinned anchors", async () => {
    const engine = new ElkIncrementalLayoutEngine();
    const store = new SavedNodePositionStore(new FixtureCanvasLayoutPersistence());
    const { nodes, edges } = buildSyntheticGraph(300);
    expect(edges.length).toBeGreaterThanOrEqual(600);
    const level = 2 as const;
    store.hydrate(level);
    for (let i = 0; i < 8; i += 1) store.pinDragged(`N${i + 1}`, level, i * 120, 40);

    const points = await engine.layoutIncremental({
      nodeIds: nodes.map((item) => item.id),
      edges,
      pinned: store.listPinned(level),
    });
    store.applyLayout(points, level);

    for (let i = 0; i < 8; i += 1) {
      expect(store.positionFor(`N${i + 1}`, level)).toEqual({ x: i * 120, y: 40 });
    }
    expect(engine.lastWorkerThreadId).not.toBe(threadId);
    expect(engine.lastMainThreadBlockingMs).toBeLessThan(50);
    const snap = projectCanvasGraph({
      nodes,
      edges,
      viewport: { x: 0, y: 0, zoom: 0.35 },
      zoomController: new SemanticZoomController(),
      positions: store,
      filters: new CanvasSearchAndFilterBar(),
      focusNodeId: null,
      focusNeighborhood: false,
    });
    const clusters = snap.nodes.filter((item) => item.kind === "feature" || item.id.startsWith("cluster-"));
    expect(clusters.length).toBeGreaterThan(0);
    expect(clusters.length).toBeLessThanOrEqual(15);
    expect(snap.semanticLevel).toBe(1);
  });
});
