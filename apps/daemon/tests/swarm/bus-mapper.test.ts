// covers: AREA-SWARM — swarm bus mapper turns bus events into swarm events
import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import {
  contextFill,
  mapBusItem,
  mapKnowledgeDeliver,
  mapKnowledgeRequest,
  mapToolCall,
  type MapContext,
  type SwarmSignal,
} from "../../src/swarm/bus-mapper.js";
import { initialSwarmRunState, reduceSwarmEvent, type SwarmRunState } from "../../src/swarm/swarm-state.js";

const NOW = 1_000;

function ctxFor(state: SwarmRunState, overrides: Partial<MapContext> = {}): MapContext {
  return {
    now: () => NOW,
    state,
    goal: () => ({ title: "Reading list", summary: "A tracker for the books I mean to read" }),
    artifactTokens: () => 250,
    ...overrides,
  };
}

/** Applies the event signals to state the way the emitter does after a successful write. */
function apply(state: SwarmRunState, signals: readonly SwarmSignal[]): SwarmEvent[] {
  const events: SwarmEvent[] = [];
  for (const signal of signals) {
    if (signal.kind !== "event") continue;
    reduceSwarmEvent(state, signal.event);
    events.push(signal.event);
  }
  return events;
}

function eventsOf(signals: readonly SwarmSignal[]): SwarmEvent[] {
  return signals.flatMap((signal) => (signal.kind === "event" ? [signal.event] : []));
}

const brief = (taskId: string, attemptNumber = 1, model = "deepseek-coder") => ({
  type: "build.task_brief",
  payload: { taskId, title: `Task ${taskId}`, attemptId: `att-${taskId}-${attemptNumber}`, attemptNumber, model, itemIds: [taskId, "req-1"] },
});

