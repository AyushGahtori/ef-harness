import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { closeGaps, reduce } from "../../src/swarm/store/reducer.js";
import { ACTION_HISTORY_LIMIT, PENDING_LIMIT, createSwarmModel, type OpaqueSwarmEnvelope, type SwarmModel } from "../../src/swarm/store/model.js";
import { deepFreeze, envelope, PROJECT, permute, scriptedRun, T0 } from "./fixtures.js";

function applyAll(model: SwarmModel, items: readonly ReturnType<typeof scriptedRun>[number][]): SwarmModel {
  return items.reduce((state, item) => reduce(state, item), model);
}

describe("reduce: the 16 contract variants", () => {
  it("applies every variant in the scripted run and records the state it owns", () => {
    const run = scriptedRun();
    const types = new Set(run.map((item) => item.event.t));
    expect(types.size).toBe(16);

    const model = applyAll(createSwarmModel(PROJECT), run);
    expect(model.lastSeq).toBe(run.length);
    expect(model.needsBackfill).toBe(false);
    expect(model.pending).toHaveLength(0);
    expect(model.unknownCount).toBe(0);
    expect(model.appliedCount).toBe(run.length);

    expect(model.goal?.title).toBe("Ship the model gateway");
    expect(model.phases.map((phase) => phase.phase)).toEqual(["discovery", "spec", "architecture", "planning", "build"]);
    expect(model.threadOrder).toEqual(["th-discovery", "th-spec"]);
    expect(model.workerOrder).toEqual(["w-spec", "w-build"]);
    expect(model.workers["w-spec"]?.lastAction?.object).toBe("state.sql");
    expect(model.workers["w-spec"]?.status).toBe("working");
    expect(model.workers["w-build"]?.removed).toBe(true);
    expect(model.board).toHaveLength(1);
    // The board post lands before phase.completed(discovery), so the phase in effect is still "discovery".
    expect(model.board[0]?.phase).toBe("discovery");
    expect(model.handoffs).toHaveLength(1);
    expect(model.context?.fill).toBe(0.42);
    expect(model.budget?.limitUsd).toBe(10);
    expect(model.questions).toHaveLength(1);
    expect(model.phasesDone).toHaveProperty("discovery", T0 + 6_000);
    expect(model.completed).toHaveLength(1);
    expect(model.failures).toHaveLength(1);
    expect(model.taskStates["t-2"]).toBe("retrying");
  });

  it("spawns a worker as arriving, then takes the status and action from later events", () => {
    const model = applyAll(createSwarmModel(PROJECT), scriptedRun().slice(0, 4));
    expect(model.workers["w-spec"]?.status).toBe("arriving");
    expect(model.workers["w-spec"]?.handle).toBe("spec-writer");
    expect(model.workers["w-spec"]?.hueSlot).toBe(1);
  });

  it("re-spawning an active worker refreshes its identity and keeps its history", () => {
    const run = scriptedRun();
    const model = applyAll(createSwarmModel(PROJECT), run.slice(0, 7));
    const respawn = envelope(8, {
      t: "worker.spawned",
      at: T0 + 9_000,
      worker: { id: "w-spec", handle: "spec-lead", hueSlot: 4, role: "spec", model: "model-c", threadId: "th-spec" },
    });
    const next = reduce(model, respawn);
    expect(next.workers["w-spec"]?.handle).toBe("spec-lead");
    expect(next.workers["w-spec"]?.status).toBe("working");
    expect(next.workers["w-spec"]?.lastAction?.object).toBe("state.sql");
    expect(next.workerOrder).toEqual(model.workerOrder);
  });
});

