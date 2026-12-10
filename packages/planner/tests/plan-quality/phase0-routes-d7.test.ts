// covers: scorecard check 3 (D7) — a Phase 0 route such as GET /health is not a missing contract
import { describe, expect, it } from "vitest";
import { PHASE0_ROUTES } from "../../src/master-plan/phase0-catalog.js";
import { findContradictions, type ArchitectureFacts } from "../../src/plan-quality/index.js";

function task(verification: string): string {
  return [
    "## Task 001 Title",
    "- Task ID & Wave: Task 001 / wave 1 (F-Core-T001)",
    "- Depends On: none",
    "- Owned Write Scope: `src/core/**`",
    "#### Scope And Implementation Requirements",
    "- [ ] Do work.",
    "#### Verification, Testing And Acceptance Criteria",
    `- ${verification}`,
  ].join("\n");
}

const architecture: ArchitectureFacts = {
  contracts: [{ id: "SwipeRequest", route: "POST /api/swipes" }],
  featureRoots: { "F-Core": "src/core" },
};

describe("Phase 0 routes are not missing contracts (D7)", () => {
  it("lists GET /health as a Phase 0 route", () => {
    expect(PHASE0_ROUTES).toContain("GET /health");
  });

  it("flags GET /health when the facts do not own it, and not when they do", () => {
    const text = task("GET /health returns 200 when the service is up.");
    expect(findContradictions(text, architecture).map((issue) => issue.type)).toContain("route_not_in_contracts");
    expect(findContradictions(text, { ...architecture, phase0Routes: PHASE0_ROUTES }).map((issue) => issue.type)).not.toContain(
      "route_not_in_contracts",
    );
  });

  it("reads markdown emphasis after a route and a concrete id as the known parameter route", () => {
    const facts: ArchitectureFacts = { ...architecture, contracts: [{ id: "Match", route: "GET /api/matches/:id" }] };
    const text = task("GET /api/matches/match_123 returns the match, and **Client sends GET /health**: is served by the scaffold.");
    expect(findContradictions(text, facts).map((issue) => issue.detail)).toEqual([
      expect.stringContaining("GET /health is not a route of any contract"),
    ]);
  });
});
