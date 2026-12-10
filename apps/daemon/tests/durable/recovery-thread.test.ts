// covers: AREA-DURABLE — a recovered discovery turn replays into the chat thread recorded on its run claim (BUG-030)
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ProjectStateDb } from "@ef-harness/db";
import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { type ChatTurnReplay, StartupRecovery } from "../../src/durable/recovery.js";
import { RunClaimStore } from "../../src/durable/run-claims.js";

function stateDbOver(db: DatabaseSync): ProjectStateDb {
  const writer = {
    run: (sql: string, params: unknown[] = []) => db.prepare(sql).run(...(params as never[])),
    get: (sql: string, params: unknown[] = []) => db.prepare(sql).get(...(params as never[])),
    all: (sql: string, params: unknown[] = []) => db.prepare(sql).all(...(params as never[])),
  };
  return { writer } as unknown as ProjectStateDb;
}

function claimsDb(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE run_claims (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT NOT NULL, op_id TEXT, payload TEXT NOT NULL DEFAULT '{}',
    started_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 1, released_at INTEGER, outcome TEXT)`);
  return db;
}

describe("startup recovery replays a discovery turn into its thread (BUG-030)", () => {
  it("passes the thread id recorded on the claim to the replay", () => {
    const db = claimsDb();
    const stateDb = stateDbOver(db);
    new RunClaimStore(stateDb).open({
      projectId: "project-1",
      kind: "discovery_turn",
      opId: "chat-op-1",
      payload: { text: "Build a habit tracker", target: null, mode: "discovery", threadId: "thread-2" },
    });

    const replays: ChatTurnReplay[] = [];
    const recovery = new StartupRecovery({
      projectRuntime: {
        markStreamingTurnsInterrupted: () => 0,
        turnByOp: () => null,
      } as unknown as ProjectRuntimeManager,
      isLive: () => false,
      isPipelineRunning: () => false,
      replayChatTurn: async (_runtime, replay) => {
        replays.push(replay);
        return {};
      },
      adopt: () => undefined,
      routedReply: () => null,
      resumePipeline: async () => ({}),
      emit: () => undefined,
      log: () => undefined,
    });

    recovery.recover({ projectId: "project-1", stateDb } as unknown as ActiveProjectRuntime);

    expect(replays).toHaveLength(1);
    expect(replays[0]).toMatchObject({ opId: "chat-op-1", text: "Build a habit tracker", mode: "discovery", threadId: "thread-2" });
    db.close();
  });
});
