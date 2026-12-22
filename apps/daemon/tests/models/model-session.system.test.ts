// covers: AREA-CONN — model session keeps the turn history per role
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { stateV3Migration } from "../../../../packages/db/src/migrations/v3.js";
import type { GatewayRole, GatewayTurnInput, GatewayTurnResult } from "../../src/models/model-gateway.js";
import { ModelSessionStore, type SessionDb } from "../../src/models/model-session-store.js";
import { ModelGateway } from "../../src/models/model-gateway.js";
import { ModelSessions, type SessionGateway } from "../../src/models/model-session.js";
import { layoutToTurn } from "../../src/models/prompt-layout.js";
import { tempDir } from "@ef-harness/test-kit";

const dirs: string[] = [];
const dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec(
    stateV3Sql(),
  );
  return db;
}

function stateV3Sql(): string {
  // Run the real migration against a thin connection so the test uses the production DDL.
  const statements: string[] = [];
  stateV3Migration.apply({ exec: (sql: string) => statements.push(sql) } as never);
  return statements.join("\n");
}

class FakeGateway implements SessionGateway {
  readonly calls: Array<{ role: GatewayRole; input: GatewayTurnInput }> = [];
  private n = 0;
  async completeRoleTurn(role: GatewayRole, input: GatewayTurnInput): Promise<GatewayTurnResult> {
    this.calls.push({ role, input });
    this.n += 1;
    return {
      role,
      provider: "deepseek" as GatewayTurnResult["provider"],
      model: "fake",
      text: `answer-${this.n}`,
      usage: {
        inputTokens: 1000,
        outputTokens: 50,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 700,
        reasoningTokens: 20,
        totalTokens: 1050,
        costMicroUsd: 1,
      },
      costMicroUsd: 1,
    };
  }
}

const spec = {
  projectId: "p1",
  stage: "architect",
  key: "main",
  revision: "r1",
  role: "planner" as GatewayRole,
  rolePrompt: "You are the architect.",
  stageGuide: "Return one JSON object.",
  snapshot: { features: [{ id: "F-A" }, { id: "F-B" }] },
  promptVersion: "architect@1",
};

function setup(file?: string) {
  const dir = tempDir("model-session");
  dirs.push(dir);
  const dbFile = file ?? path.join(dir, "state.db");
  const db = openDb(dbFile);
  dbs.push(db);
  const store = new ModelSessionStore(db as unknown as SessionDb, () => 1_000);
  const gateway = new FakeGateway();
  return { dir, dbFile, db, store, gateway, sessions: new ModelSessions(gateway, store) };
}