describe("reduce: duplicates, old events, and gaps", () => {
  it("is idempotent on a duplicate seq and returns the same object", () => {
    const run = scriptedRun();
    const model = applyAll(createSwarmModel(PROJECT), run.slice(0, 6));
    const again = reduce(model, run[5]!);
    expect(again).toBe(model);
  });

  it("ignores an event whose seq is at or below the cursor", () => {
    const run = scriptedRun();
    const model = applyAll(createSwarmModel(PROJECT), run.slice(0, 6));
    expect(reduce(model, run[0]!)).toBe(model);
    expect(reduce(model, envelope(6, { t: "phase.completed", at: T0, phase: "spec" }))).toBe(model);
  });

  it("detects a gap: nothing past it is applied, and needsBackfill is set", () => {
    const run = scriptedRun();
    const model = applyAll(createSwarmModel(PROJECT), run.slice(0, 3));
    const ahead = reduce(model, run[4]!);
    expect(ahead.lastSeq).toBe(3);
    expect(ahead.needsBackfill).toBe(true);
    expect(ahead.pending.map((item) => item.seq)).toEqual([5]);
    expect(ahead.workers["w-build"]).toBeUndefined();
  });

  it("gives the same final state for any arrival order, once the gap fills", () => {
    const run = scriptedRun();
    const inOrder = applyAll(createSwarmModel(PROJECT), run);
    for (const seed of [1, 7, 42, 2026]) {
      const shuffled = applyAll(createSwarmModel(PROJECT), permute(run, seed));
      expect(shuffled.lastSeq).toBe(inOrder.lastSeq);
      expect(shuffled.needsBackfill).toBe(false);
      expect(shuffled.board).toEqual(inOrder.board);
      expect(shuffled.workers).toEqual(inOrder.workers);
      expect(shuffled.threads).toEqual(inOrder.threads);
    }
  });

  it("drops a pending duplicate and keeps the buffer sorted", () => {
    const run = scriptedRun();
    let model = applyAll(createSwarmModel(PROJECT), run.slice(0, 2));
    model = reduce(model, run[4]!);
    model = reduce(model, run[3]!);
    const again = reduce(model, run[3]!);
    expect(again).toBe(model);
    expect(model.pending.map((item) => item.seq)).toEqual([4, 5]);
  });

  it("bounds the pending buffer and keeps the envelopes nearest the cursor", () => {
    let model = createSwarmModel(PROJECT);
    for (let seq = 2; seq <= PENDING_LIMIT + 10; seq += 1) {
      model = reduce(model, envelope(seq, { t: "phase.completed", at: T0, phase: "discovery" }));
    }
    expect(model.pending).toHaveLength(PENDING_LIMIT);
    expect(model.pending[0]?.seq).toBe(2);
    expect(model.needsBackfill).toBe(true);
  });

  it("closeGaps treats the missing seqs as absent and drains what is held", () => {
    const run = scriptedRun();
    let model = applyAll(createSwarmModel(PROJECT), [run[0]!, run[1]!]);
    model = reduce(model, run[4]!);
    model = reduce(model, run[5]!);
    expect(model.needsBackfill).toBe(true);
    const closed = closeGaps(model);
    expect(closed.needsBackfill).toBe(false);
    expect(closed.pending).toHaveLength(0);
    expect(closed.lastSeq).toBe(6);
    expect(closed.workers["w-build"]).toBeDefined();
  });

  it("closeGaps is a no-op when nothing is pending", () => {
    const model = applyAll(createSwarmModel(PROJECT), scriptedRun().slice(0, 3));
    expect(closeGaps(model)).toBe(model);
  });
});

describe("reduce: unknown and unreadable events", () => {
  it("ignores an unknown event type without throwing, and consumes its seq", () => {
    const model = applyAll(createSwarmModel(PROJECT), scriptedRun().slice(0, 2));
    const future = envelope(3, { t: "future.thing", at: T0 + 9 } as unknown as SwarmEvent);
    const next = reduce(model, future);
    expect(next.lastSeq).toBe(3);
    expect(next.unknownCount).toBe(1);
    expect(next.appliedCount).toBe(model.appliedCount);
    expect(next.needsBackfill).toBe(false);
  });

  it("treats an opaque envelope from the decoder as a consumed seq", () => {
    const model = applyAll(createSwarmModel(PROJECT), scriptedRun().slice(0, 2));
    const opaque: OpaqueSwarmEnvelope = { seq: 3, projectId: PROJECT, opaque: true, t: "worker.status" };
    const next = reduce(model, opaque);
    expect(next.lastSeq).toBe(3);
    expect(next.unknownCount).toBe(1);
  });

  it("does not let an unknown event move the last-event clock", () => {
    const model = applyAll(createSwarmModel(PROJECT), scriptedRun().slice(0, 2));
    const next = reduce(model, envelope(3, { t: "future.thing", at: T0 + 99_999 } as unknown as SwarmEvent));
    expect(next.lastEventAt).toBe(model.lastEventAt);
  });

  it("ignores a malformed envelope and returns the same object", () => {
    const model = createSwarmModel(PROJECT);
    expect(reduce(model, { seq: 0, projectId: PROJECT, event: { t: "phase.completed", at: 1, phase: "spec" } } as never)).toBe(model);
    expect(reduce(model, { seq: 1.5, projectId: PROJECT, event: { t: "phase.completed", at: 1, phase: "spec" } } as never)).toBe(model);
    expect(reduce(model, { seq: 1, projectId: PROJECT, event: null } as never)).toBe(model);
  });

  it("ignores an envelope for another project", () => {
    const model = createSwarmModel(PROJECT);
    expect(reduce(model, envelope(1, { t: "phase.completed", at: T0, phase: "spec" }, "other-project"))).toBe(model);
  });
});

