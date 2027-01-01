// covers: routeMatches is the public barrel export the daemon imports
import { describe, expect, it } from "vitest";
import { routeMatches } from "../../src/index.js";

describe("routeMatches barrel export", () => {
  it("matches an equal route and rejects a different path", () => {
    expect(routeMatches("/api/orders/:id", "/api/orders/7")).toBe(true);
    expect(routeMatches("/api/orders/:id", "/api/cart")).toBe(false);
  });
});
