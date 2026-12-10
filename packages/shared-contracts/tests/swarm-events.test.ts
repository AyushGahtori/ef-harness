// covers: AREA-CONTRACTS — swarmevent contract
import { describe, expect, it } from "vitest";
import {
  SWARM_EVENT_TYPES,
  SWARM_EVENTS_SINCE_MAX_LIMIT,
  SwarmEventContractError,
  SwarmEventEnvelopeSchema,
  SwarmEventsSinceParamsSchema,
  assertSwarmEvent,
  decodeSwarmEvent,
  decodeSwarmEventRow,
} from "../src/index.js";

const at = 1_700_000_000_000;

const worker = {
  id: "build:t-001",
  handle: "@t-001",
  hueSlot: 3,
  role: "builder",
  model: "deepseek-v4-flash",
  threadId: "phase:build",
} as const;

/** One valid instance of every §6.2 variant, keyed by its `t`. */
const samples: Record<string, Record<string, unknown>> = {
  "swarm.started": {
    t: "swarm.started",
    at,
    goal: { title: "my-app", summary: "Build the app" },
    phases: [{ phase: "discovery", title: "Discovery" }],
  },
  "thread.upserted": {
    t: "thread.upserted",
    at,
    thread: {
      id: "phase:build",
      title: "Build",
      phase: "build",
      status: "moving",
      description: "",
      done: 1,
      total: 4,
    },
  },
  "worker.spawned": { t: "worker.spawned", at, worker },
  "worker.status": { t: "worker.status", at, id: worker.id, status: "working" },
  "worker.action": { t: "worker.action", at, id: worker.id, verb: "Read", object: "src/index.ts" },
  "context.request": { t: "context.request", at, id: worker.id, topic: "DB schema", requestId: "r1" },
  "context.deliver": {
    t: "context.deliver",
    at,
    id: worker.id,
    requestId: "r1",
    itemIds: ["spec-1"],
    kind: "spec",
  },
  "context.updated": {
    t: "context.updated",
    at,
    fill: 0.5,
    items: [{ id: "spec-1", kind: "spec", title: "Spec", tokens: 120, updatedAt: at }],
  },
  "board.post": {
    t: "board.post",
    at,
    post: { seq: 1, from: "coordinator", to: [worker.id], body: "Build t-001", kind: "brief" },
  },
  "task.completed": { t: "task.completed", at, id: worker.id, taskId: "t-001", summary: "merged" },
  "task.failed": { t: "task.failed", at, id: worker.id, taskId: "t-001", error: "boom", retrying: true },
  "waiting.on": { t: "waiting.on", at, id: worker.id, on: "user", reason: "needs an answer" },
  "phase.completed": { t: "phase.completed", at, phase: "discovery" },
  "budget.updated": { t: "budget.updated", at, usedUsd: 0.12, limitUsd: 5, tokens: 4200 },
  "question.pending": { t: "question.pending", at, questionId: "q-1", text: "Which database?" },
  "worker.removed": { t: "worker.removed", at, id: worker.id },
};