describe("reduce: workers, orphans, and removal", () => {
  it("counts a worker-scoped event for an unknown worker as an orphan and invents no worker", () => {
    const model = createSwarmModel(PROJECT);
    const next = reduce(model, envelope(1, { t: "worker.action", at: T0, id: "ghost", verb: "Run", object: "npm test" }));
    expect(next.orphanCount).toBe(1);
    expect(next.workers["ghost"]).toBeUndefined();
    expect(next.workerOrder).toHaveLength(0);
  });

  it("records a task completion for an unknown worker at run level and counts the orphan", () => {
    const model = createSwarmModel(PROJECT);
    const next = reduce(model, envelope(1, { t: "task.completed", at: T0, id: "ghost", taskId: "t-9", summary: "done" }));
    expect(next.completed).toHaveLength(1);
    expect(next.orphanCount).toBe(1);
    expect(next.taskStates["t-9"]).toBe("completed");
  });

  it("ignores late events for a removed worker, and a respawn starts fresh in the same roster slot", () => {
    const run = scriptedRun();
    const removed = applyAll(createSwarmModel(PROJECT), run);
    const late = reduce(removed, envelope(run.length + 1, { t: "worker.action", at: T0 + 9_000, id: "w-build", verb: "Edit", object: "x.ts" }));
    expect(late.lastSeq).toBe(run.length + 1);
    expect(late.workers["w-build"]).toBe(removed.workers["w-build"]);

    const respawned = reduce(
      removed,
      envelope(run.length + 1, {
        t: "worker.spawned",
        at: T0 + 9_100,
        worker: { id: "w-build", handle: "builder-2", hueSlot: 2, role: "builder", model: "model-b", threadId: "th-spec" },
      }),
    );
    expect(respawned.workers["w-build"]?.removed).toBe(false);
    expect(respawned.workers["w-build"]?.status).toBe("arriving");
    expect(respawned.workers["w-build"]?.actions).toHaveLength(0);
    expect(respawned.workerOrder).toEqual(removed.workerOrder);
  });

  it("keeps only the last 20 actions per worker", () => {
    let model = applyAll(createSwarmModel(PROJECT), scriptedRun().slice(0, 4));
    for (let index = 0; index < ACTION_HISTORY_LIMIT + 5; index += 1) {
      model = reduce(model, envelope(model.lastSeq + 1, { t: "worker.action", at: T0 + index, id: "w-spec", verb: "Edit", object: `f${String(index)}.ts` }));
    }
    const actions = model.workers["w-spec"]?.actions ?? [];
    expect(actions).toHaveLength(ACTION_HISTORY_LIMIT);
    expect(actions[actions.length - 1]?.object).toBe(`f${String(ACTION_HISTORY_LIMIT + 4)}.ts`);
  });

  it("a waiting.on is cleared when the worker's status moves off waiting", () => {
    const run = scriptedRun();
    const blocked = applyAll(createSwarmModel(PROJECT), run.slice(0, 15));
    expect(blocked.workers["w-build"]?.waitingOn?.on).toBe("w-spec");
    const resumed = reduce(blocked, envelope(16, { t: "worker.status", at: T0 + 7_000, id: "w-build", status: "working" }));
    expect(resumed.workers["w-build"]?.waitingOn).toBeNull();
  });
});

