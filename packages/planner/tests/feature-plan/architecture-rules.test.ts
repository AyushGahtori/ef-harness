// covers: AREA-PLAN — accepts a valid plan with three behaviors
import { describe, expect, it } from "vitest";
import {
  FeaturePlanError,
  FeaturePlannerV1Schema,
  buildPlannerModelInput,
  deterministicFeaturePlan,
  validateFeaturePlan,
} from "../../src/feature-plan/index.js";
import type { PlanContext } from "../../src/feature-plan/ports.js";
import { routeMatches, routesInText } from "../../src/feature-plan/scope.js";
import { fieldsOfType } from "../../src/feature-plan/validate-plan.js";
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

function context(overrides: Partial<ArchitectureContext> = {}): PlanContext {
  return {
    featureId: "F-Deck",
    featureTitle: "Deck",
    architecture: { schema: "feature-architect@1", featureId: "F-Deck", passed: true, failures: [] },
    requirements: [requirement],
    contracts: [
      { id: "contract:deck", title: "deck", entryPoint: `${ROOT}/contracts/deck.ts`, schemaName: "Deck", route: "/api/deck", method: "GET", responseType: "{ cards: Card[]; nextCursor?: string }" },
    ],
    entities: [],
    architectureContext: { ...architectureContext, ...overrides },
  };
}

function check(id: string, input: string, assertion: string, kind: "api" | "unit" = "api"): PlannedCheck {
  return {
    id,
    kind,
    requirementIds: [requirement.id],
    visibility: "visible",
    entryPoint: kind === "api" ? "GET /api/deck" : "src/features/deck/deck.ts",
    example: { input, expected: "200", assertion },
  };
}

function task(overrides: Partial<PlannedTask> = {}): PlannedTask {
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
    checks: [check("chk-deck", "GET /api/deck", "expect(res.status).toBe(200)")],
    ...overrides,
  };
}

function plan(leaf: PlannedTask): FeaturePlanDocument {
  const journey = check("journey-deck", "GET /api/deck", "expect(res.status).toBe(200)");
  return {
    schema: "feature-planner@1",
    featureId: "F-Deck",
    tasks: [leaf],
    integration: {
      ...task({ id: "deck-int", files: [`${ROOT}/wiring.ts`], requirementIds: [], dependsOn: [leaf.id], taskType: "feature_integration", behaviors: ["wires the leaves"], contractIds: [], checks: [journey] }),
      integrationSlot: "096",
    },
    journeyCheck: journey,
  };
}

function message(fn: () => void): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof FeaturePlanError) return `${error.code}: ${error.message}`;
    throw error;
  }
  return "";
}

