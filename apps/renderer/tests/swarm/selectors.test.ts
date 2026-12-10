import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { reduce } from "../../src/swarm/store/reducer.js";
import { createSwarmModel, type SwarmModel } from "../../src/swarm/store/model.js";
import {
  ALL_BOARD_FILTER,
  bucketOf,
  budgetView,
  boardFeed,
  boardHandles,
  contextFill,
  coordinatorView,
  displayStatus,
  isResting,
  liveWorkers,
  memberBuckets,
  memberDetail,
  pipelineView,
  runningRows,
  taskTotals,
  threadRows,
  workerById,
  workerTaskTitle,
} from "../../src/swarm/store/selectors.js";
import { envelope, PROJECT, scriptedRun, T0 } from "./fixtures.js";

function build(events: SwarmEvent[]): SwarmModel {
  let model = createSwarmModel(PROJECT);
  events.forEach((event, index) => {
    model = reduce(model, envelope(index + 1, event));
  });
  return model;
}

function spawn(id: string, handle: string, hueSlot: number, threadId: string | null = null): SwarmEvent {
  return { t: "worker.spawned", at: T0, worker: { id, handle, hueSlot, role: "builder", model: "model-z", threadId } };
}

describe("selectors: running, totals, and threads", () => {
  it("lists working and arriving workers with their thread title and a Now line", () => {
    // w-spec is working and has acted; w-build was spawned (status "arriving") and has not acted yet.
    const model = build(scriptedRun().map((item) => item.event).slice(0, 7));
    const rows = runningRows(model);
    expect(rows.map((row) => row.worker.id)).toEqual(["w-spec", "w-build"]);
    expect(rows[0]?.title).toBe("Gateway spec");
    expect(rows[0]?.now).toBe("Read state.sql");
    expect(rows[1]?.now).toBeNull();
  });

  it("scopes running rows to one worker", () => {
    const model = build([
      spawn("a", "alpha", 0),
      spawn("b", "beta", 1),
      { t: "worker.status", at: T0, id: "a", status: "working" },
      { t: "worker.status", at: T0, id: "b", status: "working" },
    ]);
    expect(runningRows(model).map((row) => row.worker.id)).toEqual(["a", "b"]);
    expect(runningRows(model, "b").map((row) => row.worker.id)).toEqual(["b"]);
  });

  it("X of Y tasks done sums the thread counts and counts open threads", () => {
    const model = build(scriptedRun().map((item) => item.event));
    expect(taskTotals(model)).toEqual({ done: 3, total: 5, openThreads: 1 });
  });

  it("gives a thread its status word and a colour tone", () => {
    const model = build(scriptedRun().map((item) => item.event));
    const rows = threadRows(model);
    expect(rows.map((row) => [row.thread.id, row.statusWord, row.tone])).toEqual([
      ["th-discovery", "Done", "green"],
      ["th-spec", "Moving", "blue"],
    ]);
    expect(rows[1]?.members.map((worker) => worker.id)).toEqual(["w-spec"]);
  });

  it("reports a failed and a waiting thread with the right word", () => {
    const model = build([
      { t: "thread.upserted", at: T0, thread: { id: "t1", title: "One", phase: "spec", status: "failed", description: "", done: 0, total: 2 } },
      { t: "thread.upserted", at: T0, thread: { id: "t2", title: "Two", phase: "spec", status: "waiting", description: "", done: 1, total: 2 } },
    ]);
    expect(threadRows(model).map((row) => row.statusWord)).toEqual(["Failed", "Waiting"]);
  });

  it("with an empty run, every total is zero and nothing is invented", () => {
    const model = createSwarmModel(PROJECT);
    expect(taskTotals(model)).toEqual({ done: 0, total: 0, openThreads: 0 });
    expect(threadRows(model)).toEqual([]);
    expect(runningRows(model)).toEqual([]);
    expect(liveWorkers(model)).toEqual([]);
  });
});

