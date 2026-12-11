// covers: AREA-SWARM — swarm event emitter stores events in order with a cap
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindSwarmEvents, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { SwarmEventEmitter, SwarmHub, hueSlotFor, initialSwarmRunState } from "../../src/swarm/index.js";
import { fakeClock, tempRoot, type TempRoot } from "./support.js";

const PROJECT = "SwarmEmitterTest";

interface LogLine {
  readonly level: string;
  readonly message: string;
  readonly fields?: Record<string, unknown>;
}

let root: TempRoot;
let stateDb: ProjectStateDb | null = null;
let logs: LogLine[];

beforeEach(() => {
  root = tempRoot("swarm-emitter-");
  logs = [];
});

afterEach(() => {
  if (stateDb && !stateDb.isClosed()) stateDb.close();
  stateDb = null;
  root.cleanup();
});

function openDb(): ProjectStateDb {
  stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
  return stateDb;
}

function spawned(id: string, at = 1): SwarmEvent {
  return { t: "worker.spawned", at, worker: { id, handle: `@${id}`, hueSlot: hueSlotFor(id), role: "builder", model: "sim-coder", threadId: null } };
}

function emitterFor(db: ProjectStateDb, clock = fakeClock(1_000), state = initialSwarmRunState()) {
  return new SwarmEventEmitter({
    projectId: PROJECT,
    repo: bindSwarmEvents(db),
    state,
    now: clock.now,
    timers: clock.timers,
    actionIntervalMs: 250,
    log: (level, message, fields) => logs.push({ level, message, ...(fields ? { fields } : {}) }),
  });
}

function rowTypes(db: ProjectStateDb): string[] {
  return bindSwarmEvents(db).since(PROJECT, 0, 10_000).map((row) => row.t);
}

