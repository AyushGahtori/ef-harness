import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import type { Mood } from "../../../src/swarm/mood/moodEngine.js";
import type { GlowName } from "../../../src/swarm/reef/atlas/catalog.js";
import { deriveFrameInput, glowForMood } from "../../../src/swarm/reef/director/truth.js";
import { initialSwarmState, reduceSwarmState, type SwarmState } from "../../../src/swarm/store/swarmStore.js";
import { deepFreeze, envelope, PROJECT, scriptedRun, T0 } from "../fixtures.js";

const NOW = T0 + 10_000;

function liveState(events: readonly SwarmEvent[] = [], projectId: string = PROJECT): SwarmState {
  let state = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId, now: NOW });
  state = reduceSwarmState(state, { type: "sync", connection: "live", hydrating: false });
  if (events.length === 0) return state;
  return reduceSwarmState(state, {
    type: "events",
    origin: "live",
    items: events.map((event, index) => envelope(index + 1, event, projectId)),
  });
}

function stepLive(state: SwarmState, seq: number, event: SwarmEvent, projectId: string = PROJECT): SwarmState {
  return reduceSwarmState(state, {
    type: "events",
    origin: "live",
    items: [envelope(seq, event, projectId)],
  });
}

describe("glowForMood", () => {
  it("maps every mood to its bottle glow colour", () => {
    const expected: Readonly<Record<Mood, GlowName>> = {
      angry: "red",
      joyful: "gold",
      proud: "gold",
      happy: "gold",
      sleepy: "dim",
      sad: "blue",
      curious: "blue",
      worried: "blue",
      focused: "blue",
      neutral: "blue",
    };
    for (const [mood, glow] of Object.entries(expected) as [Mood, GlowName][]) {
      expect(glowForMood(mood)).toBe(glow);
    }
  });
});

describe("deriveFrameInput: hydration and eventCount", () => {
  it("hydrates with no cues and eventCount 0 when prev is null", () => {
    const next = liveState([
      { t: "phase.completed", at: T0, phase: "discovery" },
      { t: "budget.updated", at: T0 + 1, usedUsd: 1, limitUsd: 10, tokens: 100 },
    ]);
    const frame = deriveFrameInput(null, next);
    expect(frame.hydrate).toBe(true);
    expect(frame.cues).toEqual([]);
    expect(frame.eventCount).toBe(0);
    expect(frame.truth.hydrating).toBe(false);
    // The reset starts a 2.5 s mood hold and the joy window (4 s) has closed by NOW, so the state is not joyful.
    expect(frame.truth.mood).toBe(next.ui.mood.mood);
    expect(frame.truth.glow).toBe("blue");
  });

  it("hydrates and suppresses cues while next.ui.hydrating is true, counting applied events", () => {
    const prev = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId: PROJECT, now: NOW });
    const next = reduceSwarmState(prev, {
      type: "events",
      origin: "backfill",
      items: [
        envelope(1, { t: "phase.completed", at: T0, phase: "discovery" }),
        envelope(2, { t: "question.pending", at: T0 + 1, questionId: "q-1", text: "Which?" }),
      ],
    });
    const frame = deriveFrameInput(prev, next);
    expect(frame.hydrate).toBe(true);
    expect(frame.cues).toEqual([]);
    expect(frame.eventCount).toBe(2);
    expect(frame.truth.questionsPending).toBe(1);
  });

  it("hydrates and suppresses cues when projectId changes or lastSeq rewinds", () => {
    const prev = liveState([{ t: "phase.completed", at: T0, phase: "discovery" }], PROJECT);

    const switched = liveState([{ t: "phase.completed", at: T0, phase: "spec" }], "proj-other");
    const switchedFrame = deriveFrameInput(prev, switched);
    expect(switchedFrame.hydrate).toBe(true);
    expect(switchedFrame.cues).toEqual([]);

    const rewound = reduceSwarmState(prev, { type: "reset", projectId: PROJECT, now: NOW });
    const rewoundLive = reduceSwarmState(rewound, { type: "sync", connection: "live", hydrating: false });
    const rewoundFrame = deriveFrameInput(prev, rewoundLive);
    expect(rewoundFrame.hydrate).toBe(true);
    expect(rewoundFrame.cues).toEqual([]);
    expect(rewoundFrame.eventCount).toBe(0);
  });
});

