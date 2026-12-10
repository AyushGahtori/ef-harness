// covers: AREA-PLAN — planning wave architecture groups features into waves
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
});