describe("SwarmEvent contract", () => {
  it("lists exactly the 16 event types of spec 6.2", () => {
    expect([...SWARM_EVENT_TYPES].sort()).toEqual(Object.keys(samples).sort());
    expect(SWARM_EVENT_TYPES).toHaveLength(16);
  });

  it("accepts a valid instance of every variant", () => {
    for (const [t, sample] of Object.entries(samples)) {
      const decoded = decodeSwarmEvent(sample);
      expect(decoded.ok, `variant ${t}`).toBe(true);
    }
  });

  it("accepts a worker on each of the five phases and the six worker roles", () => {
    for (const role of ["discovery", "spec", "architect", "planner", "builder", "tester"]) {
      const ok = decodeSwarmEvent({ t: "worker.spawned", at, worker: { ...worker, role } });
      expect(ok.ok, role).toBe(true);
    }
  });

  it("rejects a hueSlot outside 0..9", () => {
    for (const hueSlot of [-1, 10, 1.5]) {
      const result = decodeSwarmEvent({ t: "worker.spawned", at, worker: { ...worker, hueSlot } });
      expect(result.ok, `hueSlot ${hueSlot}`).toBe(false);
    }
  });

  it("rejects a context fill outside 0..1", () => {
    for (const fill of [-0.01, 1.01, Number.NaN]) {
      const result = decodeSwarmEvent({ t: "context.updated", at, fill, items: [] });
      expect(result.ok, `fill ${fill}`).toBe(false);
    }
    expect(decodeSwarmEvent({ t: "context.updated", at, fill: 1, items: [] }).ok).toBe(true);
  });

  it("rejects wrong types and missing required fields", () => {
    expect(decodeSwarmEvent({ t: "worker.action", at, id: worker.id, verb: "Dance", object: "x" }).ok).toBe(false);
    expect(decodeSwarmEvent({ t: "worker.action", at: "now", id: worker.id, verb: "Read", object: "x" }).ok).toBe(false);
    expect(decodeSwarmEvent({ t: "worker.action", at, id: worker.id, verb: "Read" }).ok).toBe(false);
    expect(decodeSwarmEvent({ t: "budget.updated", at, usedUsd: -1, limitUsd: 5, tokens: 0 }).ok).toBe(false);
    expect(decodeSwarmEvent({ t: "task.failed", at, id: worker.id, taskId: "t", error: "x", retrying: "yes" }).ok).toBe(
      false,
    );
    expect(decodeSwarmEvent({ t: "board.post", at, post: { seq: 1, from: "a", to: [], body: "x", kind: "gossip" } }).ok).toBe(
      false,
    );
  });

  it("rejects non-objects and events without a string t", () => {
    expect(decodeSwarmEvent(null).ok).toBe(false);
    expect(decodeSwarmEvent("worker.spawned").ok).toBe(false);
    expect(decodeSwarmEvent({ at }).ok).toBe(false);
  });

  it("reports an unknown t as 'unknown' and never throws", () => {
    const result = decodeSwarmEvent({ t: "worker.teleported", at, id: "x" });
    expect(result).toEqual({ ok: false, reason: "unknown", t: "worker.teleported" });
  });

  it("assertSwarmEvent throws a typed contract error for bad input", () => {
    expect(() => assertSwarmEvent({ t: "worker.spawned", at, worker: { ...worker, hueSlot: 10 } })).toThrow(
      SwarmEventContractError,
    );
    expect(() => assertSwarmEvent({ t: "future.thing", at })).toThrow(/unknown swarm event type/);
    expect(assertSwarmEvent(samples["phase.completed"])).toEqual(samples["phase.completed"]);
  });

  it("decodeSwarmEventRow reads a stored row and reports unknown or corrupt rows without throwing", () => {
    const good = decodeSwarmEventRow({
      seq: 7,
      projectId: "P1",
      t: "phase.completed",
      payloadJson: JSON.stringify(samples["phase.completed"]),
    });
    expect(good).toEqual({
      ok: true,
      envelope: { seq: 7, projectId: "P1", event: samples["phase.completed"] },
    });

    const unknown = decodeSwarmEventRow({ seq: 8, projectId: "P1", t: "future.thing", payloadJson: "{}" });
    expect(unknown).toEqual({ ok: false, seq: 8, reason: "unknown", t: "future.thing" });

    const corrupt = decodeSwarmEventRow({ seq: 9, projectId: "P1", t: "phase.completed", payloadJson: "{oops" });
    expect(corrupt).toEqual({ ok: false, seq: 9, reason: "invalid", t: "phase.completed" });
  });

  it("validates the {seq, projectId, event} envelope", () => {
    expect(
      SwarmEventEnvelopeSchema.safeParse({ seq: 1, projectId: "P1", event: samples["worker.removed"] }).success,
    ).toBe(true);
    expect(SwarmEventEnvelopeSchema.safeParse({ seq: 0, projectId: "P1", event: samples["worker.removed"] }).success).toBe(
      false,
    );
    expect(SwarmEventEnvelopeSchema.safeParse({ seq: 1, projectId: "P1" }).success).toBe(false);
  });
});

describe("swarm.events.since params", () => {
  it("defaults afterSeq to 0 and limit to 200", () => {
    const parsed = SwarmEventsSinceParamsSchema.parse({ projectId: "P1" });
    expect(parsed).toEqual({ projectId: "P1", afterSeq: 0, limit: 200 });
  });

  it("bounds the limit and rejects extra keys", () => {
    expect(SwarmEventsSinceParamsSchema.safeParse({ projectId: "P1", limit: 0 }).success).toBe(false);
    expect(SwarmEventsSinceParamsSchema.safeParse({ projectId: "P1", limit: SWARM_EVENTS_SINCE_MAX_LIMIT + 1 }).success).toBe(
      false,
    );
    expect(SwarmEventsSinceParamsSchema.safeParse({ projectId: "P1", afterSeq: -1 }).success).toBe(false);
    expect(SwarmEventsSinceParamsSchema.safeParse({ projectId: "P1", extra: true }).success).toBe(false);
  });
});