describe("deriveFrameInput: TruthScene and TruthWorker fields", () => {
  it("projects live workers in workerOrder, defaults missing context/actions, and clamps openTasks", () => {
    const state = liveState([
      {
        t: "thread.upserted",
        at: T0,
        thread: { id: "th-1", title: "Auth gateway", phase: "build", status: "moving", description: "", done: 5, total: 3 },
      },
      {
        t: "worker.spawned",
        at: T0 + 1,
        worker: { id: "w-1", handle: "alpha", hueSlot: 2, role: "builder", model: "m", threadId: "th-1" },
      },
      {
        t: "worker.spawned",
        at: T0 + 2,
        worker: { id: "w-2", handle: "beta", hueSlot: 4, role: "tester", model: "m", threadId: null },
      },
      { t: "worker.status", at: T0 + 3, id: "w-1", status: "working" },
      { t: "waiting.on", at: T0 + 4, id: "w-1", on: "user", reason: "need key" },
      { t: "worker.removed", at: T0 + 5, id: "w-2" },
    ]);
    const selected = reduceSwarmState(state, { type: "select", workerId: "w-1" });
    const frame = deriveFrameInput(state, selected);

    expect(frame.hydrate).toBe(false);
    expect(frame.cues).toEqual([]);
    expect(frame.eventCount).toBe(0);
    expect(frame.truth.fill).toBe(0);
    expect(frame.truth.openTasks).toBe(0);
    expect(frame.truth.selectedWorkerId).toBe("w-1");
    expect(frame.truth.connection).toBe("live");
    expect(frame.truth.budgetLevel).toBe("ok");
    expect(frame.truth.budgetRatio).toBeNull();

    expect(frame.truth.workers).toEqual([
      {
        id: "w-1",
        handle: "alpha",
        hueSlot: 2,
        role: "builder",
        status: "waiting",
        statusAt: T0 + 3,
        actionVerb: null,
        actionObject: null,
        actionSeq: 0,
        taskTitle: "Auth gateway",
        waitingOn: "user",
        order: 0,
      },
    ]);
  });

  it("populates actionVerb, actionObject, actionSeq, fill, openTasks, and budget ratio", () => {
    const base = liveState([
      {
        t: "thread.upserted",
        at: T0,
        thread: { id: "th-1", title: "Spec", phase: "spec", status: "moving", description: "", done: 1, total: 4 },
      },
      {
        t: "worker.spawned",
        at: T0 + 1,
        worker: { id: "w-1", handle: "spec-1", hueSlot: 0, role: "spec", model: "m", threadId: null },
      },
      { t: "worker.action", at: T0 + 2, id: "w-1", verb: "Edit", object: "schema.ts" },
      { t: "context.updated", at: T0 + 3, fill: 0.65, items: [] },
      { t: "budget.updated", at: T0 + 4, usedUsd: 8.5, limitUsd: 10, tokens: 4_000 },
    ]);

    const frame = deriveFrameInput(null, base);
    expect(frame.truth.fill).toBe(0.65);
    expect(frame.truth.openTasks).toBe(3);
    expect(frame.truth.budgetLevel).toBe("amber");
    expect(frame.truth.budgetRatio).toBeCloseTo(0.85);
    expect(frame.truth.workers[0]).toMatchObject({
      actionVerb: "Edit",
      actionObject: "schema.ts",
      actionSeq: 3,
      taskTitle: "Spec",
      waitingOn: null,
    });
  });
});

