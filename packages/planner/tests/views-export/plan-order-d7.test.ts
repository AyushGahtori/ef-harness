// covers: scorecard check 1 (D7) — the first 40 lines of ARCHITECTURE.md hold the overview, not in scope and the journeys
import { describe, expect, it } from "vitest";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { renderArchitectureMd } from "../../src/views-export/gold-plans/render-architecture-md.js";

function plan() {
  return assembleGoldPlan({ nodes: [], draft: {}, featurePlans: [], tasks: [] });
}

describe("ARCHITECTURE.md opening sections (D7)", () => {
  it("puts Not in scope before the journeys, with a one-line not-decided fallback when there is no data", () => {
    const head = renderArchitectureMd(plan()).split("\n").slice(0, 40);
    expect(head).toContain("## Overview");
    expect(head).toContain("## Not in scope");
    expect(head).toContain("Not in scope: not decided yet — see open questions.");
    expect(head.indexOf("## Not in scope")).toBeLessThan(head.indexOf("## Quality targets"));
  });

  it("prints the stated non-goals inside the first 40 lines", () => {
    const head = renderArchitectureMd(plan(), { nonGoals: ["Refunds and returns"] }).split("\n").slice(0, 40);
    expect(head).toContain("- Refunds and returns");
  });
});
