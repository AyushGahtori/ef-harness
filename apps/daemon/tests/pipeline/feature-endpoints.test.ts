// covers: AREA-PLAN — once the architect has written contracts, no feature gets a guessed endpoint
import { describe, expect, it } from "vitest";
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
