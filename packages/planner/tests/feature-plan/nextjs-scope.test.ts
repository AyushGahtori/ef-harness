// covers: AREA-PLAN — WP15: Next.js feature tasks may write App Router pages and API routes; only Phase 0 writes db/
import { describe, expect, it } from "vitest";
import { FeaturePlanError, validateFeaturePlan } from "../../src/feature-plan/index.js";
import type { PlanContext } from "../../src/feature-plan/ports.js";
import { NEXT_APP_FILE_GLOBS, assertNoPhase0OwnedWrites, assertWithinFeatureRoot } from "../../src/feature-plan/scope.js";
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

function architecture(stack: readonly string[]): ArchitectureContext {
  return {
    featureRoot: ROOT,
    stack: stack.map((name) => ({ name })),
    ownedEndpoints: [{ method: "GET", route: "/api/deck", contractId: "contract:deck", responseType: "{ cards: Card[]; nextCursor?: string }" }],
    consumedEndpoints: [{ method: "GET", route: "/api/session" }],
  };
}

function context(stack: readonly string[]): PlanContext {
  return {
    featureId: "F-Deck",
    featureTitle: "Deck",
    architecture: { schema: "feature-architect@1", featureId: "F-Deck", passed: true, failures: [] },
    requirements: [requirement],
    contracts: [
      { id: "contract:deck", title: "deck", entryPoint: `${ROOT}/contracts/deck.ts`, schemaName: "Deck", route: "/api/deck", method: "GET", responseType: "{ cards: Card[]; nextCursor?: string }" },
    ],
    entities: [],
    architectureContext: architecture(stack),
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

function leaf(files: string[]): PlannedTask {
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
  } as unknown as PlannedTask;
}

function plan(tasks: PlannedTask[]): FeaturePlanDocument {
  const integration = {
    ...leaf([`${ROOT}/wiring.ts`]),
    id: "deck-int",
    requirementIds: [],
    dependsOn: tasks.map((task) => task.id),
    taskType: "feature_integration",
    behaviors: ["wires the leaves"],
    contractIds: [],
    checks: [check("journey-deck")],
    integrationSlot: "096",
  } as unknown as PlannedTask;
  return { schema: "feature-planner@1", featureId: "F-Deck", tasks, integration, journeyCheck: check("journey-deck") } as unknown as FeaturePlanDocument;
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

describe("Next.js feature scope (WP15)", () => {
  it("accepts a feature page and an API route under src/app for Next.js", () => {
    const pageLeaf = leaf(["src/app/deck/page.tsx", "src/app/api/deck/route.ts"]);
    expect(thrown(() => validateFeaturePlan(plan([pageLeaf]), context(["Next.js"])))).toBeUndefined();
    expect(() => assertWithinFeatureRoot(pageLeaf, ROOT, [...NEXT_APP_FILE_GLOBS])).not.toThrow();
  });

  it("rejects the same App Router file for a stack that is not Next.js", () => {
    const error = thrown(() => validateFeaturePlan(plan([leaf(["src/app/deck/page.tsx"])]), context(["Node.js"])));
    expect(error?.code).toBe("file_outside_feature_root");
    expect(error?.message).toContain("src/app/deck/page.tsx");
  });

  it("says every wrong place at once, so that one repair round can fix them all", () => {
    const files = ["src/app/owner/page.tsx", "src/app/api/owner/route.ts", "src/app/setup/page.tsx", "src/app/api/setup/route.ts", "src/app/login/page.tsx"];
    const leaves = files.map((file, index) => ({ ...leaf([file]), id: `leaf-${String(index)}`, checks: [check(`chk-${String(index)}`)] }) as PlannedTask);
    const error = thrown(() => validateFeaturePlan(plan(leaves), context(["Node.js"])));
    expect(error?.code).toBe("file_outside_feature_root");
    for (const file of files) expect(error?.message).toContain(file);
    expect(error?.details.codes).toEqual(["file_outside_feature_root"]);
  });

  it("says faults of different kinds at once", () => {
    const wrong = { ...leaf(["src/app/deck/page.tsx"]), dependsOn: ["nothing"] } as PlannedTask;
    const error = thrown(() => validateFeaturePlan(plan([wrong]), context(["Node.js"])));
    expect(error?.details.codes).toEqual(["dangling_node", "file_outside_feature_root"]);
  });

  it("keeps the feature root for Next.js files outside src/app", () => {
    const error = thrown(() => assertWithinFeatureRoot(leaf(["src/lib/other.ts"]), ROOT, [...NEXT_APP_FILE_GLOBS]));
    expect(error?.code).toBe("file_outside_feature_root");
  });

  it("only Phase 0 writes schema and migrations: a feature task that writes db/ is rejected, even for Next.js", () => {
    const error = thrown(() => validateFeaturePlan(plan([leaf(["db/migrations/0002_deck.sql"])]), context(["Next.js"])));
    expect(error?.code).toBe("phase0_owned_file");
    expect(error?.message).toContain("db/migrations/0002_deck.sql");
    expect(() => assertNoPhase0OwnedWrites(leaf(["src/features/deck/deck.ts"]))).not.toThrow();
  });
});
