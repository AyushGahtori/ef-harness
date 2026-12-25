import type { ActivityItem } from "@ef-harness/shared-contracts";
import { describe, expect, it } from "vitest";
import { errorInfo } from "../../src/dashboard/errors.js";
import { feedRows, shortName, withTaskNames } from "../../src/dashboard/feed.js";
import { headline, nowModel, quietNotice, stageBar, timeLeft } from "../../src/dashboard/now.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";
import type { DaemonSnapshot } from "../../src/shell/types.js";

const projectInfo = (phase: string) => ({
  projectId: "p1",
  workItemId: "w1",
  workspaceDir: "C:/work/todo",
  title: "todo",
  phase,
  stateDbPath: "C:/profile/p1.db",
  turnCount: 1,
  hasActiveCard: false,
});

function view(overrides: Partial<DaemonSnapshot>) {
  return new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot(overrides) }).view();
}

const item = (id: number, fields: Partial<ActivityItem>): ActivityItem => ({
  id,
  at: id * 1_000,
  stage: "architecture",
  kind: "step",
  status: "info",
  text: `line ${String(id)}`,
  ...fields,
});

describe("Now page", () => {
  it("says what is running in the backend's own sentence, with no guessed stages", () => {
    const running = view({
      projectInfo: projectInfo("architecture"),
      work: { planning: true, building: false, lastBuild: null },
      currentStep: { text: "Checking the design for missing parts", stage: "architecture", step: { index: 4, total: 7 } },
    });
    const model = nowModel(running, 0);
    expect(model.headline).toBe("Checking the design for missing parts");
    expect(model.step).toBe("step 4 of 7");
    expect(model.model).toBeNull();
    expect(stageBar(running).map((stage) => stage.state)).toEqual(["done", "done", "done", "current", "waiting", "waiting", "waiting", "waiting"]);
  });

  it("gives the next step when nothing runs, and never claims a stage it has not heard of", () => {
    const idle = view({});
    expect(headline(idle)).toBe("No project is open yet.");
    expect(stageBar(idle).every((stage) => stage.state === "waiting")).toBe(true);
  });

  it("says why a build paused at the spending limit, and keeps the finished stages done", () => {
    const paused = view({
      projectInfo: projectInfo("paused"),
      work: { planning: false, building: false, lastBuild: "paused" },
      budget: { projectId: "p1", spentMicroUsd: 0, capMicroUsd: 10_000_000, dailySpentMicroUsd: 3_000_000, dailyCapMicroUsd: 2_000_000 },
    });
    expect(headline(paused)).toBe("Today's spending limit is reached. Raise it under System, Models & Budget, or resume tomorrow.");
    expect(stageBar(paused).map((stage) => stage.state)).toEqual(["done", "done", "done", "done", "done", "current", "waiting", "waiting"]);
  });

  it("says there is no AI connection before it suggests building", () => {
    const models = { configured: false } as NonNullable<DaemonSnapshot["models"]>;
    expect(headline(view({ projectInfo: projectInfo("discovering"), models, work: { planning: false, building: false, lastBuild: null } }))).toBe(
      "No AI connection yet. Add one under System, Connections first.",
    );
  });

  it("says when the chat is waiting for an answer", () => {
    const card = { batchId: "b1", cursor: 0, status: "open", questions: [{ options: [] }] };
    const asking = { ...view({ projectInfo: projectInfo("discovering") }), discovery: { currentCard: card } as unknown as NonNullable<DaemonSnapshot["discovery"]> };
    expect(headline(asking)).toBe("EF has a question for you in the chat.");
  });

  it("asks for permission first", () => {
    const waiting = view({
      projectInfo: projectInfo("building"),
      work: { planning: false, building: true, lastBuild: null },
      needs: { questions: [], permissions: [{ attemptId: "a1", taskId: "t1", requestId: "r1", tool: "bash", detail: "npm install", requestedAt: 1 }] },
    });
    expect(headline(waiting)).toBe("The build is waiting for your permission.");
  });

  it("says work is still going after 30 quiet seconds and offers details after two minutes", () => {
    expect(quietNotice(true, 0, 29_000)).toBeNull();
    expect(quietNotice(true, 0, 30_000)).toEqual({ text: "Still working. No update for 30s.", offerStop: false });
    expect(quietNotice(true, 0, 125_000)?.offerStop).toBe(true);
    expect(quietNotice(false, 0, 125_000)).toBeNull();
    // A build that has just started is not quiet because the last event before it was long ago.
    expect(quietNotice(true, 0, 125_000, 120_000)).toBeNull();
    expect(quietNotice(true, 0, 155_000, 120_000)?.text).toBe("Still working. No update for 35s.");
  });

  it("estimates time left only after three tasks have finished", () => {
    const cards = ["a", "b", "c", "d"].map((id) => ({ id, lane: id === "d" ? "Working" : "Done" })) as never;
    const task = (id: number, taskId: string, status: ActivityItem["status"]) => item(id, { kind: "task", status, taskId });
    const two = [task(1, "a", "started"), task(2, "a", "done"), task(3, "b", "done")];
    expect(timeLeft(two, cards, 61_000)).toBeNull();
    expect(timeLeft([...two, task(4, "c", "done")], cards, 61_000)).toBe("About 20s left (estimate)");
  });

  it("groups repeated model calls and keeps problems findable", () => {
    const items = [
      item(1, { kind: "model", status: "started", text: "Asking the model: Architecture" }),
      item(2, { kind: "model", status: "done", text: "The model replied in 18s (Architecture)." }),
      item(3, { kind: "check", status: "rejected", text: "The answer was rejected: 20 problems (Architecture). Asking again." }),
      item(4, { kind: "model", status: "done", text: "The model replied in 9s (Architecture · fix 20 problems)." }),
      item(5, { kind: "check", status: "done", text: "The answer was accepted (Architecture)." }),
      item(6, { kind: "step", text: "Saved the architecture" }),
    ];
    const rows = feedRows(items, "All");
    expect(rows.map((row) => row.text)).toEqual(["Saved the architecture", "Architecture · 2 calls · 1 rejected"]);
    expect(rows[1]!.members).toHaveLength(5);
    expect(feedRows(items, "Problems").map((row) => row.item.id)).toEqual([3]);
    expect(feedRows([item(1, { hidden: true })], "All")).toEqual([]);
  });

  it("explains failures in plain words", () => {
    expect(errorInfo("skeleton.ok is not allowed").plain).toBe("The model's answer did not match the required format.");
    expect(errorInfo("No enabled provider key").fixes[0]!.label).toBe("Open Connections");
    expect(errorInfo("quota_exhausted").fixes[0]!.label).toBe("Switch connection");
    expect(errorInfo("project budget cap reached").fixes[0]!.label).toBe("Raise the limit");
    expect(errorInfo("request timed out").plain).toBe("The model did not answer in time.");
    expect(errorInfo("2 tests failed").kind).toBe("tests");
    expect(errorInfo("merge conflict in src/a.ts").kind).toBe("merge");
    expect(errorInfo("zzz").fixes[0]!.label).toBe("Copy details");
  });
});

