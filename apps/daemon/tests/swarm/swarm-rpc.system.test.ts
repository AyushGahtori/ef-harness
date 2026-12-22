// covers: AREA-SWARM — swarm rpc answers the history and live queries
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindSwarmEvents, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { SwarmEventEmitter, SwarmHub, handleSwarmMethod, hueSlotFor, initialSwarmRunState, swarmEventsSince } from "../../src/swarm/index.js";
import { tempRoot, type TempRoot } from "./support.js";

const PROJECT = "SwarmRpcTest";

let root: TempRoot;
let stateDb: ProjectStateDb | null = null;

beforeEach(() => {
  root = tempRoot("swarm-rpc-");
});

afterEach(() => {
  if (stateDb && !stateDb.isClosed()) stateDb.close();
  stateDb = null;
  root.cleanup();
});

function seedSpawns(db: ProjectStateDb, count: number): void {
  const emitter = new SwarmEventEmitter({ projectId: PROJECT, repo: bindSwarmEvents(db), state: initialSwarmRunState(), now: () => 1_000 });
  for (let index = 1; index <= count; index += 1) {
    const id = `build:t-${String(index).padStart(3, "0")}`;
    const event: SwarmEvent = { t: "worker.spawned", at: index, worker: { id, handle: `@${id}`, hueSlot: hueSlotFor(id), role: "builder", model: "m", threadId: null } };
    emitter.emit(event);
  }
}

function ctxFor(db: ProjectStateDb | null) {
  return { resolveStateDb: (projectId: string) => (projectId === PROJECT ? db : null) };
}

describe("swarm.events.since (RPC over the real swarm_events table)", () => {
  it("pages in ascending seq with hasMore, nextAfterSeq and latestSeq, and covers every row exactly once", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    seedSpawns(stateDb, 7);

    const first = swarmEventsSince({ projectId: PROJECT, afterSeq: 0, limit: 3 }, ctxFor(stateDb));
    const second = swarmEventsSince({ projectId: PROJECT, afterSeq: first.nextAfterSeq, limit: 3 }, ctxFor(stateDb));
    const third = swarmEventsSince({ projectId: PROJECT, afterSeq: second.nextAfterSeq, limit: 3 }, ctxFor(stateDb));

    expect(first.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(first).toMatchObject({ hasMore: true, nextAfterSeq: 3, latestSeq: 7, skipped: [] });
    expect(second.events.map((event) => event.seq)).toEqual([4, 5, 6]);
    expect(second.hasMore).toBe(true);
    expect(third.events.map((event) => event.seq)).toEqual([7]);
    expect(third).toMatchObject({ hasMore: false, nextAfterSeq: 7 });
  });

  it("returns an empty page past the end, with the cursor unchanged", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    seedSpawns(stateDb, 2);

    const page = swarmEventsSince({ projectId: PROJECT, afterSeq: 2, limit: 5 }, ctxFor(stateDb));

    expect(page).toMatchObject({ events: [], hasMore: false, nextAfterSeq: 2, latestSeq: 2 });
  });

  it("skips rows of an unknown type, reports them, and still advances the cursor past them", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    seedSpawns(stateDb, 2);
    bindSwarmEvents(stateDb).appendNext({ projectId: PROJECT, t: "future.event", at: 9, payloadJson: JSON.stringify({ t: "future.event", at: 9 }), appendedAt: 9 });
    seedSpawns(stateDb, 0);

    const page = swarmEventsSince({ projectId: PROJECT, afterSeq: 1, limit: 5 }, ctxFor(stateDb));

    expect(page.events.map((event) => event.seq)).toEqual([2]);
    expect(page.skipped).toEqual([{ seq: 3, t: "future.event", reason: "unknown" }]);
    expect(page.nextAfterSeq).toBe(3);
  });

  it("refuses a project that is not open", () => {
    expect(() => swarmEventsSince({ projectId: PROJECT, afterSeq: 0, limit: 5 }, ctxFor(null))).toThrow(/project is not open/);
  });

  it("rejects invalid paging parameters instead of returning a partial page", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    expect(() => swarmEventsSince({ projectId: PROJECT, afterSeq: 0, limit: 0 }, ctxFor(stateDb))).toThrow(/swarm\.events\.since/);
    expect(() => swarmEventsSince({ projectId: PROJECT, afterSeq: -1, limit: 5 }, ctxFor(stateDb))).toThrow(/swarm\.events\.since/);
    expect(() => swarmEventsSince({ projectId: PROJECT, afterSeq: 0, limit: 501 }, ctxFor(stateDb))).toThrow(/swarm\.events\.since/);
  });

  it("dispatches only swarm.events.since and reads params from either the record or record.params", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    seedSpawns(stateDb, 1);

    expect(handleSwarmMethod("project.list", {}, ctxFor(stateDb))).toEqual({ handled: false });

    const direct = handleSwarmMethod("swarm.events.since", { projectId: PROJECT, afterSeq: 0, limit: 5 }, ctxFor(stateDb));
    const wrapped = handleSwarmMethod("swarm.events.since", { params: { projectId: PROJECT, afterSeq: 0, limit: 5 } }, ctxFor(stateDb));
    expect(direct).toMatchObject({ handled: true, result: { latestSeq: 1 } });
    expect(wrapped).toEqual(direct);
  });

  it("the daemon hub also reads an open project that is not in front", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    const hub = new SwarmHub({
      resolveProject: () => null,
      openStateDb: (projectId) => (projectId === PROJECT ? (stateDb as ProjectStateDb) : null),
      publish: () => undefined,
    });
    expect(hub.rpcContext().resolveStateDb(PROJECT)).toBe(stateDb);
    expect(hub.rpcContext().resolveStateDb("SomeOtherProject")).toBeNull();
    hub.dispose();
  });

  it("the daemon hub resolves only the active (open) project", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    const hub = new SwarmHub({ resolveProject: () => ({ projectId: PROJECT, stateDb: stateDb as ProjectStateDb }), publish: () => undefined });
    const rpc = hub.rpcContext();

    expect(rpc.resolveStateDb(PROJECT)).toBe(stateDb);
    expect(rpc.resolveStateDb("SomeOtherProject")).toBeNull();
    hub.dispose();
  });
});
