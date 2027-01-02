// covers: AREA-DURABLE — a planning run resumed at startup is announced on the bus with its project and claim (B10.3)
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ProjectStateDb } from "@ef-harness/db";
import type { ActiveProjectRuntime, ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { StartupRecovery } from "../../src/durable/recovery.js";
import { MAX_CLAIM_ATTEMPTS, RunClaimStore } from "../../src/durable/run-claims.js";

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

describe("a planning run resumed at startup is announced (B10.3)", () => {
  it("emits recovery.pipeline_resumed with the project and the claim, once per resumed claim", () => {
    const db = claimsDb();
    const stateDb = stateDbOver(db);
    const claim = new RunClaimStore(stateDb).open({ projectId: "project-1", kind: "pipeline_stage", opId: null });

    const emitted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const recovery = new StartupRecovery({
      projectRuntime: {
        markStreamingTurnsInterrupted: () => 0,
        turnByOp: () => null,
      } as unknown as ProjectRuntimeManager,
      isLive: () => false,
      isPipelineRunning: () => false,
      replayChatTurn: async () => ({}),
      adopt: () => undefined,
      routedReply: () => null,
      resumePipeline: async () => ({}),
      emit: (type, payload) => {
        emitted.push({ type, payload });
      },
      log: () => undefined,
    });

    const report = recovery.recover({ projectId: "project-1", stateDb } as unknown as ActiveProjectRuntime);

    expect(report.pipelineResumed).toBe(true);
    const resumed = emitted.filter((event) => event.type === "recovery.pipeline_resumed");
    expect(resumed).toEqual([{ type: "recovery.pipeline_resumed", payload: { projectId: "project-1", claimId: claim.id } }]);
    db.close();
  });

  it("gives up after three crashes, but not because the app was closed in good order during a long plan", () => {
    const db = claimsDb();
    const stateDb = stateDbOver(db);
    const claims = new RunClaimStore(stateDb);
    const claim = claims.open({ projectId: "project-1", kind: "pipeline_stage", opId: null });
    for (let start = 0; start < 5; start += 1) {
      claims.noteAttempt(claim.id);
      claims.keepForNextStart(claim.id);
    }
    expect(claims.get(claim.id)?.attempts).toBe(1);
    claims.noteAttempt(claim.id);
    claims.noteAttempt(claim.id);
    expect(claims.get(claim.id)?.attempts).toBe(MAX_CLAIM_ATTEMPTS);
    db.close();
  });
});
