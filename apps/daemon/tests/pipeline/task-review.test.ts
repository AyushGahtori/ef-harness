// covers: AREA-PLAN — each feature's tasks are walked, what blocks a case is patched once, and a bad patch is thrown away
import { describe, expect, it } from "vitest";
import type { ModelGateway } from "../../src/models/model-gateway.js";
import { readPlanReview } from "../../src/pipeline/plan-walk.js";
import { reviewTasks } from "../../src/pipeline/task-review.js";

const task = (id: string, goal: string, extra: object = {}) => ({
  id, goal, writeScope: [`src/loans/${id}.ts`], files: [`src/loans/${id}.ts`], touches: ["route"], requirementIds: [], dependsOn: [], level: "Junior",
  behaviors: [goal], taskType: "leaf", integrationSlot: null, contractIds: [], entityIds: [], exports: [], consumes: [], checks: [], ...extra,
});
const form = task("loan-form", "Send the tool to POST /api/loans.", { wiringNeeds: [{ kind: "route", path: "/loans", symbol: "Loans" }] });
const plan = {
  schema: "feature-planner@1", featureId: "F-Loans", tasks: [form],
  integration: task("loans-done", "Join the parts.", { taskType: "integration", dependsOn: ["loan-form"] }),
  journeyCheck: {}, journey: [],
};
const FINDING = { case: "REQ-lend", step: "send the loan", section: "loan-form", problem: "The form and the server call the tool by different names.", change: "Send toolId.", severity: "blocks" };
const PATCH = { addTasks: [], changeTasks: [{ id: "loan-form", goal: "Send toolId to POST /api/loans." }], removeTaskIds: [], reasons: ["name"] };

async function reviewed(walks: unknown[], options: { patch?: unknown; rerunFails?: boolean; configured?: boolean } = {}) {
  const meta = new Map<string, string>();
  const stateDb = { writer: { all: () => [] }, getMeta: (key: string) => meta.get(key) ?? null, setMeta: (key: string, value: string) => void meta.set(key, value) } as never;
  const asked: { label: string; text: string }[] = [];
  const gateway = {
    routingSummary: () => ({ configured: options.configured !== false }),
    adapterForRole: () => ({
      completeJson: async (call: { activityLabel: string; messages: { text: string }[] }) => {
        asked.push({ label: call.activityLabel, text: call.messages[0]!.text });
        return { parsed: call.activityLabel.endsWith("repair") ? (options.patch ?? PATCH) : walks.shift() };
      },
    }),
  } as unknown as ModelGateway;
  const completedFeatures = { "F-Loans": { completedAt: 1, featurePlan: plan, sealReceipt: {}, workerBriefs: [["loan-form", {}]] } } as never;
  const seen: string[] = [];
  const first = { ok: true, planId: "first" } as never;
  const kept: string[] = [];
  const result = await reviewTasks({
    gateway,
    stateDb,
    result: first,
    completedFeatures,
    requirements: [{ id: "REQ-lend", featureId: "F-Loans", title: "Lend", ears: "When a tool is lent, the app shall keep the loan.", oracleSketch: "" }],
    contracts: [],
    keep: (_featureId, feature) => void kept.push((feature.featurePlan.tasks[0] as { goal: string }).goal),
    rerun: async () => {
      const goal = (completedFeatures as any)["F-Loans"].featurePlan.tasks[0].goal as string;
      seen.push(goal);
      return (options.rerunFails === true && goal.includes("toolId") ? { ok: false } : { ok: true, planId: goal }) as never;
    },
  });
  return { asked, seen, kept, result: result as unknown as { planId: string }, record: readPlanReview(stateDb).tasks!, feature: (completedFeatures as any)["F-Loans"] };
}

describe("the walk through a feature's tasks", () => {
  it("patches what blocks a case, plans again, and walks only that case again", async () => {
    const run = await reviewed([{ findings: [FINDING] }, { findings: [] }]);
    expect(run.asked.map((call) => call.label)).toEqual(["F-Loans · walk-through", "F-Loans · walk repair", "F-Loans · walk-through again"]);
    expect(run.seen).toEqual(["Send toolId to POST /api/loans."]);
    expect(run.feature.featurePlan.tasks[0].wiringNeeds).toEqual(form.wiringNeeds);
    expect(run.feature.workerBriefs).toEqual([]);
    expect(run.kept).toEqual(["Send toolId to POST /api/loans."]);
    expect(run.result.planId).toContain("toolId");
    expect(run.record).toMatchObject({ ran: true, repaired: 1, open: [] });
  });

  it("changes nothing when the walk works", async () => {
    const run = await reviewed([{ findings: [] }]);
    expect(run.asked).toHaveLength(1);
    expect(run.seen).toEqual([]);
    expect(run.result.planId).toBe("first");
  });

  it("goes back when the repaired plan fails a check, and keeps the finding", async () => {
    const run = await reviewed([{ findings: [FINDING] }], { rerunFails: true });
    expect(run.seen).toEqual(["Send toolId to POST /api/loans.", form.goal]);
    expect(run.feature.featurePlan).toBe(plan);
    expect(run.kept).toEqual(["Send toolId to POST /api/loans.", form.goal]);
    expect(run.record).toMatchObject({ repaired: 0, open: [expect.objectContaining({ case: "REQ-lend" })] });
  });

  it("never repairs what needs a new feature, and says when it could not run", async () => {
    const extra = await reviewed([{ findings: [{ ...FINDING, needs_new_feature: true }] }]);
    expect(extra.asked).toHaveLength(1);
    expect(extra.record).toMatchObject({ open: [], later: [expect.objectContaining({ case: "REQ-lend" })] });

    const off = await reviewed([], { configured: false });
    expect(off.asked).toEqual([]);
    expect(off.record).toMatchObject({ ran: false, reason: "no model is set up (1 of 1 features)" });
  });
});