describe("stages after a restart", () => {
  const ready = { status: "ready", stage: "plan_preview", tasks: [{ taskId: "t1" }], features: [] };
  const view = (lastBuild: string | null, plan: unknown = ready) =>
    ({ projectInfo: { phase: "paused" }, work: { planning: false, building: false, lastBuild }, plan, liveActivity: null }) as never;
  const states = (input: never) => stageBar(input).map((step) => step.state);

  it("keeps planning done and shows where the build stands", () => {
    expect(states(view("paused"))).toEqual(["done", "done", "done", "done", "done", "current", "waiting", "waiting"]);
    expect(states(view("failed"))[5]).toBe("failed");
  });

  it("claims nothing without a ready plan", () => {
    expect(states(view(null, null)).every((state) => state === "waiting")).toBe(true);
  });
});

describe("before the backend ever answered", () => {
  it("says it knows nothing instead of saying there is no project", () => {
    const view = { link: { offline: true, lastUpdateAtMs: null } } as never;
    expect(headline(view, { key: "offline" } as never)).toBe("Not connected to the EF backend yet. Nothing is known about your project.");
  });
});

describe("task names in the activity list", () => {
  it("shows a task's title where the history only has its id, and leaves other ids alone", () => {
    const names = new Map([["task-cart", "Export cart"], ["task-cart-total", "Export total"]]);
    expect(withTaskNames("Task task-cart is done.", names)).toBe("Export cart is done.");
    expect(withTaskNames("Task task-cart-total is waiting for task-cart.", names)).toBe("Export total is waiting for Export cart.");
    expect(withTaskNames("Task task-cart: check check-task-cart passed.", names)).toBe("Export cart: check check-task-cart passed.");
    expect(withTaskNames("Task task-other started.", names)).toBe("Task task-other started.");
  });

  it("shortens a task title that runs on, at a word", () => {
    expect(shortName("Export cart")).toBe("Export cart");
    expect(shortName("Core slice 1/5: 27 requirements. Verify the 27 grouped behaviors: all of them.")).toBe("Core slice 1/5: 27 requirements");
    const long = shortName("word ".repeat(40));
    expect(long.length).toBeLessThanOrEqual(71);
    expect(long.endsWith("word…")).toBe(true);
  });
});
