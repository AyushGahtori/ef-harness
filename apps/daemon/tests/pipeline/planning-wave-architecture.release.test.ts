// covers: AREA-PLAN — planning wave architecture groups features into waves
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindKnowledgeGraph } from "@ef-harness/db";
import {
  PlanningStage,
  type PlanningContractSpec,
  type PlanningFeatureSpec,
  type PlanningRequirementSpec,
} from "../../src/pipeline/planning-stage.js";
import { synthesizeSingleWaveArchitecture } from "../../src/pipeline/planning-wave-architecture.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("planning-wave-arch");
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  }
});

function createTestStage(): PlanningStage {
  const { stateDb, rootDir } = stateDbPool.open();
  const workspaceRoot = path.join(rootDir, "workspace", String(Math.random()).slice(2));
  dirs.push(workspaceRoot);
  return new PlanningStage({
    stateDb,
    workspaceDir: workspaceRoot,
    now: () => 1_700_000_000_000,
  });
}

describe("synthesizeSingleWaveArchitecture", () => {
  it("ignores route-less contracts and falls back to EP-<slug> without emitting empty endpoint paths", async () => {
    const stage = createTestStage();
    const features: PlanningFeatureSpec[] = [
      {
        id: "F-Core",
        slug: "core",
        title: "Core",
        surface: "web",
      },
    ];
    const requirements: PlanningRequirementSpec[] = [
      {
        id: "REQ-CORE-1",
        featureId: "F-Core",
        title: "Render core view",
        ears: "When the user opens Core, the system shall render the main workspace.",
        oracleSketch: "Main workspace is visible.",
      },
    ];
    const contracts: PlanningContractSpec[] = [
      {
        id: "contract:auth-session",
        featureId: "F-Core",
        title: "contract:auth-session",
        entryPoint: "src/core/contracts/auth-session.ts",
        schemaName: "AuthSession",
        route: "",
      },
    ];

    const result = await synthesizeSingleWaveArchitecture(
      stage,
      1,
      features,
      [],
      requirements,
      contracts,
      undefined,
      200_000,
    );

    expect(result).not.toBeNull();
    expect(result?.persisted).toBe(true);
    expect(result?.drafted.status).toBe("accepted");
    expect(result?.drafted.issues).toEqual([]);

    const contractNodes = result?.drafted.nodes.filter((node) => node.kind === "contract") ?? [];
    expect(contractNodes.length).toBeGreaterThan(0);
    for (const contractNode of contractNodes) {
      const endpointPath = contractNode.fields.path;
      expect(typeof endpointPath).toBe("string");
      expect((endpointPath as string).trim().length).toBeGreaterThan(0);
      expect((endpointPath as string).startsWith("/")).toBe(true);
    }
    expect(
      contractNodes.some((node) => node.id === "EP-core" && node.fields.path === "/api/core"),
    ).toBe(true);

    const screenEndpoints = result?.drafted.screenSpecs.flatMap((screen) => screen.endpoints) ?? [];
    expect(screenEndpoints.length).toBeGreaterThan(0);
    for (const endpoint of screenEndpoints) {
      expect(endpoint.path.trim().length).toBeGreaterThan(0);
      expect(endpoint.path.startsWith("/")).toBe(true);
    }
  });

  it("keeps valid HTTP contracts and preserves their method when mixed with route-less contracts", async () => {
    const stage = createTestStage();
    const features: PlanningFeatureSpec[] = [
      {
        id: "F-Core",
        slug: "core",
        title: "Core",
        surface: "web",
      },
    ];
    const requirements: PlanningRequirementSpec[] = [
      {
        id: "REQ-CORE-1",
        featureId: "F-Core",
        title: "List items",
        ears: "When the user opens Core, the system shall fetch items.",
        oracleSketch: "Items list renders.",
      },
    ];
    const contracts: PlanningContractSpec[] = [
      {
        id: "contract:auth-session",
        featureId: "F-Core",
        title: "contract:auth-session",
        entryPoint: "src/core/contracts/auth-session.ts",
        schemaName: "AuthSession",
        route: "",
      },
      {
        id: "contract:list-items",
        featureId: "F-Core",
        title: "List Items",
        entryPoint: "src/core/contracts/list-items.ts",
        schemaName: "ListItems",
        method: "GET",
        route: "/api/items",
      },
    ];

    const result = await synthesizeSingleWaveArchitecture(
      stage,
      1,
      features,
      [],
      requirements,
      contracts,
      undefined,
      200_000,
    );

    expect(result?.persisted).toBe(true);
    expect(result?.drafted.status).toBe("accepted");

    const contractNodes = result?.drafted.nodes.filter((node) => node.kind === "contract") ?? [];
    expect(contractNodes).toHaveLength(1);
    expect(contractNodes[0]?.id).toBe("contract:list-items");
    expect(contractNodes[0]?.fields.method).toBe("GET");
    expect(contractNodes[0]?.fields.path).toBe("/api/items");

    const screenEndpoints = result?.drafted.screenSpecs.flatMap((screen) => screen.endpoints) ?? [];
    expect(screenEndpoints.length).toBeGreaterThan(0);
    for (const endpoint of screenEndpoints) {
      expect(endpoint.path.trim().length).toBeGreaterThan(0);
      expect(endpoint.path).toBe("/api/items");
      expect(endpoint.method).toBe("GET");
    }
  });

  it("links the architect's contract for a path and neither invents a GET nor writes over the contract", async () => {
    const { stateDb, rootDir } = stateDbPool.open();
    const stage = new PlanningStage({ stateDb, workspaceDir: path.join(rootDir, "workspace", "declared"), now: () => 1_700_000_000_000 });
    const fields = { route: "/api/orders", method: "POST", feature: "F-Orders", response_type: "{ orderNumber: string }" };
    bindKnowledgeGraph(stateDb).commitChangeSet({
      origin: "planner",
      author: "seed",
      summary: "design",
      nodes: [
        { op: "create", id: "F-Orders", kind: "feature", title: "Orders", text: "Orders", status: "active", fields: {} },
        { op: "create", id: "contract:place-order", kind: "contract", title: "Place order", text: "POST /api/orders places an order", status: "active", fields },
      ],
      edges: [{ op: "create", src: "F-Orders", type: "produces_contract", dst: "contract:place-order" }],
    });
    const result = await synthesizeSingleWaveArchitecture(
      stage,
      1,
      [{ id: "F-Orders", slug: "orders", title: "Orders", surface: "web", endpoints: [{ id: "EP-orders-1", method: "POST", path: "/api/orders", request: "{ }", response: "OrdersResponse", errors: ["400"] }] }],
      [],
      [{ id: "REQ-1", featureId: "F-Orders", title: "Order", ears: "When a customer orders, the system shall save the order.", oracleSketch: "An order number shows." }],
      [{ id: "contract:place-order", featureId: "F-Orders", title: "Place order", entryPoint: "src/orders/contracts/place-order.ts", schemaName: "PlaceOrder", route: "/api/orders", method: "POST" }],
      undefined,
      200_000,
    );
    expect(result?.drafted.issues).toEqual([]);
    expect(result?.persisted).toBe(true);
    const contracts = stateDb.writer.all("SELECT id, title, json_extract(fields, '$.response_type') AS answer FROM nodes WHERE kind = 'contract' AND status = 'active'");
    expect(contracts).toEqual([{ id: "contract:place-order", title: "Place order", answer: "{ orderNumber: string }" }]);
    expect(result?.drafted.screenSpecs.flatMap((screen) => screen.endpoints).map((endpoint) => `${endpoint.method} ${endpoint.path}`)).toContain("POST /api/orders");
  });
});
