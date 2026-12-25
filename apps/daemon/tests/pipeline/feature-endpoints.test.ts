// covers: AREA-PLAN — once the architect has written contracts, no feature gets a guessed endpoint
import { describe, expect, it } from "vitest";
import { JitFeatureArchitectureSynthesizer, type FeatureInput, type SynthesisRequest } from "../../../../packages/planner/src/feature-arch/index.js";
import { featureEndpoints } from "../../src/pipeline/planning-wave-architecture.js";

const contracts = [
  { id: "contract:list-products", featureId: "F-products", route: "/api/products", method: "GET", consumers: ["F-catalog"] },
  { id: "contract:auth-session", featureId: "F-platform", route: "", method: "GET" },
] as never;
const saved = new Set(["contract:list-products"]);
const feature = (id: string, more: object = {}) => ({ id, slug: id.slice(2), title: id, ...more }) as never;

describe("a feature's endpoints", () => {
  it("are the contracts it uses when it owns none, and nothing when it uses none", () => {
    expect(featureEndpoints(feature("F-catalog"), "catalog", contracts, saved).endpoints.map((item) => [item.id, item.declared])).toEqual([["contract:list-products", true]]);
    const platform = featureEndpoints(feature("F-platform", { endpoints: [{ id: "EP-platform-1", method: "GET", path: "/api/platform", request: "{ }", response: "x", errors: [] }] }), "platform", contracts, saved);
    expect(platform).toEqual({ endpoints: [], noOwnEndpoint: true });
  });

  it("are guessed only while there is no contract at all", () => {
    expect(featureEndpoints(feature("F-catalog"), "catalog", [], new Set()).endpoints.map((item) => item.id)).toEqual(["EP-catalog"]);
  });
});

describe("two features that call the same request", () => {
  const route = [
    { id: "contract:list-products", featureId: "F-catalog", route: "/api/products", method: "GET", schemaName: "Products", consumers: ["F-orders"] },
    { id: "contract:create-order", featureId: "F-orders", route: "/api/orders", method: "POST", schemaName: "Order", consumers: [] },
  ] as never;
  const ids = new Set(["contract:list-products", "contract:create-order"]);
  const uses = { endpoints: [{ id: "EP-orders-1", method: "GET", path: "/api/products", request: "{ }", response: "x", errors: [] }] };

  function planned(slug: string, more: object = {}): FeatureInput {
    const id = `F-${slug}`;
    const { endpoints, noOwnEndpoint } = featureEndpoints(feature(id, more), slug, route, ids);
    return {
      id, slug, title: slug, surface: "api", requirements: [], specItems: [], edgeCases: [], writePaths: [`src/${slug}/index.ts`], schemaDeltas: [],
      endpoints, ...(noOwnEndpoint && endpoints.length === 0 ? { noInterface: true as const } : {}), cliCommands: [],
      seams: [{ templateId: "S-02", sharedName: `${endpoints[0]?.method} ${endpoints[0]?.path}`, peer: "phase0-api" }],
      transitions: [{ from: "idle", to: "active", event: "submit" }], failureModes: ["validation_error"], journey: ["Open"], screens: [], tags: ["route"],
      dependsOn: [], references: [], sequenceMermaid: "sequenceDiagram\n  User->>API: call\n  API-->>User: done", stateMermaid: "stateDiagram-v2\n  [*] --> idle\n  idle --> active", rules: [],
    };
  }

  it("leave it to its owner, and the other one only refers to it", () => {
    const request: SynthesisRequest = {
      mergedWave: 0, targetWave: 1, preCodePlan: true, waveTokenBudget: 400_000, requirements: [], collisionPolicy: "hoist-shared",
      skeleton: { locked: false, tables: [] }, features: [planned("catalog"), planned("orders", uses)],
    };
    const result = new JitFeatureArchitectureSynthesizer().synthesize(request);
    expect(result.status === "accepted" ? [] : result.issues.map((item) => `${item.code}: ${item.message}`)).toEqual([]);
    if (result.status !== "accepted") return;
    const nodes = result.nodes.filter((node) => node.kind === "contract").map((node) => node.id);
    expect(nodes).toEqual([]);
    const names = (id: string) => (result.nodes.find((node) => node.id === id)?.fields["registeredNames"] as { name: string }[]).map((item) => item.name);
    expect(names("F-orders")).toEqual(["POST /api/orders"]);
    expect(names("F-catalog")).toEqual(["GET /api/products"]);
    expect(result.edges.filter((edge) => edge.type === "consumes_contract").map((edge) => [edge.src, edge.dst])).toEqual([["F-orders", "contract:list-products"]]);
  });
});
