// covers: what is built stays built — a finished app, one change to its plan, a second build: only what the change names
// runs again, and a task whose code already does the new work is done without a change
import { describe, expect, it, vi } from "vitest";
import { answerQuestions, approveAndStart, buildEnd, git, planEnd, planNow, projectDir, sendIdea, settled, waitFor } from "./gate-steps.js";
import { replanModel } from "./replan-model.js";
import { bootRun, type GateRun } from "./scripted-host.js";

vi.setConfig({ testTimeout: 1_200_000, hookTimeout: 120_000 });

const workerCalls = (run: GateRun): number => run.requests.filter((request) => request.role === "worker").length;
const startedSince = (run: GateRun, from: number): string[] => [...new Set(run.events.slice(from).filter((event) => event.type === "build.task_started").map((event) => String(event.payload.taskId)))].sort();

async function build(run: GateRun): Promise<number> {
  const from = run.events.length;
  await approveAndStart(run);
  const end = await buildEnd(run, from, 800_000);
  expect(end.status, end.detail + run.events.slice(from).filter((event) => /failed|refused|rejected/.test(event.type)).map((event) => `\n${event.type} ${JSON.stringify(event.payload).slice(0, 500)}`).join("")).toBe("completed");
  await settled(run);
  return from;
}

/** Plans, builds, changes one thing and plans again. */
async function planAgain(run: GateRun): Promise<void> {
  const briefs = JSON.stringify((await planNow(run)).plan.tasks);
  await run.call("discovery.answer", { questionId: "audit.history", freeText: "Keep a history of every change." }, "change-1");
  await run.call("plan.retry", { wait: false }, "replan-1");
  await waitFor("the new plan", 120_000, async () => (JSON.stringify((await planNow(run)).plan.tasks) === briefs || !(await planEnd(run)).available ? undefined : true));
  await settled(run);
}

describe("a second build after one change", () => {
  it("runs only the tasks the change names again", async () => {
    const model = replanModel();
    const run = await bootRun({ answer: model.answer });
    try {
      await sendIdea(run);
      await answerQuestions(run);
      expect((await planEnd(run)).available).toBe(true);
      await settled(run);
      const first = await build(run);
      const all = startedSince(run, first);
      const firstCalls = workerCalls(run);
      const code = git(projectDir(run), "show", "harness/integration:src/beta/standup2.ts");

      // The change names two tasks: beta's table gets a column and its step is asked for a little more, and the new
      // answer about history is part of the requirement gamma's step implements. Alpha is named by nothing.
      model.state.extraField = "beta";
      await planAgain(run);
      const before = workerCalls(run);
      const second = await build(run);

      expect(all.length).toBeGreaterThan(3);
      expect(startedSince(run, second)).toEqual(["task-beta-standup2", "task-gamma-standup3"]);
      // Counted: the first build asks the worker 16 times, the second four times, two for each of
      // the two tasks. It changes nothing, because the code already
      // does the work, and each task's own check says so.
      expect([firstCalls, workerCalls(run) - before]).toEqual([16, 4]);
      expect(run.events.slice(second).filter((event) => event.type === "build.task_accepted").map((event) => event.payload.alreadyBuilt)).toEqual([true, true]);
      expect(git(projectDir(run), "show", "harness/integration:src/beta/standup2.ts")).toBe(code);
    } finally {
      await run.close();
    }
  });

  it("fails a task that changes nothing while its check does not pass, and says why", async () => {
    const model = replanModel();
    const run = await bootRun({ answer: model.answer });
    try {
      await sendIdea(run);
      await answerQuestions(run);
      expect((await planEnd(run)).available).toBe(true);
      await settled(run);
      await build(run);
      model.state.unmet = "beta";
      model.state.extraField = "beta";
      await planAgain(run);
      const from = run.events.length;
      await approveAndStart(run);
      expect((await buildEnd(run, from, 800_000)).status).toBe("failed");
      const failed = run.events.slice(from).filter((event) => event.type === "build.task_failed" && event.payload.taskId === "task-beta-standup2");
      expect(failed.at(-1)?.payload).toMatchObject({ reason: "empty_candidate_diff", detail: expect.stringContaining("does not pass the check") });
    } finally {
      await run.close();
    }
  });
});
