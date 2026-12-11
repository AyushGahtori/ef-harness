// covers: AREA-SWARM — a restart loads a saved state and replays only the events after it
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindSwarmEvents, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import {
  SwarmEventEmitter,
  hueSlotFor,
  initialSwarmRunState,
  SWARM_SNAPSHOT_EVERY,
  type SwarmRunState,
  type SwarmSnapshot,
  type SwarmSnapshotStore,
} from "../../src/swarm/index.js";
import { tempRoot, type TempRoot } from "./support.js";

const PROJECT = "SwarmSnapshotTest";

let root: TempRoot;
let db: ProjectStateDb;
let logs: string[];

beforeEach(() => {
  root = tempRoot("swarm-snapshot-");
  db = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
  logs = [];
});
afterEach(() => {
  if (!db.isClosed()) db.close();
  root.cleanup();
});

/** A store held in memory, so a test can read, replace or break what was saved. */
function memoryStore(): SwarmSnapshotStore & { saved: SwarmSnapshot[]; file: unknown } {
  const store = {
    saved: [] as SwarmSnapshot[],
    file: null as unknown,
    load: () => store.file,
    save: (snapshot: SwarmSnapshot) => {
      store.saved.push(snapshot);
      store.file = JSON.parse(JSON.stringify(snapshot));
    },
  };
  return store;
}

function emitterFor(store?: SwarmSnapshotStore, state = initialSwarmRunState()): SwarmEventEmitter {
  return new SwarmEventEmitter({
    projectId: PROJECT,
    repo: bindSwarmEvents(db),
    state,
    now: () => 1_000,
    timers: { setTimeout: () => 0, clearTimeout: () => undefined },
    log: (_level, message) => logs.push(message),
    ...(store ? { snapshots: store } : {}),
  });
}

function spawned(id: string): SwarmEvent {
  return { t: "worker.spawned", at: 1, worker: { id, handle: `@${id}`, hueSlot: hueSlotFor(id), role: "builder", model: "sim-coder", threadId: null } };
}

/** A varied history: workers come, work, finish, leave; tasks complete; posts and phases land. */
function writeHistory(emitter: SwarmEventEmitter, workers: number): void {
  emitter.emit({ t: "swarm.started", at: 1, goal: { title: "g", summary: "s" } } as SwarmEvent);
  for (let i = 0; i < workers; i += 1) {
    const id = `build:t-${String(i).padStart(4, "0")}`;
    emitter.emit(spawned(id));
    emitter.emit({ t: "worker.status", at: 2, id, status: "working" });
    emitter.emit({ t: "waiting.on", at: 3, id, on: "user" });
    emitter.emit({ t: "worker.status", at: 4, id, status: "working" });
    emitter.emit({ t: "task.completed", at: 5, id, taskId: `t-${String(i)}`, summary: "done" });
    if (i % 3 === 0) emitter.emit({ t: "worker.removed", at: 6, id });
    else emitter.emit({ t: "worker.status", at: 6, id, status: "done" });
    if (i % 7 === 0) emitter.emit({ t: "phase.completed", at: 7, phase: "discovery" } as SwarmEvent);
  }
}

/** The comparable part of a state: everything replay rebuilds (observedTokens is the live mapper's own counter). */
function comparable(state: SwarmRunState): unknown {
  return {
    started: state.started,
    workers: [...state.workers].sort(([a], [b]) => a.localeCompare(b)),
    threads: [...state.threads],
    phases: [...state.phasesCompleted].sort(),
    context: [...state.contextItems],
    questions: [...state.questionIds].sort(),
    assigned: [...state.assignedTaskIds].sort(),
    completed: [...state.completedTaskIds].sort(),
    open: [...state.openRequests],
    posts: state.boardPosts,
    budget: state.budget,
    readiness: state.readiness,
  };
}

describe("swarm state snapshot", () => {
  it("a state restored from a snapshot plus the tail equals a full replay", () => {
    const store = memoryStore();
    const writer = emitterFor(store);
    writeHistory(writer, 120); // well over SWARM_SNAPSHOT_EVERY events
    expect(store.saved.length).toBeGreaterThan(0);
    // Events after the last snapshot: the restart has to replay these on top of it.
    writeHistory(emitterFor(store, writer.state), 3);

    const full = emitterFor();
    const fullReplay = full.rehydrate();
    const quick = emitterFor(store);
    const quickReplay = quick.rehydrate();

    expect(comparable(quick.state)).toEqual(comparable(full.state));
    expect(fullReplay.snapshotSeq).toBe(0);
    expect(quickReplay.snapshotSeq).toBeGreaterThan(0);
    expect(quickReplay.applied).toBeLessThan(fullReplay.applied);
    expect(quickReplay.applied + quickReplay.snapshotSeq).toBe(fullReplay.applied);
    expect(quickReplay.latestSeq).toBe(fullReplay.latestSeq);
  });

  it("replays at most the events since the snapshot, so opening a long log reads a bounded amount", () => {
    const store = memoryStore();
    writeHistory(emitterFor(store), 400);
    const total = bindSwarmEvents(db).maxSeq(PROJECT);
    const restart = emitterFor(store).rehydrate();
    expect(total).toBeGreaterThan(SWARM_SNAPSHOT_EVERY * 4);
    expect(restart.applied).toBeLessThan(SWARM_SNAPSHOT_EVERY + 1);
  });

  it("writes a snapshot on a clean shutdown, so the next start replays nothing", () => {
    const store = memoryStore();
    const writer = emitterFor(store);
    writeHistory(writer, 5);
    expect(store.saved).toHaveLength(0);
    writer.dispose();
    expect(store.saved).toHaveLength(1);
    const restart = emitterFor(store).rehydrate();
    expect(restart.applied).toBe(0);
    expect(restart.snapshotSeq).toBe(bindSwarmEvents(db).maxSeq(PROJECT));
  });

  it("ignores a snapshot that cannot be trusted and replays the whole log", () => {
    const store = memoryStore();
    const writer = emitterFor(store);
    writeHistory(writer, 150);
    writer.dispose();
    const good = store.file as SwarmSnapshot;
    const total = bindSwarmEvents(db).maxSeq(PROJECT);
    const cases: Record<string, unknown> = {
      "a corrupt file": "not json at all",
      "another version": { ...good, version: 99 },
      "another project": { ...good, projectId: "Other" },
      "a broken shape": { ...good, state: { ...good.state, workers: "nope" } },
      "a log that changed under it": { ...good, anchor: "0".repeat(40) },
      "a seq beyond the log": { ...good, seq: total + 50 },
    };
    for (const [name, file] of Object.entries(cases)) {
      store.file = file;
      logs.length = 0;
      const restart = emitterFor(store);
      const replay = restart.rehydrate();
      expect(replay.snapshotSeq, name).toBe(0);
      expect(replay.applied, name).toBeGreaterThan(0);
      expect(logs.includes("swarm.snapshot_ignored") || file === "not json at all", name).toBe(true);
    }
  });

  it("a failing save is logged and does not stop events", () => {
    const store: SwarmSnapshotStore = {
      load: () => null,
      save: () => {
        throw new Error("disk full");
      },
    };
    const emitter = emitterFor(store);
    writeHistory(emitter, 120);
    expect(bindSwarmEvents(db).maxSeq(PROJECT)).toBeGreaterThan(SWARM_SNAPSHOT_EVERY);
    expect(logs).toContain("swarm.snapshot_save_failed");
  });
});
