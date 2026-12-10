// covers: AREA-PLAN — feature plan guard refuses colliding write scopes
import { describe, expect, it } from "vitest";
import { FeaturePlannerV1Schema } from "@ef-harness/planner/feature-plan/schema.js";
import { featureRootFor } from "../../src/pipeline/pipeline-planning-inputs.js";
import { featureRootOf } from "../../src/pipeline/planning-stage-support.js";
import { normalizeFeaturePlanPayload, planContextFromModelInput } from "../../src/pipeline/feature-plan-guard.js";

const check = (id: string): Record<string, unknown> => ({
  id,
  kind: "unit",
  requirement_ids: [],
  visibility: "visible",
  entry_point: "src/features/deck/deck.ts",
  example: { input: "1", expected: "2", assertion: "expect(add(1)).toBe(2)" },
});

function modelPlan(): Record<string, unknown> {
  return {
    schema: "feature-planner@1",
    tasks: [
      { id: "deck-a", goal: "A", files: ["deck.ts"], touches: ["route"], requirements: [], depends_on: [], level: "Mid", behaviors: ["x", "y", "z"], task_type: "leaf", checks: [check("c1")], contract_ids: [], entity_ids: [] },
      { id: "deck-b", goal: "B", files: ["src/features/deck/b.ts"], touches: ["route"], requirements: [], depends_on: [], level: "Mid", behaviors: ["x"], task_type: "leaf", checks: [check("c2")], contract_ids: [], entity_ids: [] },
    ],
    wiring_tasks: [],
    journey_check: check("j1"),
    feature_integration: { id: "deck-int", goal: "I", files: ["wiring.ts"], touches: ["route"], requirements: [], level: "Senior", behaviors: ["wire"], task_type: "feature_integration", checks: [], contract_ids: [], entity_ids: [] },
  };
}

describe("Q04 feature plan guard", () => {
  const context = { featureId: "F-Deck", featureSlug: "deck", featureRoot: "src/features/deck", contracts: [], entities: [] };

  it("sets write_scope, the integration slot and the integration depends_on in code", () => {
    const normalized = normalizeFeaturePlanPayload(modelPlan(), context) as Record<string, unknown>;
    const doc = FeaturePlannerV1Schema.parse(normalized, "F-Deck");
    for (const task of [...doc.tasks, doc.integration]) {
      expect(task.writeScope).toEqual(task.files);
      expect(task.files.every((file) => file.startsWith("src/features/deck/"))).toBe(true);
    }
    expect(doc.integration.integrationSlot).toBe("096");
    expect(doc.integration.dependsOn).toEqual(["deck-a", "deck-b"]);
    expect(doc.tasks[0]?.behaviors).toHaveLength(3);
    expect(doc.tasks[0]?.exports).toEqual([]);
  });

  it("falls back to src/<slug> when no root is given", () => {
    const rest = Object.fromEntries(Object.entries(context).filter(([key]) => key !== "featureRoot")) as typeof context;
    const doc = FeaturePlannerV1Schema.parse(normalizeFeaturePlanPayload(modelPlan(), rest), "F-Deck");
    expect(doc.tasks[0]?.files[0]).toBe("src/deck/deck.ts");
  });

  it("still accepts an old plan: one behavior, write_scope and integration depends_on present", () => {
    const old = modelPlan();
    const tasks = old.tasks as Record<string, unknown>[];
    for (const task of tasks) {
      task.write_scope = task.files;
      task.integration_slot = null;
      task.behaviors = ["one"];
    }
    const integration = old.feature_integration as Record<string, unknown>;
    integration.write_scope = ["wiring.ts"];
    integration.integration_slot = "096";
    integration.depends_on = ["deck-a", "deck-b"];
    const doc = FeaturePlannerV1Schema.parse(normalizeFeaturePlanPayload(old, context), "F-Deck");
    expect(doc.tasks).toHaveLength(2);
    expect(doc.integration.dependsOn).toEqual(["deck-a", "deck-b"]);
  });

  it("emits exactly one root per feature from the topology", () => {
    expect(featureRootFor("deck", ["src/features", "tests"])).toBe("src/features/deck");
    expect(featureRootFor("deck", ["apps/web"])).toBe("src/deck");
    expect(featureRootOf({ id: "F-Deck", slug: "deck", writePaths: ["src/features/deck/**"] })).toBe("src/features/deck");
    expect(featureRootOf({ id: "F-Deck", slug: "deck" })).toBe("src/deck");
  });

  it("rebuilds the architecture context from the serialized model input", () => {
    const planContext = planContextFromModelInput(
      {
        featureId: "F-Deck",
        requirements: [],
        architectureContext: { featureRoot: "src/features/deck", ownedEndpoints: [{ route: "/api/deck" }], consumedEndpoints: [], upstreamExports: [] },
      },
      "F-Deck",
    );
    expect(planContext?.architectureContext?.featureRoot).toBe("src/features/deck");
    expect(planContext?.architectureContext?.ownedEndpoints).toEqual([{ route: "/api/deck" }]);
  });
});
