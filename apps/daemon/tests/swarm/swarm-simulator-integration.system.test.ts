// covers: AREA-SWARM — swarm simulator integration drives the swarm view end to end
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bindSwarmEvents, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import { SwarmHub, hueSlotFor, swarmEventsSince, toolCallToAction } from "../../src/swarm/index.js";
import { SWARM_DEV_SIMULATOR_ENV, SwarmSimulatorDisabledError, createSimClock, runSwarmSimulation } from "../../src/swarm/dev/swarm-simulator.js";
import { tempRoot, type TempRoot } from "./support.js";

/**
 * End to end through a real SQLite file: the dev simulator feeds the same SwarmHub entry points the daemon
 * uses (observeBus, observeToolCall), which emit through SwarmEventEmitter into swarm_events.
 */
const PROJECT = "SwarmSimIntegration";
const SEED = 7;
const TASKS = 4;
const SIM_OPTS = { taskCount: TASKS, toolCallsPerTask: 8 } as const;
const TOOL_CYCLE = ["read_file", "grep", "str_replace", "harness.run", "notes.update"] as const;

let root: TempRoot;
let db: ProjectStateDb | null = null;

beforeEach(() => {
  root = tempRoot("swarm-sim-");
});

afterEach(() => {
  if (db && !db.isClosed()) db.close();
  db = null;
  root.cleanup();
});

interface Published {
  readonly type: string;
  readonly payload: { readonly projectId: string; readonly seq: number; readonly event: { readonly t: string; readonly [key: string]: unknown } };
}

function hubFor(stateDb: () => ProjectStateDb, clock: ReturnType<typeof createSimClock>, published: Published[]): SwarmHub {
  return new SwarmHub({
    resolveProject: () => ({
      projectId: PROJECT,
      stateDb: stateDb(),
      readOnly: false,
      projectName: "Reading List",
      purpose: () => "A tracker for the books I mean to read",
    }),
    publish: (type, payload) => published.push({ type, payload: payload as Published["payload"] }),
    now: clock.now,
    actionIntervalMs: 250,
  });
}