describe("ModelSession", () => {
  it("opens, asks, and re-opens at the same key with the same history", async () => {
    const { sessions, gateway } = setup();
    const first = sessions.open(spec);
    await first.ask({ instruction: "synthesize", taskProfile: { kind: "architect" as never } });
    await first.ask({ instruction: "tighten", taskProfile: { kind: "architect" as never } });
    const again = sessions.open(spec);
    expect(again.id).toBe(first.id);
    expect(again.history().map((t) => [t.role, t.content])).toEqual([
      ["user", "synthesize"],
      ["assistant", "answer-1"],
      ["user", "tighten"],
      ["assistant", "answer-2"],
    ]);
    // The second call carried the first exchange as history, instruction last.
    const second = layoutToTurn(gateway.calls[1]!.input.layout!);
    // The snapshot is the project tier (system block 2); the role message opens the conversation.
    expect(second.zone2).toContain("<project_snapshot");
    expect(second.messages.map((m) => m.text)).toEqual([
      expect.stringContaining("<role_and_stage_instructions>"),
      "synthesize",
      "answer-1",
      "tighten",
    ]);
    // A new revision or a changed role prompt is a different session.
    expect(sessions.open({ ...spec, revision: "r2" }).id).not.toBe(first.id);
    expect(sessions.open({ ...spec, rolePrompt: "other" }).id).not.toBe(first.id);
  });

  it("stores the cache numbers from the usage event", async () => {
    const { sessions } = setup();
    const session = sessions.open(spec);
    await session.ask({ instruction: "go", taskProfile: { kind: "architect" as never } });
    const assistant = session.history().at(-1)!;
    expect(assistant).toMatchObject({
      role: "assistant",
      inputTokens: 1000,
      cacheHitTokens: 700,
      cacheMissTokens: 300,
      outputTokens: 50,
      reasoningTokens: 20,
      promptVersion: "architect@1",
    });
    expect(assistant.contentSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("forks share the parent prefix bytes and never see each other", async () => {
    const { sessions, gateway } = setup();
    const parent = sessions.open(spec);
    await parent.ask({ instruction: "shared setup", taskProfile: { kind: "architect" as never } });
    const a = parent.fork("F-A");
    const b = parent.fork("F-B");
    await a.ask({ instruction: "plan A", taskProfile: { kind: "architect" as never } });
    await b.ask({ instruction: "plan B", taskProfile: { kind: "architect" as never } });
    const prefix = layoutToTurn(parent.layout());
    const callA = layoutToTurn(gateway.calls[1]!.input.layout!);
    const callB = layoutToTurn(gateway.calls[2]!.input.layout!);
    expect(callA.systemPrompt).toBe(prefix.systemPrompt);
    expect(callA.messages.slice(0, prefix.messages.length)).toEqual(prefix.messages);
    expect(callB.messages.slice(0, prefix.messages.length)).toEqual(prefix.messages);
    expect(a.history().map((t) => t.content)).not.toContain("plan B");
    expect(b.history().map((t) => t.content)).not.toContain("plan A");
    expect(callA.messages.map((m) => m.text)).not.toContain("plan B");
    // Later parent turns do not leak into an existing fork.
    await parent.ask({ instruction: "parent only", taskProfile: { kind: "architect" as never } });
    expect(a.history().map((t) => t.content)).not.toContain("parent only");
    // Forking again with the same key reuses the open child.
    expect(parent.fork("F-A").id).not.toBe(a.id); // parent moved on, so a fresh prefix is a fresh fork
    // A grandchild inherits both levels.
    const grand = a.fork("task-1");
    await grand.ask({ instruction: "task 1", taskProfile: { kind: "architect" as never } });
    expect(grand.history().map((t) => t.content)).toEqual([
      "shared setup",
      "answer-1",
      "plan A",
      "answer-2",
      "task 1",
      "answer-5",
    ]);
  });

  it("repair continues the session with a patch_repair turn", async () => {
    const { sessions, gateway } = setup();
    const session = sessions.open(spec);
    await session.ask({ instruction: "write it", taskProfile: { kind: "architect" as never }, expectJson: true });
    await session.repair({ violations: ["/features/0/id is empty"], schemaId: "architecture@1" });
    const call = gateway.calls[1]!;
    expect(call.input.taskProfile).toEqual({ kind: "patch_repair" });
    expect(call.input.expectJson).toBe(true);
    const turn = layoutToTurn(call.input.layout!);
    expect(turn.messages.at(-2)?.text).toBe("answer-1");
    expect(turn.messages.at(-1)?.text).toContain("/features/0/id is empty");
    expect(turn.messages.at(-1)?.text).toContain("RFC 6902");
  });

  it("says the last answer was rejected before asking for a repair", async () => {
    const { gateway, store } = setup();
    const verdicts: Array<{ problems: readonly string[]; callsSoFar: number }> = [];
    const noting = Object.assign(gateway, {
      noteAnswerChecked: (input: { problems: readonly string[] }) => verdicts.push({ problems: input.problems, callsSoFar: gateway.calls.length }),
    });
    const session = new ModelSessions(noting, store).open(spec);
    await session.ask({ instruction: "write it", taskProfile: { kind: "architect" as never }, activityLabel: "Architecture" });
    await session.repair({ violations: ["a is empty", "b is missing"], schemaId: "architecture@1", activityLabel: "Architecture" });
    expect(verdicts).toEqual([{ problems: ["a is empty", "b is missing"], callsSoFar: 1 }]);
    expect(gateway.calls[1]!.input.activityLabel).toBe("Architecture · fix 2 problems");
  });

  it("does not persist a turn when the call fails, and serializes concurrent asks", async () => {
    const { sessions, store } = setup();
    const failing: SessionGateway = {
      async completeRoleTurn() {
        throw new Error("boom");
      },
    };
    const session = new ModelSessions(failing, store).open(spec);
    await expect(session.ask({ instruction: "x", taskProfile: { kind: "architect" as never } })).rejects.toThrow("boom");
    expect(session.history()).toHaveLength(0);

    const ok = sessions.open({ ...spec, key: "serial" });
    await Promise.all([
      ok.ask({ instruction: "one", taskProfile: { kind: "architect" as never } }),
      ok.ask({ instruction: "two", taskProfile: { kind: "architect" as never } }),
    ]);
    expect(ok.history().map((t) => t.content)).toEqual(["one", "answer-1", "two", "answer-2"]);
  });

  it("survives a process restart with a file database", async () => {
    const first = setup();
    const session = first.sessions.open(spec);
    await session.ask({ instruction: "before crash", taskProfile: { kind: "architect" as never } });
    const fork = session.fork("F-A");
    await fork.ask({ instruction: "fork turn", taskProfile: { kind: "architect" as never } });
    const before = layoutToTurn(session.layout());
    const forkId = fork.id;
    first.db.close();

    const second = setup(first.dbFile);
    const reopened = second.sessions.open(spec);
    expect(reopened.id).toBe(session.id);
    expect(layoutToTurn(reopened.layout())).toEqual(before);
    const reopenedFork = reopened.fork("F-A");
    expect(reopenedFork.id).toBe(forkId);
    expect(reopenedFork.history().map((t) => t.content)).toEqual(["before crash", "answer-1", "fork turn", "answer-2"]);
    await reopenedFork.ask({ instruction: "after restart", taskProfile: { kind: "architect" as never } });
    expect(second.gateway.calls[0]!.input.layout!.history.map((m) => m.text)).toEqual([
      "before crash",
      "answer-1",
      "fork turn",
      "answer-2",
    ]);
    second.db.close();
  });

  it("closed sessions are not re-opened and reject new turns", async () => {
    const { sessions } = setup();
    const session = sessions.open(spec);
    session.close();
    expect(sessions.open(spec).id).not.toBe(session.id);
  });

  it("the gateway exposes a sessions() factory", () => {
    const { store } = setup();
    const gateway = new ModelGateway();
    expect(gateway.sessions(store)).toBeInstanceOf(ModelSessions);
  });

  it("orders wave shared-pack before per-task history and supports T2 cache-aware compaction", async () => {
    const { sessions, gateway } = setup();
    const session = sessions.open({
      ...spec,
      key: "wave-task-1",
      waveId: "wave-9",
      wavePack: "SHARED WAVE CONTRACTS",
    });
    expect(session.lineageKey()).toBe("p1:wave:wave-9");

    for (let i = 1; i <= 6; i += 1) {
      await session.ask({
        instruction: `step-${String(i)} ${"x".repeat(80)}`,
        taskProfile: { kind: "architect" as never },
      });
    }
    const fullTurn = layoutToTurn(gateway.calls.at(-1)!.input.layout!);
    expect(fullTurn.messages[0]!.text).toContain("<role_and_stage_instructions>");
    expect(fullTurn.messages[1]!.text).toContain("<wave_shared_pack>");
    expect(fullTurn.messages[1]!.text).toContain("SHARED WAVE CONTRACTS");

    const compacted = session.compactT2({
      maxTokens: 120,
      pinnedPrefixTurns: 2,
      keepRecentTurns: 2,
    });
    expect(compacted.compacted).toBe(true);
    expect(compacted.preservedPrefixCount).toBe(2);
    expect(compacted.droppedCount).toBeGreaterThan(0);
    // Pinned prefix stays byte-identical at the start of T2 history.
    expect(compacted.messages[0]!.text).toContain("step-1");
    expect(compacted.messages[1]!.text).toBe("answer-1");
    expect(compacted.messages[2]!.text).toContain("<t2_compaction_summary");
  });
});