describe("swarm bus mapper (real bus payload shapes)", () => {
  it("names the run from the real goal, never the work item id", () => {
    const state = initialSwarmRunState();
    const signals = mapBusItem(
      { type: "pipeline.stage", payload: { workItemId: "wi-internal-42", stage: "discovery", status: "started" } },
      ctxFor(state),
    );
    const started = eventsOf(signals).find((event) => event.t === "swarm.started");
    expect(started).toMatchObject({ goal: { title: "Reading list", summary: "A tracker for the books I mean to read" } });
    expect(JSON.stringify(started)).not.toContain("wi-internal-42");
  });

  it("gives a builder its arriving spawn, the brief context pair, the brief post and idle, in that order", () => {
    const state = initialSwarmRunState();
    const events = eventsOf(mapBusItem(brief("t1"), ctxFor(state)));
    expect(events.map((event) => event.t)).toEqual([
      "worker.spawned",
      "worker.status",
      "context.request",
      "context.deliver",
      "board.post",
      "thread.upserted",
      "worker.status",
    ]);
    expect(events[0]).toMatchObject({ t: "worker.spawned", worker: { id: "build:t1", role: "builder", model: "deepseek-coder" } });
    expect(events[1]).toMatchObject({ t: "worker.status", status: "arriving" });
    expect(events[2]).toMatchObject({ t: "context.request", id: "build:t1", requestId: "brief:t1:1" });
    expect(events[3]).toMatchObject({ t: "context.deliver", id: "build:t1", requestId: "brief:t1:1", itemIds: ["t1", "req-1"], kind: "spec" });
    expect(events[4]).toMatchObject({ t: "board.post", post: { from: "coordinator", to: ["build:t1"], kind: "brief", body: "Brief: Task t1 (attempt 1)" } });
    expect(events[6]).toMatchObject({ t: "worker.status", status: "idle" });
  });

  it("does not spawn a builder for a brief without a real model", () => {
    const state = initialSwarmRunState();
    const signals = mapBusItem(brief("t2", 1, ""), ctxFor(state));
    expect(signals).toEqual([]);
  });

  it("drops a tool call from a builder that has no live worker, so no action precedes its brief", () => {
    const state = initialSwarmRunState();
    const signals = mapToolCall({ taskId: "t3", model: "m", name: "read_file", args: { path: "a.ts" } }, ctxFor(state));
    expect(signals).toEqual([]);
  });

  it("marks the first action of a briefed builder working and then emits the action", () => {
    const state = initialSwarmRunState();
    apply(state, mapBusItem(brief("t4"), ctxFor(state)));
    const signals = mapToolCall({ taskId: "t4", model: "deepseek-coder", name: "read_file", args: { path: "src/x.ts" } }, ctxFor(state));
    expect(signals[0]).toMatchObject({ kind: "event", event: { t: "worker.status", status: "working" } });
    expect(signals[1]).toEqual({ kind: "action", workerId: "build:t4", verb: "Read", object: "src/x.ts", at: NOW });
  });

  it("holds a builder on the user and clears the wait with working when its next brief arrives", () => {
    const state = initialSwarmRunState();
    apply(state, mapBusItem(brief("t5"), ctxFor(state)));
    const held = eventsOf(mapBusItem({ type: "build.task_held", payload: { taskId: "t5", reason: "hold" } }, ctxFor(state)));
    expect(held).toEqual([
      { t: "waiting.on", at: NOW, id: "build:t5", on: "user", reason: "held by you" },
      { t: "worker.status", at: NOW, id: "build:t5", status: "waiting" },
    ]);
    for (const event of held) reduceSwarmEvent(state, event);
    expect(state.workers.get("build:t5")?.waitingOn).toBe("user");
    const resumed = eventsOf(mapBusItem(brief("t5", 2), ctxFor(state)));
    expect(resumed.some((event) => event.t === "worker.spawned")).toBe(false);
    expect(resumed).toContainEqual({ t: "worker.status", at: NOW, id: "build:t5", status: "working" });
  });

  it("makes a dependency-blocked builder wait on its first unmet dependency's builder", () => {
    const state = initialSwarmRunState();
    const events = eventsOf(
      mapBusItem({ type: "build.task_blocked", payload: { taskId: "t7", blockedBy: ["t6", "t2"], model: "gpt-4o" } }, ctxFor(state)),
    );
    expect(events.map((event) => event.t)).toEqual(["worker.spawned", "worker.status", "waiting.on", "worker.status"]);
    expect(events[2]).toEqual({ t: "waiting.on", at: NOW, id: "build:t7", on: "build:t6", reason: "waiting for t6, t2" });
    expect(events[3]).toMatchObject({ t: "worker.status", status: "waiting" });
  });

  it("maps a knowledge request and its delivery only for a live builder", () => {
    const state = initialSwarmRunState();
    expect(mapKnowledgeRequest({ requestId: "kb:t8:x", taskId: "t8", topic: "kb.search: auth" }, ctxFor(state))).toEqual([]);
    apply(state, mapBusItem(brief("t8"), ctxFor(state)));
    const request = eventsOf(mapKnowledgeRequest({ requestId: "kb:t8:x", taskId: "t8", topic: "kb.search: auth" }, ctxFor(state)));
    expect(request).toEqual([{ t: "context.request", at: NOW, id: "build:t8", topic: "kb.search: auth", requestId: "kb:t8:x" }]);
    const deliver = eventsOf(mapKnowledgeDeliver({ requestId: "kb:t8:x", taskId: "t8", itemIds: [], kind: "spec" }, ctxFor(state)));
    expect(deliver).toEqual([{ t: "context.deliver", at: NOW, id: "build:t8", requestId: "kb:t8:x", itemIds: [], kind: "spec" }]);
  });

  it("fills the context from settled decisions and persisted spec/architecture artifacts, normalised to 0..1", () => {
    const state = initialSwarmRunState();
    const readiness = { item: { payload: { readiness: { known: { settledTotal: 8, activeDenominator: 20 } } } } };
    const ready = eventsOf(mapBusItem({ type: "discovery.readiness", payload: readiness.item.payload }, ctxFor(state)));
    expect(ready).toEqual([
      { t: "context.updated", at: NOW, fill: 8 / 22, items: [], readiness: { settled: 8, total: 20 } },
    ]);
    for (const event of ready) reduceSwarmEvent(state, event);
    const artifact = eventsOf(
      mapBusItem(
        { type: "artifact.file_created", payload: { kind: "spec", relativePath: "docs/spec.md", filePath: "/x/docs/spec.md", label: "Spec", createdAt: 5 } },
        ctxFor(state, { artifactTokens: () => 250 }),
      ),
    );
    expect(artifact[0]).toMatchObject({ t: "context.updated", fill: 9 / 22, readiness: { settled: 8, total: 20 } });
    expect(artifact[0]).toMatchObject({ items: [{ id: "docs/spec.md", kind: "spec", tokens: 250 }] });
  });

  it("does not emit a readiness update when the counts did not change", () => {
    const state = initialSwarmRunState();
    state.readiness = { settled: 3, total: 9 };
    const signals = mapBusItem(
      { type: "discovery.readiness", payload: { readiness: { known: { settledTotal: 3, activeDenominator: 9 } } } },
      ctxFor(state),
    );
    expect(signals).toEqual([]);
  });

  it("computes the fill from real counts only, with no planned-item guess", () => {
    expect(contextFill(null, [])).toBe(0);
    expect(contextFill({ settled: 20, total: 20 }, [])).toBeCloseTo(20 / 22, 10);
    expect(contextFill({ settled: 20, total: 20 }, [
      { id: "a", kind: "spec", title: "a", tokens: 1, updatedAt: 1 },
      { id: "b", kind: "architecture", title: "b", tokens: 1, updatedAt: 1 },
    ])).toBe(1);
    expect(contextFill({ settled: 30, total: 10 }, [])).toBeLessThanOrEqual(1);
  });

  it("turns a discovery question into a pending question and puts a waiting discovery worker on the user", () => {
    const state = initialSwarmRunState();
    apply(state, mapBusItem({ type: "model.thinking.started", payload: { stage: "discovery", label: "Asking", model: "m1" } }, ctxFor(state)));
    const events = eventsOf(
      mapBusItem(
        {
          type: "discovery.card",
          payload: { card: { status: "open", questions: [{ questionId: "q1", text: "Who is it for?" }] } },
        },
        ctxFor(state),
      ),
    );
    expect(events).toContainEqual({ t: "question.pending", at: NOW, questionId: "q1", text: "Who is it for?" });
    expect(events).toContainEqual({ t: "waiting.on", at: NOW, id: "stage:discovery", on: "user", reason: "answer needed" });
    expect(events).toContainEqual({ t: "worker.status", at: NOW, id: "stage:discovery", status: "waiting" });
  });

  it("posts the user's answer to discovery and resumes the waiting discovery worker", () => {
    const state = initialSwarmRunState();
    apply(state, mapBusItem({ type: "model.thinking.started", payload: { stage: "discovery", label: "Asking", model: "m1" } }, ctxFor(state)));
    apply(state, [{ kind: "event", event: { t: "worker.status", at: NOW, id: "stage:discovery", status: "waiting" } }]);
    const events = eventsOf(
      mapBusItem({ type: "discovery.answered", payload: { workItemId: "wi", questionId: "q1", text: "Students" } }, ctxFor(state)),
    );
    expect(events).toEqual([
      {
        t: "board.post",
        at: NOW,
        post: { seq: state.boardPosts + 1, from: "user", to: ["stage:discovery"], body: "Students", kind: "answer" },
      },
      { t: "worker.status", at: NOW, id: "stage:discovery", status: "working" },
    ]);
  });

  it("does not tick the build step for a build that left work behind", () => {
    for (const status of ["paused", "stopped", "failed"]) {
      const state = initialSwarmRunState();
      const events = eventsOf(mapBusItem({ type: "build.completed", payload: { status } }, ctxFor(state)));
      expect(events.map((event) => event.t)).not.toContain("phase.completed");
    }
  });

  it("removes every live worker when the build completes, and only builders when it pauses", () => {
    const state = initialSwarmRunState();
    apply(state, mapBusItem({ type: "model.thinking.started", payload: { stage: "discovery", label: "Asking", model: "m1" } }, ctxFor(state)));
    apply(state, mapBusItem(brief("t9"), ctxFor(state)));
    const paused = eventsOf(mapBusItem({ type: "build.paused", payload: {} }, ctxFor(state)));
    expect(paused).toEqual([{ t: "worker.removed", at: NOW, id: "build:t9" }]);
    const completed = eventsOf(mapBusItem({ type: "build.completed", payload: {} }, ctxFor(state)));
    expect(completed.filter((event) => event.t === "worker.removed").map((event) => (event as { id: string }).id).sort()).toEqual([
      "build:t9",
      "stage:discovery",
    ]);
  });

  it("keeps a removed builder's id usable: a resumed brief respawns it", () => {
    const state = initialSwarmRunState();
    apply(state, mapBusItem(brief("t10"), ctxFor(state)));
    apply(state, mapBusItem({ type: "build.stopped", payload: {} }, ctxFor(state)));
    const resumed = eventsOf(mapBusItem(brief("t10", 2), ctxFor(state)));
    expect(resumed[0]).toMatchObject({ t: "worker.spawned", worker: { id: "build:t10" } });
  });

  it("reports a rejected verification as a retrying failure on an existing builder", () => {
    const state = initialSwarmRunState();
    apply(state, mapBusItem(brief("t11"), ctxFor(state)));
    const events = eventsOf(
      mapBusItem({ type: "build.task_verified", payload: { taskId: "t11", accepted: false } }, ctxFor(state)),
    );
    expect(events).toEqual([
      { t: "worker.status", at: NOW, id: "build:t11", status: "error" },
      { t: "task.failed", at: NOW, id: "build:t11", taskId: "t11", error: "verification rejected", retrying: true },
    ]);
  });

  it("maps a model call with no stage role or phase to nothing", () => {
    const state = initialSwarmRunState();
    expect(mapBusItem({ type: "model.thinking.started", payload: { stage: "unknown_stage" } }, ctxFor(state))).toEqual([]);
  });
});
