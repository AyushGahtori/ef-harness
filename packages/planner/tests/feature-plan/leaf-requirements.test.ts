// covers: BUG-011 — a leaf must implement a requirement when the caller asks (requireLeafRequirements), default unchanged
import { describe, expect, it } from "vitest";
import { FeaturePlanError, validateFeaturePlan } from "../../src/feature-plan/index.js";
import type { PlanContext } from "../../src/feature-plan/ports.js";
import type { ArchitectureContext, FeaturePlanDocument, PlannedCheck, PlannedTask, RequirementInput } from "../../src/feature-plan/types.js";

const ROOT = "src/features/deck";

const requirement: RequirementInput = {
  id: "REQ-deck",
  title: "Deck",
  ears: "Shoppers see a deck of cards.",
  oracleSketch: "list cards",
  touches: ["route"],
  trivial: false,
  nodeKind: "spec_item",
  kind: "api",
  entryPoint: "GET /api/deck",
  files: [`${ROOT}/deck.ts`],
  contractId: "contract:deck",
  entityId: null,
  ruleId: null,
};

const architectureContext: ArchitectureContext = {
  featureRoot: ROOT,
  ownedEndpoints: [{ method: "GET", route: "/api/deck", contractId: "contract:deck", responseType: "{ cards: Card[]; nextCursor?: string }" }],
  consumedEndpoints: [{ method: "GET", route: "/api/session" }],
};

function context(): PlanContext {
  return {
    featureId: "F-Deck",
    featureTitle: "Deck",
    architecture: { schema: "feature-architect@1", featureId: "F-Deck", passed: true, failures: [] },
    requirements: [requirement],
    contracts: [
      { id: "contract:deck", title: "deck", entryPoint: `${ROOT}/contracts/deck.ts`, schemaName: "Deck", route: "/api/deck", method: "GET", responseType: "{ cards: Card[]; nextCursor?: string }" },
    ],
    entities: [],
    architectureContext: architectureContext,
  };
}

function check(id: string): PlannedCheck {
  return {
    id,
    kind: "api",
    requirementIds: [requirement.id],
    visibility: "visible",
    entryPoint: "GET /api/deck",
    example: { input: "GET /api/deck", expected: "200", assertion: "expect(res.status).toBe(200)" },
  };
}

function leaf(overrides: Partial<PlannedTask> = {}): PlannedTask {
  const files = overrides.files ?? [`${ROOT}/deck.ts`];
  return {
    id: "deck-leaf",
    goal: "Serve the deck",
    writeScope: files,
    files,
    touches: ["route"],
    requirementIds: [requirement.id],
    dependsOn: [],
    level: "Mid",
    behaviors: ["returns cards", "pages with a cursor", "rejects a bad cursor"],
    taskType: "leaf",
    integrationSlot: null,
    contractIds: ["contract:deck"],
    entityIds: [],
    checks: [check("chk-deck")],
    ...overrides,
  };
}

function plan(tasks: PlannedTask[]): FeaturePlanDocument {
  const journey = check("journey-deck");
  return {
    schema: "feature-planner@1",
    featureId: "F-Deck",
    tasks,
    integration: {
      ...leaf({ id: "deck-int", files: [`${ROOT}/wiring.ts`], requirementIds: [], dependsOn: tasks.map((task) => task.id), taskType: "feature_integration", behaviors: ["wires the leaves"], contractIds: [], checks: [journey] }),
      integrationSlot: "096",
    },
    journeyCheck: journey,
  };
}

function thrown(fn: () => void): FeaturePlanError | undefined {
  try {
    fn();
  } catch (error) {
    if (error instanceof FeaturePlanError) return error;
    throw error;
  }
  return undefined;
}

describe("BUG-011 leaf requirements", () => {
  it("accepts a leaf that implements a requirement, in both modes", () => {
    const document = plan([leaf()]);
    expect(thrown(() => validateFeaturePlan(document, context(), { requireLeafRequirements: true }))).toBeUndefined();
    expect(thrown(() => validateFeaturePlan(document, context()))).toBeUndefined();
  });

  it("rejects a leaf with no requirement when the caller requires it, naming the leaf", () => {
    const error = thrown(() => validateFeaturePlan(plan([leaf({ requirementIds: [] })]), context(), { requireLeafRequirements: true }));
    expect(error).toBeDefined();
    expect(error!.code).toBe("invalid_model_output");
    expect(error!.message).toContain("Leaf deck-leaf implements no requirement");
    expect(error!.details.codes).toEqual(["invalid_model_output", "uncovered_requirement"]);
  });

  it("keeps the default mode unchanged: a leaf with no requirement is not rejected by this rule", () => {
    const error = thrown(() => validateFeaturePlan(plan([leaf({ requirementIds: [] })]), context()));
    // The plan still fails later, on the uncovered requirement; the leaf rule itself does not run.
    expect(error?.message ?? "").not.toContain("implements no requirement");
    expect(error?.code).toBe("uncovered_requirement");
  });

  it("the leaf rule does not reject the integration slot, which implements no requirement by design", () => {
    expect(thrown(() => validateFeaturePlan(plan([leaf()]), context(), { requireLeafRequirements: true }))).toBeUndefined();
  });
});