describe("deriveFrameInput: Cues across all 7 kinds", () => {
  it("emits each cue kind with envelope seq only for items with seq > prev.model.lastSeq", () => {
    const run = scriptedRun();
    let current = liveState();
    const allCues = [];

    for (const item of run) {
      const next = reduceSwarmState(current, { type: "events", origin: "live", items: [item] });
      const frame = deriveFrameInput(current, next);
      expect(frame.hydrate).toBe(false);
      expect(frame.eventCount).toBe(1);
      for (const cue of frame.cues) {
        expect(cue.seq).toBeGreaterThan(current.model.lastSeq);
      }
      allCues.push(...frame.cues);
      current = next;
    }

    expect(allCues).toEqual([
      { kind: "action", workerId: "w-spec", verb: "Read", object: "state.sql", seq: 7 },
      { kind: "board", from: "coordinator", to: ["spec-writer"], postKind: "brief", seq: 8 },
      { kind: "request", workerId: "w-spec", topic: "database schema", seq: 9 },
      { kind: "handoff", workerId: "w-spec", requestId: "req-1", contextKind: "architecture", seq: 10 },
      { kind: "budget", seq: 12 },
      { kind: "question", seq: 13 },
      { kind: "waiting", workerId: "w-build", on: "w-spec", seq: 14 },
      { kind: "phaseDone", phase: "discovery", seq: 15 },
      { kind: "taskDone", workerId: "w-spec", seq: 16 },
      { kind: "taskFailed", workerId: "w-build", retrying: true, seq: 17 },
    ]);
  });

  it("produces no duplicate cues on tick or re-delivered seq and batches multi-event cues in seq order", () => {
    const prev = liveState([
      { t: "worker.spawned", at: T0, worker: { id: "w-1", handle: "one", hueSlot: 1, role: "builder", model: "m", threadId: null } },
    ]);
    const duplicate = stepLive(prev, 1, { t: "phase.completed", at: T0 + 1, phase: "discovery" });
    expect(deriveFrameInput(prev, duplicate).cues).toEqual([]);
    expect(deriveFrameInput(prev, duplicate).eventCount).toBe(0);

    const ticked = reduceSwarmState(prev, { type: "tick", now: NOW + 60_000 });
    expect(deriveFrameInput(prev, ticked).cues).toEqual([]);
    expect(deriveFrameInput(prev, ticked).eventCount).toBe(0);

    const batch = reduceSwarmState(prev, {
      type: "events",
      origin: "live",
      items: [
        envelope(2, { t: "worker.action", at: T0 + 2, id: "w-1", verb: "Run", object: "vitest" }),
        envelope(3, { t: "task.completed", at: T0 + 3, id: "w-1", taskId: "t-1", summary: "ok" }),
      ],
    });
    const batchFrame = deriveFrameInput(prev, batch);
    expect(batchFrame.eventCount).toBe(2);
    expect(batchFrame.cues).toEqual([
      { kind: "action", workerId: "w-1", verb: "Run", object: "vitest", seq: 2 },
      { kind: "taskDone", workerId: "w-1", seq: 3 },
    ]);
  });
});

describe("deriveFrameInput: purity", () => {
  it("never mutates deep-frozen prev or next states", () => {
    const prev = deepFreeze(
      liveState([
        { t: "worker.spawned", at: T0, worker: { id: "w-1", handle: "one", hueSlot: 0, role: "builder", model: "m", threadId: null } },
      ]),
    );
    const next = deepFreeze(
      stepLive(prev, 2, {
        t: "board.post",
        at: T0 + 5,
        post: { seq: 1, from: "coordinator", to: ["one"], body: "go", kind: "brief" },
      }),
    );

    const prevJson = JSON.stringify(prev);
    const nextJson = JSON.stringify(next);
    const frame = deriveFrameInput(prev, next);

    expect(frame.cues).toEqual([{ kind: "board", from: "coordinator", to: ["one"], postKind: "brief", seq: 2 }]);
    expect(JSON.stringify(prev)).toBe(prevJson);
    expect(JSON.stringify(next)).toBe(nextJson);
  });
});