describe("reduce: board, questions, budget, context, phases", () => {
  it("tags a board post with the phase in effect when it was made", () => {
    let model = createSwarmModel(PROJECT);
    model = reduce(model, envelope(1, { t: "board.post", at: T0, post: { seq: 1, from: "coordinator", to: [], body: "brief", kind: "brief" } }));
    model = reduce(model, envelope(2, { t: "phase.completed", at: T0, phase: "discovery" }));
    model = reduce(model, envelope(3, { t: "board.post", at: T0, post: { seq: 2, from: "coordinator", to: [], body: "next", kind: "brief" } }));
    expect(model.board.map((entry) => entry.phase)).toEqual(["discovery", "spec"]);
  });

  it("an answer resolves the questions pending when it lands", () => {
    const run = scriptedRun();
    let model = applyAll(createSwarmModel(PROJECT), run.slice(0, 14));
    expect(model.questions).toHaveLength(1);
    model = reduce(model, envelope(15, { t: "board.post", at: T0 + 5_300, post: { seq: 2, from: "owner", to: ["coordinator"], body: "Postgres.", kind: "answer" } }));
    expect(model.questions).toHaveLength(0);
  });

  it("a repeated question.pending with the same id is not added twice", () => {
    const run = scriptedRun();
    const model = applyAll(createSwarmModel(PROJECT), run.slice(0, 14));
    const again = reduce(model, envelope(15, { t: "question.pending", at: T0, questionId: "q-1", text: "same" }));
    expect(again.questions).toHaveLength(1);
  });

  it("a budget limit of 0 means no limit, stored as null", () => {
    const model = reduce(createSwarmModel(PROJECT), envelope(1, { t: "budget.updated", at: T0, usedUsd: 3, limitUsd: 0, tokens: 1 }));
    expect(model.budget?.limitUsd).toBeNull();
    expect(model.budget?.usedUsd).toBe(3);
  });

  it("clamps context fill to 0..1", () => {
    const high = reduce(createSwarmModel(PROJECT), envelope(1, { t: "context.updated", at: T0, fill: 4, items: [] }));
    const low = reduce(createSwarmModel(PROJECT), envelope(1, { t: "context.updated", at: T0, fill: -2, items: [] }));
    expect(high.context?.fill).toBe(1);
    expect(low.context?.fill).toBe(0);
  });

  it("keeps the first completion time for a phase that completes twice", () => {
    let model = reduce(createSwarmModel(PROJECT), envelope(1, { t: "phase.completed", at: T0, phase: "spec" }));
    const first = model;
    model = reduce(model, envelope(2, { t: "phase.completed", at: T0 + 500, phase: "spec" }));
    expect(model.phasesDone.spec).toBe(T0);
    expect(model.lastPhaseAt).toBe(first.lastPhaseAt);
  });

  it("a pipeline phase is reported as the first one not yet complete", () => {
    const model = applyAll(createSwarmModel(PROJECT), scriptedRun().slice(0, 16));
    expect(model.phasesDone.discovery).toBeDefined();
    expect(model.phasesDone.spec).toBeUndefined();
  });
});

describe("reduce: immutability", () => {
  it("never mutates the model or the envelope it is given (deep-frozen inputs)", () => {
    const run = scriptedRun().map((item) => deepFreeze(item));
    const start = deepFreeze(createSwarmModel(PROJECT));
    const before = JSON.stringify(start);
    let model: SwarmModel = start;
    for (const item of run) {
      const before = model;
      model = reduce(model, item);
      expect(before === model || model.lastSeq > before.lastSeq || model.pending.length > before.pending.length).toBe(true);
    }
    expect(JSON.stringify(start)).toBe(before);
    expect(model.lastSeq).toBe(run.length);
  });

  it("a frozen model with a gap buffers without touching the frozen input", () => {
    const frozen = deepFreeze(applyAll(createSwarmModel(PROJECT), scriptedRun().slice(0, 2)));
    const next = reduce(frozen, deepFreeze(envelope(9, { t: "phase.completed", at: T0, phase: "spec" })));
    expect(next.pending).toHaveLength(1);
    expect(frozen.pending).toHaveLength(0);
  });
});