describe("Q04 architecture rules", () => {
  it("accepts a valid plan with three behaviors", () => {
    expect(message(() => validateFeaturePlan(plan(task()), context()))).toBe("");
  });

  it("rejects a file outside the feature root and names the root", () => {
    const text = message(() => validateFeaturePlan(plan(task({ files: ["src/shared/deck.ts"] })), context()));
    expect(text).toMatch(/^file_outside_feature_root:/);
    expect(text).toContain("src/shared/deck.ts");
    expect(text).toContain("src/features/deck/");
  });

  it("allows files under tests/<slug>/", () => {
    expect(message(() => validateFeaturePlan(plan(task({ files: [`${ROOT}/deck.ts`, "tests/deck/deck.spec.ts"] })), context()))).toBe("");
  });

  it("rejects an api check that calls an endpoint nobody owns or consumes", () => {
    const bad = task({ checks: [check("chk-deck", "GET /api/ghosts", "expect(res.status).toBe(200)")] });
    const text = message(() => validateFeaturePlan(plan({ ...bad, checks: [{ ...bad.checks[0]!, entryPoint: "GET /api/ghosts" }] }), context()));
    expect(text).toMatch(/^check_route_not_owned:/);
    expect(text).toContain("/api/ghosts");
    expect(text).toContain("/api/deck");
  });

  it("does not treat a path in response data as a called endpoint", () => {
    // Regression: expected `"url":"/stripe-checkout-session"` is a returned value, not a call.
    const withData = (input: string, expected: string, assertion: string): PlannedTask =>
      task({ checks: [{ ...check("chk-deck", input, assertion), example: { input, expected, assertion } }] });
    const data = withData(
      '{"return_to":"/cart"}',
      '{"status":200,"body":{"cards":[],"url":"/stripe-checkout-session"}}',
      'expect(res.status).toBe(200); expect(res.body.cards).toEqual([]); expect(res.body.nextCursor).toBe("/deck/next");',
    );
    expect(message(() => validateFeaturePlan(plan(data), context()))).toBe("");
    // A real call to an unowned endpoint in the request input is still rejected.
    const call = withData("POST /api/ghosts", '{"status":200}', "expect(res.status).toBe(200)");
    expect(message(() => validateFeaturePlan(plan(call), context()))).toMatch(/^check_route_not_owned:.*\/api\/ghosts/);
  });

  it("accepts a consumed endpoint and a parameterized owned route", () => {
    const ok = task({ checks: [{ ...check("chk-deck", "GET /api/session", "expect(res.status).toBe(200)"), entryPoint: "GET /api/session" }] });
    expect(message(() => validateFeaturePlan(plan(ok), context()))).toBe("");
    const withParam = context({ ownedEndpoints: [{ method: "GET", route: "/api/deck" }, { method: "GET", route: "/api/deck/:id" }] });
    const param = task({ checks: [{ ...check("chk-deck", "GET /api/deck/42", "expect(res.status).toBe(200)"), entryPoint: "GET /api/deck/42" }] });
    expect(message(() => validateFeaturePlan(plan(param), withParam))).toBe("");
  });

  it("rewrites an assertion that reads a field the response type does not have", () => {
    const badTask = task({ checks: [check("chk-deck", "GET /api/deck", "expect(res.status).toBe(200)\nexpect(res.body.items).toHaveLength(3)")] });
    const badPlan = plan(badTask);
    expect(message(() => validateFeaturePlan(badPlan, context()))).toBe("");
    expect(badPlan.tasks[0]?.checks[0]?.example.assertion).toBe("expect(res.status).toBe(200)");
    expect(badPlan.tasks[0]?.checks[0]?.example.assertion).not.toContain("items");
    const products = task({
      checks: [{
        ...check("api-list-products", "GET /api/admin/products", "expect(res.body.products).toEqual([])"),
        entryPoint: "GET /api/admin/products",
      }],
    });
    const catalog = plan(products);
    const catalogContext = context({
      ownedEndpoints: [
        { method: "GET", route: "/api/deck", responseType: "{ cards: Card[]; nextCursor?: string }" },
        { method: "GET", route: "/api/admin/products", responseType: "{ product: Product; id: string; title: string; price_cents: number; status: string }" },
      ],
    });
    expect(message(() => validateFeaturePlan(catalog, catalogContext))).toBe("");
    expect(catalog.tasks[0]?.checks[0]?.example.assertion).not.toContain("products");
    const good = task({ checks: [check("chk-deck", "GET /api/deck", "expect(res.body.cards).toHaveLength(3)")] });
    expect(message(() => validateFeaturePlan(plan(good), context()))).toBe("");
    const wrapped = task({ checks: [check("chk-deck", "GET /api/deck", "expect(res.body.data.cards).toHaveLength(3)")] });
    expect(message(() => validateFeaturePlan(plan(wrapped), context()))).toBe("");
  });

  it("rejects a depends_on that names an unknown task", () => {
    const text = message(() => validateFeaturePlan(plan(task({ dependsOn: ["ghost-task"] })), context()));
    expect(text).toMatch(/dangling_node: .*ghost-task/);
  });

  it("applies none of the architecture rules without an architecture context", () => {
    const without: PlanContext = { ...context(), architectureContext: undefined };
    expect(message(() => validateFeaturePlan(plan(task({ files: ["src/shared/deck.ts"] })), without))).toBe("");
  });

  it("helpers: route matching, route extraction and type fields", () => {
    expect(routeMatches("/api/orders/:id", "/api/orders/42")).toBe(true);
    expect(routeMatches("/api/orders/{id}", "/api/orders/:id")).toBe(true);
    expect(routeMatches("/api/orders", "/api/orders/42")).toBe(false);
    expect(routeMatches("/api/private/*", "/api/private/health")).toBe(true);
    expect(routeMatches("GET /api/private/*", "GET /api/private/a/b")).toBe(true);
    expect(routeMatches("/api/private/*", "/api/private")).toBe(false);
    expect(routeMatches("/api/private/*", "/api/public/health")).toBe(false);
    expect(routesInText("POST /api/orders then read src/features/deck/deck.ts")).toEqual(["/api/orders"]);
    expect(fieldsOfType("{ id: string; items?: Card[]; readonly total: number }")).toEqual(["id", "items", "total"]);
  });
});

