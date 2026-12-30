// covers: AREA-DB — swarm_events migration (state v8)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { bindSwarmEvents, SwarmEventInputError } from "../../src/swarm-events/index.js";
import { openProjectStateDb } from "../../src/state-db/index.js";
import { productionMigrations } from "../../src/migrations/production.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function tempRoot(): string {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-swarm-events-"));
  dirs.push(rootDir);
  return rootDir;
}

function draft(projectId: string, n: number, extra: Partial<{ t: string; at: number }> = {}) {
  return {
    projectId,
    t: extra.t ?? "worker.action",
    at: extra.at ?? 1_000 + n,
    payloadJson: JSON.stringify({ t: extra.t ?? "worker.action", at: extra.at ?? 1_000 + n, n }),
    appendedAt: 2_000 + n,
  };
}

describe("swarm_events migration (state v8)", () => {
  it("is registered after the last state migration and creates the append-only table", () => {
    const stateVersions = productionMigrations.filter((m) => m.targetDb === "state").map((m) => m.version);
    expect(Math.max(...stateVersions)).toBe(10);

    const rootDir = tempRoot();
    const stateDb = openProjectStateDb({ projectId: "SwarmMigration", rootDir });
    try {
      expect(stateDb.getUserVersion()).toBe(10);
      const table = stateDb.writer.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'swarm_events'");
      expect(table).toBeDefined();
      const triggers = stateDb.writer.all(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'swarm_events_no_%' ORDER BY name",
      ) as Array<{ name: string }>;
      expect(triggers.map((row) => row.name)).toEqual(["swarm_events_no_delete", "swarm_events_no_update"]);
    } finally {
      stateDb.close();
    }
  });
});

describe("SwarmEventsRepo", () => {
  it("assigns contiguous seq values, pages with since(), and reports max seq", () => {
    const rootDir = tempRoot();
    const stateDb = openProjectStateDb({ projectId: "SwarmPaging", rootDir });
    try {
      const repo = bindSwarmEvents(stateDb);
      expect(repo.maxSeq("P1")).toBe(0);
      const seqs: number[] = [];
      for (let n = 1; n <= 10; n += 1) seqs.push(repo.appendNext(draft("P1", n)));
      expect(seqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(repo.maxSeq("P1")).toBe(10);

      // Page through with limit 4 from cursor 0. Every row must appear exactly once, in order.
      const paged: number[] = [];
      let cursor = 0;
      for (;;) {
        const page = repo.since("P1", cursor, 4);
        if (page.length === 0) break;
        for (const row of page) paged.push(row.seq);
        cursor = page[page.length - 1]!.seq;
      }
      expect(paged).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(repo.since("P1", 10, 4)).toEqual([]);
      expect(repo.since("P1", 8, 50).map((row) => row.seq)).toEqual([9, 10]);
    } finally {
      stateDb.close();
    }
  });

  it("keeps each project's sequence independent (project_id, seq)", () => {
    const rootDir = tempRoot();
    const stateDb = openProjectStateDb({ projectId: "SwarmMulti", rootDir });
    try {
      const repo = bindSwarmEvents(stateDb);
      expect(repo.appendNext(draft("A", 1))).toBe(1);
      expect(repo.appendNext(draft("A", 2))).toBe(2);
      expect(repo.appendNext(draft("B", 1))).toBe(1);
      expect(repo.maxSeq("A")).toBe(2);
      expect(repo.maxSeq("B")).toBe(1);
      expect(repo.since("B", 0, 10).map((row) => row.projectId)).toEqual(["B"]);
    } finally {
      stateDb.close();
    }
  });

  it("re-appending an existing (project, seq) is a no-op and never rewrites the row", () => {
    const rootDir = tempRoot();
    const stateDb = openProjectStateDb({ projectId: "SwarmIdem", rootDir });
    try {
      const repo = bindSwarmEvents(stateDb);
      expect(repo.appendAt({ ...draft("P1", 1), seq: 1 })).toBe(true);
      const before = repo.get("P1", 1);
      expect(before).not.toBeNull();
      // Same seq, different payload: still a no-op. The original row is kept.
      expect(
        repo.appendAt({ ...draft("P1", 99), seq: 1, payloadJson: '{"t":"worker.action","at":1,"n":"other"}' }),
      ).toBe(false);
      expect(repo.get("P1", 1)).toEqual(before);
      expect(repo.since("P1", 0, 10)).toHaveLength(1);
    } finally {
      stateDb.close();
    }
  });

  it("refuses UPDATE and DELETE on the log (append-only triggers)", () => {
    const rootDir = tempRoot();
    const stateDb = openProjectStateDb({ projectId: "SwarmAppendOnly", rootDir });
    try {
      const repo = bindSwarmEvents(stateDb);
      repo.appendNext(draft("P1", 1));
      expect(() => stateDb.writer.run("UPDATE swarm_events SET payload_json = '{}' WHERE project_id = 'P1'")).toThrow(
        /append-only/,
      );
      expect(() => stateDb.writer.run("DELETE FROM swarm_events WHERE project_id = 'P1'")).toThrow(/append-only/);
      expect(repo.since("P1", 0, 10)).toHaveLength(1);
    } finally {
      stateDb.close();
    }
  });

  it("rejects payloads that are not valid JSON at the database level", () => {
    const rootDir = tempRoot();
    const stateDb = openProjectStateDb({ projectId: "SwarmJson", rootDir });
    try {
      const repo = bindSwarmEvents(stateDb);
      expect(() => repo.appendAt({ ...draft("P1", 1), seq: 1, payloadJson: "{not json" })).toThrow();
      expect(repo.maxSeq("P1")).toBe(0);
    } finally {
      stateDb.close();
    }
  });

  it("continues the sequence from MAX(seq) after a restart (nothing cached in memory)", () => {
    const rootDir = tempRoot();
    const first = openProjectStateDb({ projectId: "SwarmRestart", rootDir });
    try {
      const repo = bindSwarmEvents(first);
      for (let n = 1; n <= 3; n += 1) repo.appendNext(draft("P1", n));
    } finally {
      first.close();
    }

    const second = openProjectStateDb({ projectId: "SwarmRestart", rootDir });
    try {
      const repo = bindSwarmEvents(second);
      expect(repo.maxSeq("P1")).toBe(3);
      expect(repo.appendNext(draft("P1", 4))).toBe(4);
      expect(repo.appendNext(draft("P1", 5))).toBe(5);
      expect(repo.since("P1", 0, 100).map((row) => row.seq)).toEqual([1, 2, 3, 4, 5]);
    } finally {
      second.close();
    }
  });

  it("validates inputs with a typed error before touching the table", () => {
    const rootDir = tempRoot();
    const stateDb = openProjectStateDb({ projectId: "SwarmInput", rootDir });
    try {
      const repo = bindSwarmEvents(stateDb);
      expect(() => repo.appendNext({ ...draft("", 1) })).toThrow(SwarmEventInputError);
      expect(() => repo.appendNext({ ...draft("P1", 1), at: -1 })).toThrow(SwarmEventInputError);
      expect(() => repo.appendAt({ ...draft("P1", 1), seq: 0 })).toThrow(SwarmEventInputError);
      expect(() => repo.since("P1", -1, 5)).toThrow(SwarmEventInputError);
      expect(() => repo.since("P1", 0, 0)).toThrow(SwarmEventInputError);
      expect(repo.maxSeq("P1")).toBe(0);
    } finally {
      stateDb.close();
    }
  });
});
