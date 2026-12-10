// covers: contradiction check exempts an expected 404/405 for an unknown route, and still reports duplicate owners (D8)
import { describe, expect, it } from "vitest";
import { findContradictions, type ArchitectureFacts } from "../../src/plan-quality/index.js";

function task(number: number, verification: string[], scope: string[] = []): string {
  return [
    `## Task ${String(number).padStart(3, "0")} Title`,
    `- Task ID & Wave: Task ${String(number).padStart(3, "0")} / wave 1 (F-Core-T${String(number).padStart(3, "0")})`,
    "- Depends On: none",
    "- Owned Write Scope: `src/core/**`",
    "#### Scope And Implementation Requirements",
    ...scope,
    "#### Verification, Testing And Acceptance Criteria",
    ...verification.map((line) => `- ${line}`),
  ].join("\n");
}

const facts: ArchitectureFacts = {
  contracts: [{ id: "SwipeRequest", route: "POST /api/swipes" }],
  featureRoots: { "F-Core": "src/core" },
};

const types = (text: string, architecture: ArchitectureFacts = facts) => findContradictions(text, architecture).map((issue) => issue.type);

describe("expected 404 or 405 is not a contradiction (D8)", () => {
  it("does not flag a route whose expected status is 404 on the same line", () => {
    const text = task(1, ["**Client sends GET /anything-else**: Response is 404 with a not-found body."]);
    expect(types(text)).not.toContain("route_not_in_contracts");
  });

  it("does not flag a route whose expected status is 405", () => {
    const text = task(1, ["DELETE /api/swipes returns 405 Method Not Allowed."]);
    expect(types(text)).not.toContain("route_not_in_contracts");
  });

  it("still flags a route with no expected miss", () => {
    const text = task(1, ["GET /other returns 200 with the list."]);
    expect(types(text)).toContain("route_not_in_contracts");
  });

  it("still reports a duplicate route owner", () => {
    const owner = ["- Implement GET /api/cart in this task."];
    const text = [task(1, ["Cart route works."], owner), task(2, ["Cart route works."], owner)].join("\n\n");
    expect(types(text, { ...facts, contracts: [{ id: "Cart", route: "GET /api/cart" }] })).toContain("duplicate_route_owner");
  });
});