describe("selectors: members, buckets, and roster", () => {
  it("buckets members into ACTIVE, WAITING, STANDING BY and FAILED", () => {
    const model = build([
      spawn("a", "active-one", 0),
      spawn("b", "waiting-one", 1),
      spawn("c", "idle-one", 2),
      spawn("d", "failed-one", 3),
      spawn("e", "done-one", 4),
      { t: "worker.status", at: T0, id: "a", status: "working" },
      { t: "worker.status", at: T0, id: "b", status: "waiting" },
      { t: "worker.status", at: T0, id: "c", status: "idle" },
      { t: "worker.status", at: T0, id: "d", status: "error" },
      { t: "worker.status", at: T0, id: "e", status: "done" },
    ]);
    const buckets = memberBuckets(model);
    expect(buckets.active.map((w) => w.handle)).toEqual(["active-one"]);
    expect(buckets.waiting.map((w) => w.handle)).toEqual(["waiting-one"]);
    expect(buckets.failed.map((w) => w.handle)).toEqual(["failed-one"]);
    expect(buckets.standingBy.map((w) => w.handle)).toEqual(["idle-one", "done-one"]);
  });

  it("an open waiting.on puts a working worker in WAITING, unless it has failed", () => {
    const model = build([
      spawn("a", "blocked", 0),
      { t: "worker.status", at: T0, id: "a", status: "working" },
      { t: "waiting.on", at: T0, id: "a", on: "user", reason: "needs a key" },
    ]);
    const worker = workerById(model, "a");
    expect(displayStatus(worker!)).toBe("waiting");
    expect(bucketOf(worker!)).toBe("waiting");
  });

  it("idle and sleeping workers are resting (dimmed with z), active ones are not", () => {
    const model = build([
      spawn("a", "rest", 0),
      spawn("b", "busy", 1),
      { t: "worker.status", at: T0, id: "a", status: "sleeping" },
      { t: "worker.status", at: T0, id: "b", status: "working" },
    ]);
    expect(isResting(workerById(model, "a")!)).toBe(true);
    expect(isResting(workerById(model, "b")!)).toBe(false);
  });

  it("filters the member buckets by a search over handle, role, model, task and action", () => {
    const model = build([
      spawn("a", "gateway-dev", 0, "th-x"),
      spawn("b", "tester", 1),
      { t: "thread.upserted", at: T0, thread: { id: "th-x", title: "Routing table", phase: "build", status: "moving", description: "", done: 0, total: 1 } },
      { t: "worker.status", at: T0, id: "a", status: "idle" },
      { t: "worker.status", at: T0, id: "b", status: "idle" },
    ]);
    expect(memberBuckets(model, "routing").standingBy.map((w) => w.handle)).toEqual(["gateway-dev"]);
    expect(memberBuckets(model, "TESTER").standingBy.map((w) => w.handle)).toEqual(["tester"]);
    expect(memberBuckets(model, "nomatch").standingBy).toEqual([]);
  });

  it("keeps more than 10 workers, in first-spawn order", () => {
    const events: SwarmEvent[] = [];
    for (let index = 0; index < 14; index += 1) events.push(spawn(`w${String(index)}`, `worker-${String(index)}`, index % 10));
    const model = build(events);
    expect(liveWorkers(model)).toHaveLength(14);
    expect(liveWorkers(model)[12]?.handle).toBe("worker-12");
    // Spawned workers start as "arriving", which the member buckets count as ACTIVE.
    expect(memberBuckets(model).active).toHaveLength(14);
  });

  it("a removed worker leaves the roster and the buckets", () => {
    const model = build([spawn("a", "gone", 0), { t: "worker.removed", at: T0, id: "a" }]);
    expect(liveWorkers(model)).toEqual([]);
    expect(workerById(model, "a")).toBeNull();
  });

  it("an unknown worker id resolves to null rather than a made-up record", () => {
    const model = createSwarmModel(PROJECT);
    expect(workerById(model, "nobody")).toBeNull();
    expect(workerById(model, null)).toBeNull();
  });

  it("falls back to the role label when a worker has no thread title", () => {
    const model = build([spawn("a", "solo", 0)]);
    expect(workerTaskTitle(model, workerById(model, "a")!)).toBe("Builder");
  });
});

describe("selectors: coordinator, board, and pipeline", () => {
  it("puts the coordinator first with its latest instruction, falling back to the goal", () => {
    const empty = build([{ t: "swarm.started", at: T0, goal: { title: "G", summary: "Goal summary" }, phases: [] }]);
    expect(coordinatorView(empty).instruction).toBe("Goal summary");
    const posted = build([
      { t: "swarm.started", at: T0, goal: { title: "G", summary: "Goal summary" }, phases: [] },
      { t: "board.post", at: T0, post: { seq: 1, from: "coordinator", to: ["x"], body: "first", kind: "brief" } },
      { t: "board.post", at: T0 + 1, post: { seq: 2, from: "coordinator", to: ["x"], body: "second", kind: "brief" } },
    ]);
    expect(coordinatorView(posted).handle).toBe("coordinator");
    expect(coordinatorView(posted).instruction).toBe("second");
  });

  it("filters the board by member, type, phase and search, in chronological order", () => {
    const model = build(scriptedRun().map((item) => item.event).slice(0, 8));
    expect(boardFeed(model, ALL_BOARD_FILTER)).toHaveLength(1);
    expect(boardFeed(model, { ...ALL_BOARD_FILTER, member: "spec-writer" })).toHaveLength(1);
    expect(boardFeed(model, { ...ALL_BOARD_FILTER, member: "builder" })).toHaveLength(0);
    expect(boardFeed(model, { ...ALL_BOARD_FILTER, kind: "report" })).toHaveLength(0);
    // The post was made before any phase completed, so the reducer tags it with the current phase, "discovery".
    expect(boardFeed(model, { ...ALL_BOARD_FILTER, phase: "discovery" })).toHaveLength(1);
    expect(boardFeed(model, { ...ALL_BOARD_FILTER, phase: "spec" })).toHaveLength(0);
    expect(boardFeed(model, { ...ALL_BOARD_FILTER, search: "GATEWAY" })).toHaveLength(1);
    expect(boardHandles(model)).toEqual(["coordinator", "spec-writer"]);
  });

  it("keeps board posts in arrival order, oldest first", () => {
    const model = build([
      { t: "board.post", at: T0, post: { seq: 2, from: "a", to: [], body: "second", kind: "report" } },
      { t: "board.post", at: T0, post: { seq: 1, from: "a", to: [], body: "first", kind: "report" } },
    ]);
    expect(boardFeed(model).map((entry) => entry.body)).toEqual(["second", "first"]);
  });

  it("the pipeline marks done, current and upcoming steps, and is complete when every phase is done", () => {
    const partial = build(scriptedRun().map((item) => item.event).slice(0, 15));
    const view = pipelineView(partial);
    expect(view.steps.map((step) => step.state)).toEqual(["done", "current", "upcoming", "upcoming", "upcoming"]);
    expect(view.currentPhase).toBe("spec");
    expect(view.complete).toBe(false);

    const complete = build([
      "discovery",
      "spec",
      "architecture",
      "planning",
      "build",
    ].map((phase, index) => ({ t: "phase.completed" as const, at: T0 + index, phase: phase as "discovery" })));
    expect(pipelineView(complete).complete).toBe(true);
    expect(pipelineView(complete).currentPhase).toBeNull();
  });

  it("uses the Plan label for the planning phase", () => {
    const view = pipelineView(createSwarmModel(PROJECT));
    expect(view.steps.map((step) => step.label)).toEqual(["Discovery", "Spec", "Architecture", "Plan", "Build"]);
  });
});