describe("SwarmEventEmitter against a real SQLite file", () => {
  it("persists events with contiguous seq and reports each one after the write", () => {
    const db = openDb();
    const published: number[] = [];
    const emitter = new SwarmEventEmitter({
      projectId: PROJECT,
      repo: bindSwarmEvents(db),
      state: initialSwarmRunState(),
      now: () => 1_000,
      onPersisted: (envelope) => published.push(envelope.seq),
    });

    const first = emitter.emit(spawned("build:t-001"));
    const second = emitter.emit({ t: "worker.status", at: 2, id: "build:t-001", status: "working" });

    expect([first?.seq, second?.seq]).toEqual([1, 2]);
    expect(published).toEqual([1, 2]);
    expect(bindSwarmEvents(db).maxSeq(PROJECT)).toBe(2);
  });

  it("rejects malformed events, unknown types and out-of-range values without writing, and never throws", () => {
    const db = openDb();
    const emitter = emitterFor(db);
    const malformed = [
      { t: "worker.status", at: 1, id: "x", status: "bogus" },
      { ...spawned("build:t-001"), worker: { ...(spawned("build:t-001") as { worker: object }).worker, hueSlot: 11 } },
      { t: "context.updated", at: 1, fill: 1.5, items: [] },
      { t: "future.event", at: 1 },
    ] as unknown as SwarmEvent[];

    for (const event of malformed) expect(emitter.emit(event)).toBeNull();

    expect(bindSwarmEvents(db).maxSeq(PROJECT)).toBe(0);
    expect(logs.filter((line) => line.message === "swarm.event_rejected")).toHaveLength(4);
  });

  it("drops events for a worker that was never spawned and refuses a second spawn of the same id", () => {
    const db = openDb();
    const emitter = emitterFor(db);

    expect(emitter.emit({ t: "worker.status", at: 1, id: "ghost", status: "working" })).toBeNull();
    expect(logs.some((line) => line.message === "swarm.dropped_for_unknown_worker")).toBe(true);

    expect(emitter.emit(spawned("build:t-001"))).not.toBeNull();
    expect(emitter.emit(spawned("build:t-001", 2))).toBeNull();
    expect(bindSwarmEvents(db).maxSeq(PROJECT)).toBe(1);
  });

  it("accepts more than ten workers, each keeping its own stable hue slot", () => {
    const db = openDb();
    const emitter = emitterFor(db);
    const ids = Array.from({ length: 12 }, (_, index) => `build:t-${String(index + 1).padStart(3, "0")}`);

    const envelopes = ids.map((id) => emitter.emit(spawned(id)));

    expect(envelopes.every((envelope) => envelope !== null)).toBe(true);
    expect(bindSwarmEvents(db).maxSeq(PROJECT)).toBe(12);
    for (const id of ids) {
      const worker = emitter.state.workers.get(id);
      expect(worker?.info.hueSlot).toBe(hueSlotFor(id));
      expect(worker?.info.hueSlot).toBeGreaterThanOrEqual(0);
      expect(worker?.info.hueSlot).toBeLessThanOrEqual(9);
    }
  });

  it("logs a write failure against a closed database, leaves run state untouched, and does not throw", () => {
    const db = openDb();
    const emitter = emitterFor(db);
    expect(emitter.emit(spawned("build:t-001"))).not.toBeNull();

    db.close();
    expect(() => emitter.emit(spawned("build:t-002"))).not.toThrow();

    expect(emitter.emit(spawned("build:t-002"))).toBeNull();
    expect(logs.some((line) => line.message === "swarm.persist_failed")).toBe(true);
    expect(emitter.state.workers.has("build:t-002")).toBe(false);
  });

  it("restart: a fresh emitter rehydrates from the table, keeps known workers, and continues seq from MAX", () => {
    const db = openDb();
    const before = emitterFor(db);
    before.emit(spawned("build:t-001"));
    before.emit({ t: "worker.status", at: 2, id: "build:t-001", status: "working" });
    db.close();

    const reopened = openDb();
    const after = emitterFor(reopened);
    const replay = after.rehydrate();

    expect(replay).toEqual({ applied: 2, skipped: 0, latestSeq: 2, snapshotSeq: 0 });
    expect(after.state.workers.has("build:t-001")).toBe(true);
    expect(after.emit({ t: "worker.status", at: 3, id: "build:t-001", status: "done" })?.seq).toBe(3);
  });

  it("rehydrate skips rows of a type this build does not know, logs them, and keeps going", () => {
    const db = openDb();
    const emitter = emitterFor(db);
    emitter.emit(spawned("build:t-001"));
    bindSwarmEvents(db).appendNext({ projectId: PROJECT, t: "future.event", at: 2, payloadJson: JSON.stringify({ t: "future.event", at: 2 }), appendedAt: 2 });
    emitter.emit({ t: "worker.status", at: 3, id: "build:t-001", status: "working" });

    const replay = emitterFor(db).rehydrate();

    expect(replay).toEqual({ applied: 2, skipped: 1, latestSeq: 3, snapshotSeq: 0 });
    expect(logs.some((line) => line.message === "swarm.replay_skipped")).toBe(true);
  });

  it("throttles worker actions and writes the pending action before the next state change", () => {
    const db = openDb();
    const clock = fakeClock(1_000);
    const emitter = emitterFor(db, clock);
    emitter.emit(spawned("build:t-001"));

    for (let i = 0; i < 10; i += 1) emitter.emitAction("build:t-001", "Edit", `f${i}.ts`, clock.now());
    expect(rowTypes(db)).toEqual(["worker.spawned", "worker.action"]);

    emitter.emit({ t: "worker.status", at: clock.now(), id: "build:t-001", status: "working" });

    const rows = bindSwarmEvents(db).since(PROJECT, 0, 100);
    expect(rows.map((row) => row.t)).toEqual(["worker.spawned", "worker.action", "worker.action", "worker.status"]);
    expect(JSON.parse(rows[2]!.payloadJson)).toMatchObject({ object: "f9.ts" });
  });

  it("SwarmHub: a database write failure in observeBus is logged and never reaches the caller", () => {
    const db = openDb();
    const published: unknown[] = [];
    const hub = new SwarmHub({
      resolveProject: () => ({ projectId: PROJECT, stateDb: db }),
      publish: (_type, payload) => published.push(payload),
      log: (level, message, fields) => logs.push({ level, message, ...(fields ? { fields } : {}) }),
      now: () => 1_000,
    });

    hub.observeBus([{ type: "spend.updated", payload: { active: { spentUsd: 1, capUsd: 5 } } }]);
    expect(published).toHaveLength(1);

    db.close();
    expect(() => hub.observeBus([{ type: "spend.updated", payload: { active: { spentUsd: 2, capUsd: 5 } } }])).not.toThrow();
    expect(logs.some((line) => line.message === "swarm.persist_failed")).toBe(true);
    hub.dispose();
  });
});
