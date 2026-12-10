// covers: AREA-PLAN — keeps P0.B1 and P0.B2 by default in brownfield mode
import { describe, expect, it } from "vitest";
import {
  Phase0RecipeGenerator,
  isSubsystemRewriteAuthorized,
} from "../../src/master-plan/index.js";

describe("brownfield B4 Phase 0 capability gaps, P0.B-Stabilize, and rewrite authorization", () => {
  it("keeps P0.B1 and P0.B2 by default in brownfield mode", () => {
    const plan = new Phase0RecipeGenerator().generate({
      projectKind: "web_saas",
      brownfield: true,
    });
    expect(plan.recipes.map((r) => r.id)).toEqual(["P0.B1", "P0.B2"]);
  });

  it("schedules P0.B-Stabilize and capability-gap Phase 0 recipes in parallel when requested (F-SB-08)", () => {
    const plan = new Phase0RecipeGenerator().generate({
      projectKind: "web_saas",
      brownfield: true,
      stabilize: true,
      capabilityGaps: ["database", "auth"],
    });
    expect(plan.recipes.map((r) => r.id)).toEqual([
      "P0.B1",
      "P0.B2",
      "P0.B-Stabilize",
      "P0.2",
      "P0.3",
    ]);
    for (const recipe of plan.recipes) {
      expect(recipe.stage).toBe("parallel");
      expect(recipe.dependsOn).toEqual([]);
    }
  });

  it("checks authorizedRewriteSubsystemIds (F-SB-09)", () => {
    expect(isSubsystemRewriteAuthorized(undefined, "billing")).toBe(false);
    expect(isSubsystemRewriteAuthorized(["billing"], "auth")).toBe(false);
    expect(isSubsystemRewriteAuthorized(["billing"], "billing")).toBe(true);
  });
});
