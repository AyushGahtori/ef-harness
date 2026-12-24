// covers: AREA-PLAN — each task says what it delivers, code checks that nothing asked for is left without a task
import { describe, expect, it } from "vitest";
import { acceptanceProof, FeaturePlanError, FeaturePlannerV1Schema, validateFeaturePlan } from "../../src/feature-plan/index.js";
import type { PlanContext } from "../../src/feature-plan/ports.js";
import { focusRequirements } from "../../src/feature-plan/requirement-groups.js";

const ROOT = "src/features/app";

/** The two shapes: what one feature's group holds in a to-do app and in a bakery. */
const SHAPES = [
  { name: "to-do", items: [["CAP-add-task", "Add a task", true], ["RULE-no-empty", "A task needs a title", true], ["QUAL-errors", "Errors", false]] },
  { name: "bakery", items: [["CAP-browse-products", "See breads and cakes", true], ["CAP-manage-products", "Keep the product list up to date", true], ["RULE-euros", "Prices are in euros", true], ["ACTOR-owner", "What the owner may do", false]] },
] as const;

type Shape = (typeof SHAPES)[number];

const itemsOf = (shape: Shape) => shape.items.map(([id, title, required]) => ({ id, title, required }));

function context(shape: Shape): PlanContext {
  return {
    featureId: "F-App",
    featureTitle: "App",
    architecture: { schema: "feature-architect@1", featureId: "F-App", passed: true, failures: [] },
    requirements: [],
    contracts: [],
    entities: [],
    architectureContext: { featureRoot: ROOT, product: { owner_brief: "", capabilities: [], permissions: [], items: itemsOf(shape) } },
  };
}

const check = (id: string) => ({ id, kind: "api", requirement_ids: [], visibility: "visible", entry_point: "GET /api/app", example: { input: "GET /api/app", expected: "200", assertion: "expect(res.status).toBe(200)" } });

const task = (id: string, delivers: readonly string[] | undefined, more: Record<string, unknown> = {}) => ({
  id,
  goal: `Build ${id}`,
  files: [`${ROOT}/${id}.ts`],
  touches: ["route"],
  requirements: [],
  depends_on: [],
  level: "Mid",
  behaviors: ["does its work"],
  task_type: "leaf",
  checks: [],
  contract_ids: [],
  entity_ids: [],
  ...(delivers ? { delivers } : {}),
  ...more,
});

function plan(tasks: ReturnType<typeof task>[], proves?: readonly string[]) {
  const journey = check("journey-app");
  return FeaturePlannerV1Schema.parse(
    {
      schema: "feature-planner@1",
      tasks,
      wiring_tasks: [],
      journey_check: journey,
      feature_integration: task("app-integration", undefined, { task_type: "feature_integration", integration_slot: "096", checks: [journey], depends_on: tasks.map((one) => one.id) }),
      ...(proves ? { proves } : {}),
    },
    "F-App",
  );
}

function faults(shape: Shape, document: ReturnType<typeof plan>): string {
  try {
    validateFeaturePlan(document, context(shape), { checkDelivers: true });
    return "";
  } catch (error) {
    if (!(error instanceof FeaturePlanError)) throw error;
    return `${error.message} ${JSON.stringify(error.details ?? {})}`;
  }
}

describe.each(SHAPES)("what each task delivers: $name", (shape) => {
  const required = shape.items.filter((item) => item[2]).map((item) => item[0]);

  it("passes when every capability and rule has a task", () => {
    expect(faults(shape, plan([task("one", required)]))).toBe("");
    expect(plan([task("one", required)]).tasks[0]!.delivers).toEqual(required);
  });

  it("names every capability and rule that no task delivers, and no quality or actor item", () => {
    const said = faults(shape, plan([task("one", undefined)]));
    for (const id of required) expect(said).toContain(id);
    expect(said).not.toMatch(/QUAL-|ACTOR-/);
    expect(said).toContain("delivers");
  });

  it("reports an unknown id with the allowed ones, together with what is left out", () => {
    const said = faults(shape, plan([task("one", ["CAP-made-up"])]));
    expect(said).toContain("CAP-made-up");
    for (const item of shape.items) expect(said).toContain(item[0]);
    expect(said).toContain("Nothing delivers");
  });

  it("asks nothing of a plan when the check is not wanted, so an older plan still loads", () => {
    expect(() => validateFeaturePlan(plan([task("one", undefined)]), context(shape))).not.toThrow();
  });
});

describe("what a task is told", () => {
  const catalog = new Map(
    [["CAP-browse", "See: customers see breads."], ["CAP-manage", "Manage: the owner changes breads."], ["RULE-euros", "Prices are in euros."]].map(([id, text]) => [id!, { id: id!, text: text! }]),
  );
  const groups = new Map([["LEAFGROUP-002", [...catalog.keys()]]]);
  const facts = { requirementIds: ["LEAFGROUP-002"], entityIds: [], touches: [], exports: [], goal: "list", files: [] };

  it("is the text of what it delivers, not the whole group", () => {
    const focused = focusRequirements({ ...facts, delivers: ["CAP-manage"] }, groups, catalog);
    expect(focused.must).toEqual([{ id: "CAP-manage", text: "Manage: the owner changes breads." }]);
    expect(focused.other).toBeNull();
  });

  it("is the whole group for a task from before this change", () => {
    expect(focusRequirements(facts, groups, catalog).must).toHaveLength(3);
  });
});

describe("what the journey proves", () => {
  const capabilities = [
    { id: "CAP-add", title: "Add a task", story: "A person can add a task.", acceptance: [{ given: "", when: "a title is typed", then: "the task is listed" }, { given: "", when: "the title is empty", then: "nothing is added" }] },
  ];
  const steps = [{ do: "fill", target: "label=Title", value: "Milk" }, { do: "click", target: "role=button[name=Add]" }, { do: "expectText", text: "Milk" }, { do: "reload" }, { do: "expectText", text: "Milk" }] as const;

  it("counts the cases the journey names, when its steps show the behaviour", () => {
    expect(acceptanceProof(capabilities, ["CAP-add#1"], steps)).toEqual({ proven: ["CAP-add#1"], open: ["CAP-add#2"] });
  });

  it("counts nothing for a claim the steps do not bear out", () => {
    expect(acceptanceProof(capabilities, ["CAP-add#1"], [{ do: "goto", path: "/" }])).toEqual({ proven: [], open: ["CAP-add#1", "CAP-add#2"] });
  });
});
