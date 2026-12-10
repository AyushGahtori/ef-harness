import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { graphNodeIds, handoffEdges, mentionEdges, waitingEdges } from "../../src/swarm/store/graph.js";
import { closeGaps, reduce } from "../../src/swarm/store/reducer.js";
import { createSwarmModel, type SwarmModel } from "../../src/swarm/store/model.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

/** Applies the events in order, the way the live path does, and returns the resulting model. */
function modelOf(events: readonly SwarmEvent[]): SwarmModel {
  let model = createSwarmModel(PROJECT);
  events.forEach((event, index) => {
    model = closeGaps(reduce(model, envelope(index + 1, event)));
  });
  return model;
}

const spawn = (id: string): SwarmEvent => ({
  t: "worker.spawned",
  at: T0,
  worker: { id, handle: id, hueSlot: 0, role: "builder", model: "model-z", threadId: null },
});
const ask = (id: string, requestId: string): SwarmEvent => ({ t: "context.request", at: T0, id, topic: `topic ${requestId}`, requestId });
const deliver = (id: string, requestId: string): SwarmEvent => ({
  t: "context.deliver",
  at: T0,
  id,
  requestId,
  itemIds: ["item-1"],
  kind: "spec",
});
const waitOn = (id: string, on: string): SwarmEvent => ({ t: "waiting.on", at: T0, id, on, reason: "blocked" });
const removed = (id: string): SwarmEvent => ({ t: "worker.removed", at: T0, id });

describe("handoffEdges", () => {
  it("weights repeated hand-offs between the same pair by count, from the worker who delivered to the one who asked", () => {
    const model = modelOf([
      spawn("a"),
      spawn("b"),
      ask("b", "r1"),
      deliver("a", "r1"),
      ask("b", "r2"),
      deliver("a", "r2"),
      ask("b", "r3"),
      deliver("a", "r3"),
    ]);
    expect(handoffEdges(model)).toEqual([{ kind: "handoff", from: "a", to: "b", count: 3 }]);
  });

  it("a worker delivering to its own request is not an edge", () => {
    expect(handoffEdges(modelOf([spawn("a"), ask("a", "r1"), deliver("a", "r1")]))).toEqual([]);
  });

  it("a hand-off whose request is not known gives no edge", () => {
    expect(handoffEdges(modelOf([spawn("a"), deliver("a", "missing")]))).toEqual([]);
  });

  it("a hand-off involving a removed worker is dropped, once that worker is gone", () => {
    const before = [spawn("a"), spawn("b"), ask("a", "r1"), deliver("b", "r1")];
    expect(handoffEdges(modelOf(before))).toEqual([{ kind: "handoff", from: "b", to: "a", count: 1 }]);
    expect(handoffEdges(modelOf([...before, removed("b")]))).toEqual([]);
  });

  it("each pair is its own edge, in the order first seen", () => {
    const model = modelOf([
      spawn("a"),
      spawn("b"),
      spawn("c"),
      ask("b", "r1"),
      deliver("a", "r1"),
      ask("c", "r2"),
      deliver("a", "r2"),
      ask("b", "r3"),
      deliver("c", "r3"),
    ]);
    expect(handoffEdges(model).map((edge) => [edge.from, edge.to, edge.count])).toEqual([
      ["a", "b", 1],
      ["a", "c", 1],
      ["c", "b", 1],
    ]);
  });
});

describe("waitingEdges", () => {
  it("a worker waiting on another worker is one waiting edge", () => {
    expect(waitingEdges(modelOf([spawn("a"), spawn("b"), waitOn("a", "b")]))).toEqual([
      { kind: "waiting", from: "a", to: "b", count: 1 },
    ]);
  });

  it("waiting on the user is not a worker edge", () => {
    expect(waitingEdges(modelOf([spawn("a"), waitOn("a", "user")]))).toEqual([]);
  });

  it("waiting on yourself is not an edge", () => {
    expect(waitingEdges(modelOf([spawn("a"), waitOn("a", "a")]))).toEqual([]);
  });

  it("waiting on a removed worker, or on a worker that was never spawned, is dropped", () => {
    expect(waitingEdges(modelOf([spawn("a"), spawn("b"), waitOn("a", "b"), removed("b")]))).toEqual([]);
    expect(waitingEdges(modelOf([spawn("a"), waitOn("a", "ghost")]))).toEqual([]);
  });
});

describe("mentionEdges and graphNodeIds", () => {
  it("mentions are the hand-off edges followed by the waiting edges", () => {
    const model = modelOf([spawn("a"), spawn("b"), ask("b", "r1"), deliver("a", "r1"), waitOn("b", "a")]);
    expect(mentionEdges(model).map((edge) => edge.kind)).toEqual(["handoff", "waiting"]);
    expect(mentionEdges(model)).toEqual([...handoffEdges(model), ...waitingEdges(model)]);
  });

  it("graph nodes are the live workers in first-spawn order, so a removed worker leaves the graph", () => {
    expect(graphNodeIds(modelOf([spawn("w2"), spawn("w1"), spawn("w3")]))).toEqual(["w2", "w1", "w3"]);
    expect(graphNodeIds(modelOf([spawn("w2"), spawn("w1"), spawn("w3"), removed("w1")]))).toEqual(["w2", "w3"]);
  });

  it("an empty run has no nodes and no edges", () => {
    const model = createSwarmModel(PROJECT);
    expect(graphNodeIds(model)).toEqual([]);
    expect(handoffEdges(model)).toEqual([]);
    expect(waitingEdges(model)).toEqual([]);
    expect(mentionEdges(model)).toEqual([]);
  });
});
