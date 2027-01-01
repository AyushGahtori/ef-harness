// covers: AREA-PLAN — a plan with examples nothing can run is asked for again, once, and never lost over it
import { describe, expect, it } from "vitest";
import { deterministicFeaturePlan, type PlannerOracleModel } from "@ef-harness/planner";
import { guardFeatureModel } from "../../src/pipeline/planning-feature-model.js";
import type { PlanningStage } from "../../src/pipeline/planning-stage.js";

/** The feature plan fields the re-ask test edits: its tasks, and the checks on each task. */
interface FeaturePlanShape {
  tasks: { checks: Record<string, unknown>[] }[];
  [field: string]: unknown;
}

const input = {
  featureId: "F-Deck",
  requirements: [{ id: "REQ-1", title: "Add a card", ears: "When a card is added, the store shall keep it.", touches: ["data_store"], kind: "ui", entryPoint: "role=main[name=Deck]", files: ["src/deck/deck.ts"] }],
};
const request = { role: "feature-planner@1", input, repair: null } as never;
const PROSE = { input: 'add("x") then remove(1)', expected: "throws INVALID_INPUT", assertion: "expect(1)" };

/** A plan that passes; with `prose` its first leaf check cannot be run. */
function plan(prose: boolean): FeaturePlanShape {
  const made = JSON.parse(JSON.stringify(deterministicFeaturePlan(input as never)).replaceAll("LEAFGROUP-", "leaf-")) as FeaturePlanShape;
  const example = prose ? PROSE : { input: '["x"]', expected: "1", assertion: "expect(add('x')).toBe(1)" };
  made.tasks[0]!.checks.push({ id: "unit-add", kind: "unit", requirement_ids: ["REQ-1"], visibility: "visible", entry_point: "src/deck/deck.ts", export_name: "add", example });
  return made;
}

async function planned(answers: readonly unknown[]) {
  const asked: unknown[] = [];
  const inner = {
    complete: async (call: { repair: unknown }) => {
      asked.push(call.repair);
      return answers[asked.length - 1];
    },
  } as unknown as PlannerOracleModel;
  const self = { gateRepairNotes: {}, featureSessionFactory: () => undefined, stateDb: { projectId: "p" }, requireLeafRequirements: false, allowDeterministicFallback: false, networkRetryDelaysMs: [0] };
  const result = (await guardFeatureModel(self as unknown as PlanningStage, inner).complete(request)) as { tasks: { checks: { example: unknown }[] }[] };
  return { asked, example: result.tasks[0]!.checks.at(-1)!.example as { input: string } };
}

describe("examples the planner wrote as prose", () => {
  it("asks for them again and keeps the answer that can be run", async () => {
    const run = await planned([plan(true), plan(false)]);
    expect(run.asked).toHaveLength(2);
    expect(JSON.stringify(run.asked[1])).toContain("cannot be run");
    expect(run.example.input).toBe('["x"]');
  });

  it("asks only once, and keeps the first plan when the second is no better or unusable", async () => {
    for (const second of [plan(true), {}]) {
      const run = await planned([plan(true), second, plan(false)]);
      expect(run.asked).toHaveLength(2);
      expect(run.example.input).toBe(PROSE.input);
    }
  });

  it("asks nothing more for a plan that can be run", async () => {
    expect((await planned([plan(false)])).asked).toHaveLength(1);
  });
});

describe("a journey step that can never pass", () => {
  const journey = (id: string) => [
    { do: "request", method: "POST", path: "/api/loans", body: `{"toolId":"${id}"}` },
    { do: "expectStatus", status: 201 },
  ];

  it("is named in the same second ask", async () => {
    const run = await planned([{ ...plan(false), journey: journey("t-1") }, { ...plan(false), journey: journey("x") }]);
    expect(run.asked).toHaveLength(2);
    expect(JSON.stringify(run.asked[1])).toContain("nothing in this journey created");
  });
});
