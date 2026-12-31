// covers: AREA-PLAN — a repair of the task walk is on disk at once, and a refused one is taken off again
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { bakeryPlan, BAKERY_WORDS } from "../../../../packages/planner/tests/product-plan/bakery.js";
import { answerQuestions, planEnd, planNow, projectDir, sendIdea } from "../bug-gate/gate-steps.js";
import { bootRun, type ModelRequest } from "../bug-gate/scripted-host.js";

vi.setConfig({ testTimeout: 400_000, hookTimeout: 120_000 });

const REPAIRED = "REPAIRED-BY-WALK goal";
const data = (text: string, source: string) =>
  JSON.parse(new RegExp(`<data source="${source}">\\n([\\s\\S]*?)\\n</data>`).exec(text)![1]!.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));

/** A host whose task walk blocks one task of one feature, and whose repair sends `change` for it. */
function host(change: (taskId: string) => Record<string, unknown>) {
  const seen = { featureId: "", taskId: "", goal: "", repairs: 0 };
  const answer = (request: ModelRequest) => {
    const t = request.text;
    if (t.includes("You are task-walk@1") && seen.featureId === "") {
      const input = data(t, "walk") as { feature: string; tasks: { id: string; goal: string }[]; cases: { case: string }[] };
      Object.assign(seen, { featureId: input.feature, taskId: input.tasks[0]!.id, goal: input.tasks[0]!.goal });
      return { text: JSON.stringify({ findings: [{ case: input.cases[0]!.case, step: "s", section: seen.taskId, problem: "broken", change: "fix", severity: "blocks" }] }) };
    }
    if (t.includes("You are repairing a finished feature plan")) {
      seen.repairs += 1;
      return { text: JSON.stringify({ addTasks: [], changeTasks: [{ id: seen.taskId, ...change(seen.taskId) }], removeTaskIds: [], reasons: ["x"] }) };
    }
    if (!t.includes("You are product-plan@1")) return undefined;
    const input = data(t, "product") as { decisions: { id: string; basis: string }[] };
    const explicit = input.decisions.filter((item) => item.basis === "explicit").map((item) => item.id);
    return { text: JSON.stringify(bakeryPlan(explicit.length > 0 ? explicit : ["proposed"])) };
  };
  return { seen, answer };
}

/**
 * The repaired task's goal as the checkpoint and the plan file have it on disk: each time planning starts, and at the
 * end. The reading at a start is what a stop at that moment would leave behind. A run that only checks a patch writes
 * no plan, so it is counted apart from a real one.
 */
async function onDisk(change: (taskId: string) => Record<string, unknown>) {
  const { seen, answer } = host(change);
  const run = { ...(await bootRun({ answer })), idea: BAKERY_WORDS };
  const goalIn = (plan: { tasks: { id: string; goal: string }[]; integration: { id: string; goal: string } }) =>
    [...plan.tasks, plan.integration].find((task) => task.id === seen.taskId)?.goal;
  const read = (): { checkpoint: string | undefined; file: string | undefined } => {
    const profile = path.join(path.dirname(run.workspaceDir), "profile");
    const saved = fs
      .readdirSync(profile, { recursive: true, encoding: "utf8" })
      .filter((name) => name.includes("dev-checkpoints") && name.endsWith(path.join("planning", `${seen.featureId}.json`)));
    expect(saved).toHaveLength(1);
    const checkpoint = JSON.parse(fs.readFileSync(path.join(profile, saved[0]!), "utf8"));
    const file = JSON.parse(fs.readFileSync(path.join(projectDir(run), ".ef-harness", "plans", "features", `${seen.featureId}.json`), "utf8"));
    return { checkpoint: goalIn(checkpoint.feature.featurePlan), file: goalIn(file) };
  };
  const starts: ReturnType<typeof read>[] = [];
  const checks: ReturnType<typeof read>[] = [];
  const plan = PlanningStage.prototype.run;
  const spy = vi.spyOn(PlanningStage.prototype, "run").mockImplementation(function (this: PlanningStage, ...args) {
    if (seen.repairs > 0) (args[0].checkOnly ? checks : starts).push(read());
    return plan.apply(this, args);
  });
  try {
    await sendIdea(run);
    await answerQuestions(run);
    const planned = await planEnd(run, 240_000);
    expect(planned, planned.error ?? "").toMatchObject({ available: true });
    return { seen, starts, checks, end: read(), tasks: (await planNow(run)).plan.tasks.length };
  } finally {
    spy.mockRestore();
    await run.close();
  }
}

describe("a task-walk repair on disk", () => {
  it("is in the checkpoint and the plan file before planning runs again, and stays", async () => {
    const got = await onDisk(() => ({ goal: REPAIRED }));
    const repaired = { checkpoint: REPAIRED, file: REPAIRED };
    expect(got.starts).toEqual([repaired]);
    expect(got.end).toEqual(repaired);
  });

  it("is taken off both again when the repaired plan fails a check", async () => {
    // Well formed, so it is applied; the task then does nothing its requirements ask for.
    const got = await onDisk(() => ({ goal: REPAIRED, requirementIds: [], checks: [] }));
    const original = { checkpoint: got.seen.goal, file: got.seen.goal };
    // The repaired plan is checked and refused; the original is back on disk, and the one run that writes the task texts
    // after the walk starts from it.
    expect(got.starts).toEqual([original]);
    expect(original.checkpoint).not.toBe(REPAIRED);
    expect(got.checks.at(-1)).toEqual(original);
    expect(got.end).toEqual(original);
    expect(got.tasks).toBeGreaterThan(0);
  });
});
