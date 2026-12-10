import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { reduce } from "../../src/swarm/store/reducer.js";
import { createSwarmModel, HANDOFF_LIMIT, type SwarmModel } from "../../src/swarm/store/model.js";
import { openContextRequestFor, openContextRequests } from "../../src/swarm/store/selectors.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

function spawn(id: string, handle: string): SwarmEvent {
  return { t: "worker.spawned", at: T0, worker: { id, handle, hueSlot: 1, role: "builder", model: "model-z", threadId: null } };
}

function request(id: string, requestId: string, topic: string): SwarmEvent {
  return { t: "context.request", at: T0 + 1, id, topic, requestId };
}

function deliver(id: string, requestId: string): SwarmEvent {
  return { t: "context.deliver", at: T0 + 2, id, requestId, itemIds: ["c1"], kind: "spec" };
}

/** Applies the events in order from seq 1, the way the live path does. */
function build(events: readonly SwarmEvent[]): SwarmModel {
  return events.reduce((model, event, index) => reduce(model, envelope(index + 1, event)), createSwarmModel(PROJECT));
}

describe("context requests: stored from context.request, closed by context.deliver", () => {
  it("a request from a known worker is stored as open, with its requester and topic", () => {
    const model = build([spawn("w1", "builder"), request("w1", "r1", "auth flow")]);
    expect(model.contextRequests).toEqual([
      { seq: 2, at: T0 + 1, requester: "w1", requestId: "r1", topic: "auth flow", status: "open" },
    ]);
  });

  it("the matching context.deliver marks the request delivered and keeps the hand-off history", () => {
    const model = build([spawn("w1", "builder"), request("w1", "r1", "auth flow"), deliver("w1", "r1")]);
    expect(model.contextRequests[0]?.status).toBe("delivered");
    expect(model.handoffs).toHaveLength(1);
    expect(model.handoffs[0]?.requestId).toBe("r1");
  });

  it("a deliver for a different request id leaves the open request open", () => {
    const model = build([spawn("w1", "builder"), request("w1", "r1", "auth flow"), deliver("w1", "r2")]);
    expect(model.contextRequests[0]?.status).toBe("open");
  });

  it("a request from a worker the run never spawned is not stored and counts as an orphan", () => {
    const model = build([request("ghost", "r1", "auth flow")]);
    expect(model.contextRequests).toHaveLength(0);
    expect(model.orphanCount).toBe(1);
  });

  it("a repeated request id is stored once", () => {
    const model = build([spawn("w1", "builder"), request("w1", "r1", "auth flow"), request("w1", "r1", "auth flow")]);
    expect(model.contextRequests).toHaveLength(1);
  });

  it("requests are capped at the history limit and keep the newest", () => {
    const requests = Array.from({ length: HANDOFF_LIMIT + 5 }, (_, index) => request("w1", `r${String(index + 1)}`, `t${String(index + 1)}`));
    const model = build([spawn("w1", "builder"), ...requests]);
    expect(model.contextRequests).toHaveLength(HANDOFF_LIMIT);
    expect(model.contextRequests[0]?.requestId).toBe("r6");
  });
});

describe("context request selectors: the hand-off bubble's data", () => {
  it("openContextRequests lists the open requests, oldest first", () => {
    const model = build([
      spawn("w1", "builder"),
      spawn("w2", "tester"),
      request("w1", "r1", "auth flow"),
      request("w2", "r2", "db schema"),
      request("w1", "r3", "tests"),
      deliver("w1", "r3"),
    ]);
    expect(openContextRequests(model).map((item) => item.requestId)).toEqual(["r1", "r2"]);
  });

  it("openContextRequestFor returns the newest open request from one worker, or null", () => {
    const model = build([
      spawn("w1", "builder"),
      spawn("w2", "tester"),
      request("w1", "r1", "auth flow"),
      request("w1", "r2", "db schema"),
      deliver("w1", "r2"),
    ]);
    expect(openContextRequestFor(model, "w1")?.requestId).toBe("r1");
    expect(openContextRequestFor(model, "w2")).toBeNull();
  });
});
