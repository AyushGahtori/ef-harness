import { describe, expect, it, vi } from "vitest";
import {
  createDaemonArchitectureRepo,
  createDaemonCanvasSlot,
  parseArchitecturePayload,
} from "../../src/canvas/graph/daemon-architecture-repo.js";

const API_GATEWAY = {
  id: "arch.api_gateway",
  kind: "arch_node",
  title: "API gateway",
  text: "terminates TLS and routes requests",
  archRole: "service",
  featureId: null,
  knowledgeGraphNodeId: "arch.api_gateway",
  viewLevel: 1,
  x: 80,
  y: 80,
  fields: { basis: "derived", arch_role: "service", layer: "change" },
} as const;

const ORDERS_FEATURE = {
  id: "F-ORDERS",
  kind: "feature",
  title: "Order intake",
  text: "capture and validate orders",
  archRole: null,
  featureId: "F-ORDERS",
  knowledgeGraphNodeId: "F-ORDERS",
  viewLevel: 1,
  x: 360,
  y: 80,
  fields: { basis: "explicit", feature: "F-ORDERS" },
} as const;

const ORDERS_DB = {
  id: "arch.orders_db",
  kind: "arch_node",
  title: "Orders database",
  text: "postgres cluster",
  archRole: "datastore",
  featureId: null,
  knowledgeGraphNodeId: "arch.orders_db",
  viewLevel: 1,
  x: 640,
  y: 80,
  fields: { basis: "observed", arch_role: "datastore", layer: "today" },
} as const;

const PAYMENTS_SERVICE = {
  id: "arch.payments",
  kind: "arch_node",
  title: "Payments service",
  text: "stripe adapter",
  archRole: "service",
  featureId: null,
  knowledgeGraphNodeId: "arch.payments",
  viewLevel: 1,
  x: 80,
  y: 240,
  fields: { basis: "proposed", arch_role: "service", layer: "change" },
} as const;

/** Shaped exactly like `CanvasDaemonSession.architectureSnapshot()`. */
function revisionPayload(
  revisionId: string,
  nodes: readonly unknown[],
  edges: readonly unknown[],
  layout: readonly unknown[] = [],
): unknown {
  return {
    revision: {
      revisionId,
      revisionNumber: 7,
      projectId: "proj-kitchen",
      publishedAt: 1_735_000_000_000,
      viewLevel: 1,
      nodes,
      edges,
      knowledgeGraphLinks: [],
    },
    layout,
    outline: { sections: [] },
  };
}

const PUBLISHED = revisionPayload(
  "rev-arch-7",
  [API_GATEWAY, ORDERS_FEATURE, ORDERS_DB],
  [
    { src: "F-ORDERS", type: "depends_on", dst: "arch.api_gateway" },
    { src: "arch.api_gateway", type: "consumes_contract", dst: "arch.orders_db" },
    { src: "arch.orders_db", type: "cites", dst: "plan.step_1" },
  ],
  [{ nodeId: "arch.api_gateway", viewLevel: 1, x: 120, y: 64, pinnedByUser: true }],
);

describe("parseArchitecturePayload", () => {
  it("projects a published daemon revision into the canvas graph", () => {
    const model = parseArchitecturePayload(PUBLISHED);
    expect(model).not.toBeNull();
    expect(model?.revisionId).toBe("rev-arch-7");
    expect(model?.projectId).toBe("proj-kitchen");
    expect(model?.publishedAt).toBe(1_735_000_000_000);
    expect(model?.viewLevel).toBe(1);
    expect(model?.nodes.map((node) => node.title)).toEqual([
      "API gateway",
      "Order intake",
      "Orders database",
    ]);
    expect(model?.nodes.map((node) => node.kind)).toEqual(["arch_node", "feature", "arch_node"]);
    expect(model?.nodes.map((node) => node.basis)).toEqual(["derived", "explicit", "observed"]);
    expect(model?.nodes.map((node) => node.status)).toEqual(["active", "active", "active"]);
    expect(model?.nodes.map((node) => node.feature)).toEqual([null, "F-ORDERS", null]);
    expect(model?.edges).toHaveLength(2);
    expect(model?.layout).toHaveLength(3);
    expect(model?.layout[0]).toEqual({
      nodeId: "arch.api_gateway",
      viewLevel: 1,
      x: 120,
      y: 64,
      pinnedByUser: true,
    });
    expect(model?.layout[1]).toEqual({
      nodeId: "F-ORDERS",
      viewLevel: 1,
      x: 360,
      y: 80,
      pinnedByUser: false,
    });
  });

  it("serves the revision through the canvas repo port", () => {
    const repo = createDaemonArchitectureRepo(parseArchitecturePayload(PUBLISHED));
    expect(repo.listActiveNodes()).toHaveLength(3);
    expect(repo.listActiveEdges()).toHaveLength(2);
    expect(repo.getNode("F-ORDERS")?.title).toBe("Order intake");
    expect(repo.getNode("arch.missing")).toBeNull();
    expect([...repo.impactWalk("arch.orders_db", ["consumes_contract"])].sort()).toEqual([
      "arch.api_gateway",
      "arch.orders_db",
    ]);
    expect(createDaemonArchitectureRepo(null).listActiveNodes()).toEqual([]);
  });

  it("mounts the published revision on the canvas slot", () => {
    const slot = createDaemonCanvasSlot(() => PUBLISHED);
    const snapshot = slot.canvas.readSnapshot();
    expect(snapshot?.nodes.map((node) => node.id)).toEqual([
      "arch.api_gateway",
      "F-ORDERS",
      "arch.orders_db",
    ]);
    expect(snapshot?.edges).toHaveLength(2);
    const html = slot.render();
    expect(html).toContain('aria-label="Architecture canvas"');
    expect(html).toContain("API gateway (arch_node)");
    expect(html).toContain("Order intake (feature)");
  });
});

