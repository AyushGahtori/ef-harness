// covers: AREA-SWARM — context.fill reads one row; swarm.events.since pages stay under the frame budget (BUG-040)
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHANNEL0_MAX_FRAME_BYTES } from "@ef-harness/ipc";
import { bindSwarmEvents, openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import { handleSwarmMethod, swarmEventsSince } from "../../src/swarm/index.js";
import { tempRoot, type TempRoot } from "./support.js";

const PROJECT = "SwarmContextFillTest";
const PAGE_BUDGET = Math.floor(0.75 * CHANNEL0_MAX_FRAME_BYTES);

let root: TempRoot;
let stateDb: ProjectStateDb | null = null;

beforeEach(() => {
  root = tempRoot("swarm-context-fill-");
});

afterEach(() => {
  if (stateDb && !stateDb.isClosed()) stateDb.close();
  stateDb = null;
  root.cleanup();
});

function ctxFor(db: ProjectStateDb | null) {
  return { resolveStateDb: (projectId: string) => (projectId === PROJECT ? db : null) };
}

/** Appends one event row exactly as the emitter would store it: the bare SwarmEvent as JSON in payload_json. */
function append(db: ProjectStateDb, event: Record<string, unknown>): number {
  return bindSwarmEvents(db).appendNext({
    projectId: PROJECT,
    t: String(event.t),
    at: Number(event.at),
    payloadJson: JSON.stringify(event),
    appendedAt: Number(event.at),
  });
}

/** A context.updated whose items carry long titles, so the row is big on disk and on the wire. */
function bigContextUpdated(at: number, fill: number, items: number, titleChars: number): Record<string, unknown> {
  const title = "t".repeat(titleChars);
  const list = Array.from({ length: items }, (_, index) => ({
    id: `spec-${at}-${index}.md`,
    kind: "spec",
    title,
    tokens: 10,
    updatedAt: at,
  }));
  return { t: "context.updated", at, fill, items: list };
}

describe("context.fill (BUG-040)", () => {
  it("returns the latest fill as a whole percent in under 1 KB, even with 3,000 large events in the log", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    for (let index = 1; index <= 3_000; index += 1) {
      const fill = index === 3_000 ? 0.42 : 0.1;
      const event =
        index % 2 === 0
          ? bigContextUpdated(index, fill, 2, 1_500)
          : { t: "board.post", at: index, post: { id: `p${index}`, body: "x".repeat(1_500) } };
      append(stateDb, event as Record<string, unknown>);
    }

    const reply = handleSwarmMethod("context.fill", { projectId: PROJECT }, ctxFor(stateDb));

    expect(reply.handled).toBe(true);
    if (!reply.handled) return;
    expect(reply.result).toMatchObject({ percent: 42 });
    expect(Buffer.byteLength(JSON.stringify(reply.result))).toBeLessThan(1024);
  });

  it("returns percent null when the project has no context.updated yet", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    append(stateDb, { t: "board.post", at: 1, post: { id: "p1", body: "hi" } });

    const reply = handleSwarmMethod("context.fill", { projectId: PROJECT }, ctxFor(stateDb));

    expect(reply).toEqual({ handled: true, result: { percent: null, updatedAt: null } });
  });

  it("returns percent null for a project that is not open instead of failing", () => {
    const reply = handleSwarmMethod("context.fill", { projectId: PROJECT }, ctxFor(null));
    expect(reply).toEqual({ handled: true, result: { percent: null, updatedAt: null } });
  });
});

describe("swarm.events.since page byte budget (BUG-040)", () => {
  it("keeps every page under 0.75 of the frame budget across three events that do not fit one page together", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    // Each event is about 1.8 MB encoded, so three of them are well over one page's budget.
    for (let index = 1; index <= 3; index += 1) append(stateDb, bigContextUpdated(index, 0.5, 400, 4_000));

    const seen: number[] = [];
    let cursor = 0;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = swarmEventsSince({ projectId: PROJECT, afterSeq: cursor, limit: 500 }, ctxFor(stateDb));
      const bytes = Buffer.byteLength(JSON.stringify(page.events));
      expect(bytes).toBeLessThanOrEqual(PAGE_BUDGET);
      seen.push(...page.events.map((event) => event.seq));
      cursor = page.nextAfterSeq;
      if (!page.hasMore) break;
    }

    expect(seen).toEqual([1, 2, 3]);
  });

  it("sends a single event larger than the whole budget as a truncated stand-in, and the cursor moves past it", () => {
    stateDb = openProjectStateDb({ projectId: PROJECT, rootDir: root.rootDir });
    // 1,000 items of about 4.4 KB each: one event on its own is over the 3 MB page budget.
    append(stateDb, bigContextUpdated(1, 0.9, 1_000, 4_000));
    append(stateDb, { t: "budget.updated", at: 2, usedUsd: 0, limitUsd: 1, tokens: 0 });

    // A one-row page: the giant event is the whole page, and the cursor must still move past it.
    const first = swarmEventsSince({ projectId: PROJECT, afterSeq: 0, limit: 1 }, ctxFor(stateDb));

    expect(first.events).toHaveLength(1);
    expect(first.events[0]?.seq).toBe(1);
    expect(first.events[0]?.event).toMatchObject({ t: "context.updated", truncated: true });
    expect(Number((first.events[0]?.event as { bytes?: unknown }).bytes)).toBeGreaterThan(PAGE_BUDGET);
    expect(first).toMatchObject({ nextAfterSeq: 1, hasMore: true, skipped: [] });

    const second = swarmEventsSince({ projectId: PROJECT, afterSeq: first.nextAfterSeq, limit: 500 }, ctxFor(stateDb));
    expect(second.events.map((event) => event.seq)).toEqual([2]);
    expect(second).toMatchObject({ nextAfterSeq: 2, hasMore: false, skipped: [] });
  });
});