describe("swarm simulator into a real SQLite file", () => {
  it("writes an ordered, contiguous log, idempotent re-append is a no-op, and since() paging covers every row", () => {
    db = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    const clock = createSimClock(1_000_000);
    const published: Published[] = [];
    const hub = hubFor(() => db as ProjectStateDb, clock, published);

    const result = runSwarmSimulation({
      hub,
      project: { projectId: PROJECT, stateDb: db },
      clock,
      seed: SEED,
      env: { [SWARM_DEV_SIMULATOR_ENV]: "1" },
      ...SIM_OPTS,
    });
    hub.flushPending();
    const repo = bindSwarmEvents(db);
    const rows = repo.since(PROJECT, 0, 100_000);
    const seqs = rows.map((row) => row.seq);

    // Ordering: seq is contiguous from 1, and live publishes arrive in that same order.
    expect(result).toMatchObject({ tasks: TASKS, clockRewinds: 1 });
    expect(seqs).toEqual(rows.map((_, index) => index + 1));
    expect(published.map((item) => item.payload.seq)).toEqual(seqs);
    expect(rows[0]?.t).toBe("swarm.started");

    // Edge: the wall clock moved backwards once, so `at` is not monotonic, but seq still orders the log.
    const ats = rows.map((row) => row.at);
    expect(ats.some((at, index) => index > 0 && at < (ats[index - 1] ?? 0))).toBe(true);

    // Domain checks against the scripted run.
    const count = (t: string) => rows.filter((row) => row.t === t).length;
    expect(count("question.pending")).toBe(1);
    expect(count("task.failed")).toBe(result.retries + result.hardFailures);
    expect(count("task.completed")).toBe(TASKS - result.hardFailures);
    const builderSpawns = rows.filter((row) => row.t === "worker.spawned" && row.payloadJson.includes('"id":"build:'));
    expect(builderSpawns).toHaveLength(TASKS);
    expect(count("budget.updated")).toBeGreaterThanOrEqual(4);

    // Stable hue: every spawn of a worker carries the slot derived from its id.
    for (const row of rows.filter((item) => item.t === "worker.spawned")) {
      const payload = JSON.parse(row.payloadJson) as { worker: { id: string; hueSlot: number } };
      expect(payload.worker.hueSlot).toBe(hueSlotFor(payload.worker.id));
    }

    // Throttle: bursts of tool calls were coalesced, so there are fewer actions than calls.
    expect(count("worker.action")).toBeLessThan(result.toolCalls);

    // Trailing flush: an accepted task's final action (the verification) is the last one persisted for that builder.
    const lastActionFor = (id: string) => rows.filter((row) => row.t === "worker.action" && row.payloadJson.includes(`"id":"${id}"`)).at(-1);
    const acceptedIds = rows
      .filter((row) => row.t === "task.completed")
      .map((row) => (JSON.parse(row.payloadJson) as { id: string }).id);
    expect(acceptedIds.length).toBeGreaterThan(0);
    for (const id of acceptedIds) {
      expect(JSON.parse(lastActionFor(id)?.payloadJson ?? "{}")).toMatchObject({ verb: "Test", object: "verification passed" });
    }

    // Idempotent re-append: writing an existing seq again changes nothing, with the old or a new payload.
    const last = rows.at(-1);
    if (!last) throw new Error("expected rows");
    expect(repo.appendAt({ projectId: PROJECT, seq: last.seq, t: last.t, at: last.at, payloadJson: last.payloadJson, appendedAt: last.appendedAt + 1 })).toBe(false);
    expect(repo.appendAt({ projectId: PROJECT, seq: last.seq, t: "budget.updated", at: 0, payloadJson: "{}", appendedAt: 0 })).toBe(false);
    expect(repo.get(PROJECT, last.seq)?.payloadJson).toBe(last.payloadJson);
    expect(repo.since(PROJECT, 0, 100_000)).toHaveLength(rows.length);

    // since() paging through the RPC covers every row once, in order.
    const ctx = { resolveStateDb: () => db };
    const paged: number[] = [];
    let cursor = 0;
    let pages = 0;
    for (;;) {
      const page = swarmEventsSince({ projectId: PROJECT, afterSeq: cursor, limit: 7 }, ctx);
      pages += 1;
      paged.push(...page.events.map((event) => event.seq));
      cursor = page.nextAfterSeq;
      if (!page.hasMore) break;
    }
    expect(paged).toEqual(seqs);
    expect(pages).toBe(Math.ceil(rows.length / 7));
    hub.dispose();
  });

  it("restart: after reopen, the seq continues from MAX(seq) and the run state is rebuilt from the table", () => {
    db = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    const clock = createSimClock(2_000_000);
    const firstPublished: Published[] = [];
    const first = hubFor(() => db as ProjectStateDb, clock, firstPublished);
    runSwarmSimulation({
      hub: first,
      project: { projectId: PROJECT, stateDb: db },
      clock,
      seed: SEED,
      env: { [SWARM_DEV_SIMULATOR_ENV]: "1" },
      taskCount: 3,
      toolCallsPerTask: 4,
    });
    first.flushPending();
    const lastBefore = bindSwarmEvents(db).maxSeq(PROJECT);
    const workersBefore = first.emitterFor({ projectId: PROJECT, stateDb: db }).state.workers.size;
    first.dispose();
    db.close();

    db = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    const restartedPublished: Published[] = [];
    const second = hubFor(() => db as ProjectStateDb, clock, restartedPublished);
    second.observeBus([{ type: "spend.updated", payload: { active: { kind: "api", spentUsd: 9, capUsd: 10 }, breakdown: [] } }]);

    const continued = restartedPublished.at(-1);
    expect(continued?.payload.seq).toBe(lastBefore + 1);
    expect(continued?.payload.event.t).toBe("budget.updated");
    expect(second.emitterFor({ projectId: PROJECT, stateDb: db }).state.workers.size).toBe(workersBefore);
    expect(bindSwarmEvents(db).maxSeq(PROJECT)).toBe(lastBefore + 1);
    second.dispose();
  });

  it("the simulator refuses to run without the explicit dev flag, and writes nothing", () => {
    db = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    const clock = createSimClock(3_000_000);
    const hub = hubFor(() => db as ProjectStateDb, clock, []);

    for (const env of [{}, { [SWARM_DEV_SIMULATOR_ENV]: "0" }, { [SWARM_DEV_SIMULATOR_ENV]: "true" }]) {
      expect(() => runSwarmSimulation({ hub, project: { projectId: PROJECT, stateDb: db as ProjectStateDb }, clock, seed: SEED, env })).toThrow(SwarmSimulatorDisabledError);
    }
    expect(bindSwarmEvents(db).maxSeq(PROJECT)).toBe(0);
    hub.dispose();
  });

  it("the simulator's tool-call names map to the same verbs the daemon uses", () => {
    expect(TOOL_CYCLE.map((name) => toolCallToAction(name, {}).verb)).toEqual(["Read", "Search", "Edit", "Test", "Plan"]);
  });
});