describe("Q04 schema", () => {
  const base = (): Record<string, unknown> => {
    const raw = JSON.parse(JSON.stringify(deterministicFeaturePlan(buildPlannerModelInput(context(), [requirement])))) as Record<string, unknown>;
    return raw;
  };

  it("lets the model leave out write_scope, integration_slot and the integration depends_on", () => {
    const raw = base();
    const integration = raw.feature_integration as Record<string, unknown>;
    delete integration.write_scope;
    delete integration.integration_slot;
    delete integration.depends_on;
    for (const leaf of raw.tasks as Record<string, unknown>[]) {
      delete leaf.write_scope;
      delete leaf.integration_slot;
    }
    const parsed = FeaturePlannerV1Schema.parse(raw, "F-Deck");
    expect(parsed.integration.integrationSlot).toBe("096");
    expect(parsed.integration.dependsOn).toEqual(parsed.tasks.map((item) => item.id));
    expect(parsed.tasks[0]?.writeScope).toEqual(parsed.tasks[0]?.files);
  });

  it("accepts one to six behaviors and rejects zero or seven", () => {
    const raw = base();
    const leaf = (raw.tasks as Record<string, unknown>[])[0]!;
    leaf.behaviors = ["a", "b", "c"];
    expect(FeaturePlannerV1Schema.parse(raw, "F-Deck").tasks[0]?.behaviors).toHaveLength(3);
    leaf.behaviors = [];
    expect(() => FeaturePlannerV1Schema.parse(raw, "F-Deck")).toThrow(/behaviors/);
    leaf.behaviors = ["1", "2", "3", "4", "5", "6", "7"];
    expect(() => FeaturePlannerV1Schema.parse(raw, "F-Deck")).toThrow(/1 to 6/);
  });

  it("reads exports and consumes and defaults them for old payloads", () => {
    const raw = base();
    const leaf = (raw.tasks as Record<string, unknown>[])[0]!;
    expect(FeaturePlannerV1Schema.parse(raw, "F-Deck").tasks[0]?.exports).toEqual([]);
    leaf.exports = ["DeckService"];
    leaf.consumes = [{ feature: "F-Auth", export: "requireSession" }];
    const parsed = FeaturePlannerV1Schema.parse(raw, "F-Deck");
    expect(parsed.tasks[0]?.exports).toEqual(["DeckService"]);
    expect(parsed.tasks[0]?.consumes).toEqual([{ feature: "F-Auth", export: "requireSession" }]);
  });

  it("puts the architecture context and the behavior limit in the model input", () => {
    const input = buildPlannerModelInput(context(), [requirement]);
    expect(input.limits.maxBehaviors).toBe(6);
    expect(input.architectureContext.featureRoot).toBe(ROOT);
    expect(input.architectureContext.ownedEndpoints[0]?.route).toBe("/api/deck");
    expect(input.architectureContext.contracts[0]?.responseType).toContain("cards");
  });

  it("makes the deterministic planner stay under the feature root", () => {
    const outside: RequirementInput = { ...requirement, files: ["src/shared/other.ts"] };
    const raw = deterministicFeaturePlan(buildPlannerModelInput(context(), [outside])) as { tasks: { files: string[] }[]; feature_integration: { files: string[] } };
    for (const file of [...raw.tasks.flatMap((item) => item.files), ...raw.feature_integration.files]) {
      expect(file.startsWith(`${ROOT}/`)).toBe(true);
    }
  });
});

describe("the database of an app that was built before", () => {
  const withColumn = (overrides: Partial<ArchitectureContext>) => () => validateFeaturePlan(plan(task({ files: [`${ROOT}/deck.ts`, "db/schema.sql"] })), context(overrides));

  it("belongs to Phase 0 in a new app, and to the feature that needs a new column afterwards", () => {
    expect(withColumn({})).toThrow("only Phase 0 writes db/");
    expect(withColumn({ databaseExists: true })).not.toThrow();
  });

  it("is told to the planner only then", () => {
    expect(buildPlannerModelInput(context(), []).architectureContext).not.toHaveProperty("databaseExists");
    expect(buildPlannerModelInput(context({ databaseExists: true }), []).architectureContext.databaseExists).toBe(true);
  });
});

describe("the pages and tables a feature owns", () => {
  const screens = [{ route: "/deck", purpose: "Shopper swipes cards", calls: ["contract:deck"] }];
  const entity = { id: "entity:Card", title: "cards", touches: [] };
  const withData = (): PlanContext => ({ ...context({ screens }), entities: [entity] });
  const page = task({ files: [`${ROOT}/deck.ts`, `${ROOT}/deck-page.tsx`], entityIds: ["entity:Card"], wiringNeeds: [{ kind: "route", path: "/deck", symbol: "DeckPage" }] });
  const journey = [{ do: "goto" as const, path: "/deck" }, { do: "expectText" as const, text: "Ace" }];

  it("are refused when no task builds, opens or saves them, all in one message", () => {
    const codes = (() => {
      try {
        validateFeaturePlan(plan(task()), withData());
        return [];
      } catch (error) {
        expect(String(error)).toContain("/deck (Shopper swipes cards)");
        return (error as FeaturePlanError).details.codes;
      }
    })();
    expect(codes).toEqual(["screen_missing", "screen_not_tried", "entity_not_stored"]);
  });

  it("are accepted once a page file is wired, the journey opens it and a task names the table", () => {
    expect(() => validateFeaturePlan({ ...plan(page), journey }, withData())).not.toThrow();
  });

  it("are told to the planner", () => {
    expect(buildPlannerModelInput(withData(), []).architectureContext.screens).toEqual(screens);
    expect(buildPlannerModelInput(context(), []).architectureContext).not.toHaveProperty("screens");
  });
});