describe("selectors: budget and context", () => {
  function budgetAt(usedUsd: number, limitUsd: number): SwarmModel {
    return build([{ t: "budget.updated", at: T0, usedUsd, limitUsd, tokens: 1 }]);
  }

  it("is ok below 80% of the limit, amber from 80%, and red from 100% (reached or exceeded)", () => {
    expect(budgetView(budgetAt(7.99, 10)).level).toBe("ok");
    expect(budgetView(budgetAt(8, 10)).level).toBe("amber");
    expect(budgetView(budgetAt(9.99, 10)).level).toBe("amber");
    expect(budgetView(budgetAt(10, 10)).level).toBe("red");
    expect(budgetView(budgetAt(10.01, 10)).level).toBe("red");
  });

  it("a limit of 0 means no limit: always ok, with no ratio", () => {
    const view = budgetView(budgetAt(999, 0));
    expect(view.level).toBe("ok");
    expect(view.limitUsd).toBeNull();
    expect(view.ratio).toBeNull();
  });

  it("with no budget event yet, the level is ok and spend is zero", () => {
    const view = budgetView(createSwarmModel(PROJECT));
    expect(view).toEqual({ level: "ok", usedUsd: 0, limitUsd: null, ratio: null, tokens: 0 });
  });

  it("context fill is zero before any context.updated, and the latest value after", () => {
    expect(contextFill(createSwarmModel(PROJECT))).toBe(0);
    expect(contextFill(build(scriptedRun().map((item) => item.event)))).toBe(0.42);
  });
});

describe("selectors: member detail", () => {
  it("returns the worker's tasks newest first and its last actions newest first", () => {
    const model = build(scriptedRun().map((item) => item.event));
    const detail = memberDetail(model, "w-spec");
    expect(detail?.worker.handle).toBe("spec-writer");
    expect(detail?.tasks.map((task) => task.kind)).toEqual(["completed"]);
    expect(detail?.actions.map((action) => action.object)).toEqual(["state.sql"]);
    expect(detail?.handoffs).toBe(1);
  });

  it("is null for a removed or unknown worker", () => {
    const model = build(scriptedRun().map((item) => item.event));
    expect(memberDetail(model, "w-build")).toBeNull();
    expect(memberDetail(model, "nobody")).toBeNull();
  });
});

describe("selectors: unknown handles and long text", () => {
  it("handles every board sender and recipient, including one that is not a worker", () => {
    const model = build([{ t: "board.post", at: T0, post: { seq: 1, from: "ghost", to: ["builder"], body: "hi", kind: "error" } }]);
    expect(boardHandles(model)).toEqual(["builder", "ghost"]);
    expect(boardFeed(model, { ...ALL_BOARD_FILTER, member: "ghost" })).toHaveLength(1);
  });

  it("keeps very long text whole in the model (the panel clamps it for display)", () => {
    const long = "x".repeat(20_000);
    const model = build([{ t: "worker.spawned", at: T0, worker: { id: "a", handle: "a", hueSlot: 0, role: "builder", model: "m", threadId: null } }, { t: "worker.action", at: T0, id: "a", verb: "Write", object: long }]);
    expect(workerById(model, "a")?.lastAction?.object).toHaveLength(20_000);
  });
});