describe("parseArchitecturePayload rejection", () => {
  it("returns null for anything that is not a revision document", () => {
    expect(parseArchitecturePayload(null)).toBeNull();
    expect(parseArchitecturePayload(undefined)).toBeNull();
    expect(parseArchitecturePayload("architecture")).toBeNull();
    expect(parseArchitecturePayload({})).toBeNull();
    expect(parseArchitecturePayload({ revision: null })).toBeNull();
    expect(parseArchitecturePayload({ revision: { revisionId: 42 } })).toBeNull();
    expect(parseArchitecturePayload({ revision: { revisionId: "" } })).toBeNull();
    expect(parseArchitecturePayload({ revision: { revisionId: "rev-1", nodes: "nope" } })).toBeNull();
    expect(
      parseArchitecturePayload({ revision: { revisionId: "rev-1", nodes: [], edges: {} } }),
    ).toBeNull();
  });

  it("drops malformed node and edge rows instead of inventing a graph", () => {
    const model = parseArchitecturePayload(
      revisionPayload(
        "rev-arch-2",
        [API_GATEWAY, { id: "arch.broken" }, { kind: "arch_node", title: "No id" }],
        [
          { src: "F-ORDERS", type: "depends_on", dst: "" },
          { src: "arch.api_gateway", type: "depends_on" },
        ],
      ),
    );
    expect(model?.nodes.map((node) => node.id)).toEqual(["arch.api_gateway"]);
    expect(model?.edges).toEqual([]);
  });
});

describe("daemon canvas slot empty state", () => {
  it("renders an honest empty canvas when no revision is published", () => {
    const slot = createDaemonCanvasSlot(() => null);
    expect(slot.canvas.readSnapshot()?.nodes).toEqual([]);
    expect(slot.canvas.readSnapshot()?.edges).toEqual([]);
    const html = slot.render();
    expect(html).toContain('aria-label="Architecture canvas"');
    expect(html).toContain("No architecture nodes in this view");
    expect(html).not.toContain("Discovery");
    expect(html).not.toContain("discover-root");
    expect(html).not.toContain("(project)");
  });

  it("treats an invalid payload and a throwing accessor as no revision", () => {
    const invalid = createDaemonCanvasSlot(() => ({ revision: null, layout: [], outline: {} }));
    expect(invalid.render()).toContain("No architecture nodes in this view");
    const throwing = createDaemonCanvasSlot(() => {
      throw new Error("snapshot not hydrated");
    });
    expect(throwing.canvas.readSnapshot()?.nodes).toEqual([]);
    expect(throwing.render()).toContain("Architecture canvas");
  });
});

describe("daemon canvas slot revision tracking", () => {
  it("reprojects on a new revisionId and keeps the snapshot when it repeats", () => {
    let payload: unknown = PUBLISHED;
    const slot = createDaemonCanvasSlot(() => payload);
    const reproject = vi.spyOn(slot.canvas, "reproject");
    const before = slot.canvas.readSnapshot();

    expect(slot.render()).toContain("API gateway");
    expect(reproject).not.toHaveBeenCalled();
    expect(slot.canvas.readSnapshot()).toBe(before);
    expect(slot.render()).toContain("API gateway");
    expect(reproject).not.toHaveBeenCalled();

    payload = revisionPayload("rev-arch-8", [PAYMENTS_SERVICE], []);
    expect(slot.render()).toContain("Payments service");
    expect(reproject).toHaveBeenCalledTimes(1);
    expect(slot.canvas.readSnapshot()?.nodes.map((node) => node.label)).toEqual([
      "Payments service",
    ]);
    expect(slot.canvas.readSnapshot()?.nodes.map((node) => node.id)).not.toContain(
      "arch.api_gateway",
    );

    slot.render();
    expect(reproject).toHaveBeenCalledTimes(1);

    payload = null;
    expect(slot.render()).toContain("No architecture nodes in this view");
    expect(reproject).toHaveBeenCalledTimes(2);
  });
});
