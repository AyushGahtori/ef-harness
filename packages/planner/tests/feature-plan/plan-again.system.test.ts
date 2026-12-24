// covers: AREA-PLAN — a feature planned again leaves no task, check or link of the earlier plan behind
import { describe, expect, it } from "vitest";

import { FeaturePlanningSession } from "../../src/feature-plan/index.js";
import { cutoffRequirement, FEATURE_ID, noteRequirement, openSession, sessionInput } from "./fixture.js";

type Db = ReturnType<typeof openSession>["db"];
const active = (db: Db, kind: string): string[] => db.listNodes().filter((node) => node.kind === kind && node.status === "active" && node.featureId === FEATURE_ID).map((node) => node.id);

async function planAgain(db: Db, requirements = [noteRequirement()]) {
  const session = new FeaturePlanningSession(db);
  await session.planAndSeal(sessionInput({ requirements }));
  return session;
}

describe("a feature that is planned again before anything of it was built", () => {
  it("keeps only the new plan's tasks, checks and links, and a returning task is active again", async () => {
    const { db, session, input } = openSession(sessionInput({ requirements: [cutoffRequirement(), noteRequirement()] }));
    await session.planAndSeal(input);
    const first = active(db, "task");
    const old = session.currentPlan().tasks.find((task) => task.requirementIds.includes("REQ-cutoff"))!;
    expect(session.store.listForRequirements(["REQ-cutoff"]).length).toBeGreaterThan(0);

    const second = await planAgain(db);
    const plan = second.currentPlan();
    expect(active(db, "task").sort()).toEqual([...plan.tasks, plan.integration].map((task) => task.id).sort());
    expect(second.store.listForRequirements(["REQ-cutoff"])).toEqual([]);
    expect(active(db, "check").filter((id) => old.checks.some((check) => check.id === id))).toEqual([]);
    expect(db.listEdges().filter((edge) => edge.src === old.id || edge.dst === old.id)).toEqual([]);

    await planAgain(db, [cutoffRequirement(), noteRequirement()]);
    expect(active(db, "task").sort()).toEqual(first.sort());
  });

  it("touches nothing once a task of the feature was started", async () => {
    const { db, session, input } = openSession(sessionInput({ requirements: [cutoffRequirement(), noteRequirement()] }));
    await session.planAndSeal(input);
    const old = session.currentPlan().tasks.find((task) => task.requirementIds.includes("REQ-cutoff"))!;
    db.state.writer.run("UPDATE task_runtime SET state = 'CODING' WHERE task = ?", [old.id]);
    await planAgain(db);
    expect(active(db, "task")).toContain(old.id);
  });
});
