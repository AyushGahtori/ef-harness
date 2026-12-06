import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient, tempProfile } from "../bootstrap/support.js";
import { HORSE_TINDER_PROMPT, startProviderDouble, type ProviderDouble } from "./provider-double.js";
import { claims, projectStateDbPath, readState, turns, uniqueSocket, waitFor } from "./support.js";

function daemonFor(profile: string, pipe: string): HarnessDaemon {
  return createHarnessDaemon({
    profileDir: profile,
    pipePath: pipe,
    daemonVersion: "0.0.0",
    sandboxTier: "C",
    idleMs: 60_000,
    handshakeMs: 5_000,
    simTask: false,
    simStepMs: 40,
    diffNote: "durable test",
    largeDiffBytes: 0,
    probeOnStartup: false,
    autoTriggerPipeline: false,
  });
}

const savedEnv = { base: process.env.EF_HARNESS_CHAT_BASE_URL, vault: process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT };

describe("startup recovery from open claims", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
    if (savedEnv.base === undefined) delete process.env.EF_HARNESS_CHAT_BASE_URL;
    else process.env.EF_HARNESS_CHAT_BASE_URL = savedEnv.base;
    if (savedEnv.vault === undefined) delete process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT;
    else process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = savedEnv.vault;
  });

  async function prepare(label: string): Promise<{ profile: string; pipe: string; double: ProviderDouble }> {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    process.env.EF_HARNESS_CHAT_BASE_URL = double.baseUrl;
    process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = "1";
    const profile = tempProfile(label);
    cleanups.push(async () => fs.rmSync(profile, { recursive: true, force: true }));
    return { profile, pipe: uniqueSocket(label), double };
  }

  /** Starts a real daemon, answers one real chat turn so a project exists on disk, and stops it cleanly. */
  async function seedProject(profile: string, pipe: string): Promise<void> {
    const daemon = daemonFor(profile, pipe);
    await daemon.start();
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    await client.request("connections.saveKey", {
      projectId: "m1",
      label: "Loopback OpenAI",
      rawKey: ["sk-", "test", "-loopback-0001"].join(""),
      provider: "openai",
    });
    await client.requestEnvelope("chat.send", { project: "m1", target: null, text: HORSE_TINDER_PROMPT, clauses: [] }, "seed-turn-0001");
    client.close();
    await daemon.shutdown("seed");
  }

  function writeState(profile: string, work: (db: DatabaseSync) => void): void {
    const file = projectStateDbPath(profile);
    if (!file) throw new Error("no project state.db");
    const db = new DatabaseSync(file);
    try {
      work(db);
    } finally {
      db.close();
    }
  }

  it("gives up after three attempts with an honest failure, an event, and no model call", async () => {
    const { profile, pipe, double } = await prepare("giveup");
    await seedProject(profile, pipe);
    const seenAfterSeed = double.seen.length;
    // What a third crash leaves behind: a streaming assistant row and a claim already at its attempt limit.
    writeState(profile, (db) => {
      const workItem = (db.prepare("SELECT work_item AS w FROM chat_turns LIMIT 1").get() as { w: string }).w;
      const projectId = (db.prepare("SELECT project_id AS p FROM run_claims LIMIT 1").get() as { p: string }).p;
      db.prepare(
        "INSERT INTO chat_turns(id, work_item, role, text, created_at, status, op_id, updated_at) VALUES ('user-op-stuck', ?, 'user', 'Stuck question', 1, 'complete', 'op-stuck', 1)",
      ).run(workItem);
      db.prepare(
        "INSERT INTO chat_turns(id, work_item, role, text, created_at, status, op_id, parent_turn, updated_at) VALUES ('assistant-op-stuck', ?, 'assistant', 'partial text', 2, 'streaming', 'op-stuck', 'user-op-stuck', 2)",
      ).run(workItem);
      db.prepare(
        "INSERT INTO run_claims(id, project_id, kind, op_id, payload, started_at, attempts) VALUES ('claim-stuck', ?, 'discovery_turn', 'op-stuck', '{\"text\":\"Stuck question\",\"mode\":\"discovery\"}', 1, 3)",
      ).run(projectId);
    });

    const daemon = daemonFor(profile, pipe);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    await client.request("session.ping", {});

    const row = turns(profile).find((turn) => turn.id === "assistant-op-stuck");
    expect(row?.status).toBe("complete");
    expect(row?.text).toMatch(/interrupted and could not be finished/);
    expect(claims(profile).find((claim) => claim.id === "claim-stuck")).toMatchObject({ outcome: "abandoned" });
    expect(double.seen.length).toBe(seenAfterSeed);
    const m1 = new DatabaseSync(path.join(profile, "projects", "m1", "state.db"), { readOnly: true });
    try {
      const gaveUp = m1.prepare("SELECT payload FROM outbox WHERE type = 'recovery.gave_up'").all() as Array<{ payload: string }>;
      expect(gaveUp).toHaveLength(1);
      expect(JSON.parse(gaveUp[0]?.payload ?? "{}")).toMatchObject({ opId: "op-stuck", attempts: 3 });
    } finally {
      m1.close();
    }
  }, 120_000);

  it("marks a streaming turn with no claim as interrupted, keeping its partial text", async () => {
    const { profile, pipe } = await prepare("orphan");
    await seedProject(profile, pipe);
    writeState(profile, (db) => {
      const workItem = (db.prepare("SELECT work_item AS w FROM chat_turns LIMIT 1").get() as { w: string }).w;
      db.prepare(
        "INSERT INTO chat_turns(id, work_item, role, text, created_at, status, op_id, updated_at) VALUES ('assistant-orphan', ?, 'assistant', 'half an answer', 5, 'streaming', 'op-orphan', 5)",
      ).run(workItem);
    });
    const daemon = daemonFor(profile, pipe);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    await client.request("session.ping", {});
    expect(turns(profile).find((turn) => turn.id === "assistant-orphan")).toMatchObject({
      status: "interrupted",
      text: "half an answer",
    });
  }, 120_000);

  it("an open build claim never auto-runs: it is released as abandoned and reported as waiting for Resume", async () => {
    const { profile, pipe } = await prepare("build");
    await seedProject(profile, pipe);
    writeState(profile, (db) => {
      db.prepare(
        "INSERT INTO run_claims(id, project_id, kind, op_id, payload, started_at, attempts) VALUES ('claim-build', ?, 'build_run', 'build-op', '{}', 1, 1)",
      ).run((db.prepare("SELECT project_id AS p FROM run_claims LIMIT 1").get() as { p: string }).p);
    });
    const daemon = daemonFor(profile, pipe);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    await client.request("session.ping", {});
    expect(claims(profile).find((claim) => claim.id === "claim-build")).toMatchObject({ outcome: "abandoned" });
    const m1 = new DatabaseSync(path.join(profile, "projects", "m1", "state.db"), { readOnly: true });
    try {
      expect(m1.prepare("SELECT count(*) AS c FROM outbox WHERE type = 'recovery.build_waiting'").get()).toEqual({ c: 1 });
    } finally {
      m1.close();
    }
  }, 120_000);

  it("an open pipeline claim resumes the pipeline from its checkpoint and closes the claim when the run ends", async () => {
    const { profile, pipe } = await prepare("pipeline");
    await seedProject(profile, pipe);
    writeState(profile, (db) => {
      db.prepare(
        "INSERT INTO run_claims(id, project_id, kind, op_id, payload, started_at, attempts) VALUES ('claim-pipe', ?, 'pipeline_stage', NULL, '{}', 1, 1)",
      ).run((db.prepare("SELECT project_id AS p FROM run_claims LIMIT 1").get() as { p: string }).p);
    });
    const daemon = daemonFor(profile, pipe);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const closed = await waitFor("the resumed pipeline run to end", () =>
      claims(profile).find((claim) => claim.id === "claim-pipe" && claim.released_at !== null),
    );
    // Recovery counted its attempt before running; the run itself (against a provider that cannot plan) ends honestly.
    expect(closed.attempts).toBe(2);
    expect(["complete", "failed"]).toContain(closed.outcome);
    expect(claims(profile).filter((claim) => claim.kind === "pipeline_stage" && claim.released_at === null)).toEqual([]);
  }, 120_000);

  it("discovery.answer is deduped by op id and every answer lands in state.db exactly once", async () => {
    const { profile, pipe, double } = await prepare("answer");
    const daemon = daemonFor(profile, pipe);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    await client.request("connections.saveKey", {
      projectId: "m1",
      label: "Loopback OpenAI",
      rawKey: ["sk-", "test", "-loopback-0001"].join(""),
      provider: "openai",
    });
    const chat = (await client.requestEnvelope(
      "chat.send",
      { project: "m1", target: null, text: HORSE_TINDER_PROMPT, clauses: [] },
      "oc-msg-answer-0001",
    )) as { questionCard?: { questions?: Array<{ questionId: string; optionsVersion?: number; options?: Array<{ id: string }> }> } };
    const question = chat.questionCard?.questions?.[0];
    expect(question).toBeTruthy();
    const params = {
      questionId: question?.questionId,
      ...(question?.optionsVersion !== undefined ? { optionsVersion: question.optionsVersion } : {}),
      selectedOptionIds: [question?.options?.[0]?.id],
    };
    const settledDecisions = (): number =>
      readState<{ c: number }>(
        profile,
        "SELECT count(*) AS c FROM nodes WHERE kind = 'decision' AND json_extract(fields, '$.status') = 'settled'",
      )[0]?.c ?? 0;

    const before = settledDecisions();
    const first = await client.requestEnvelope("discovery.answer", params, "oc-call-answer-0001");
    const seen = double.seen.length;
    const afterFirst = settledDecisions();
    const again = await client.requestEnvelope("discovery.answer", params, "oc-call-answer-0001");
    expect(again).toEqual(first);
    expect(double.seen.length).toBe(seen);
    expect(settledDecisions()).toBe(afterFirst);
    expect(afterFirst).toBe(before + 1);
    // The same op id with a different answer is refused, never silently ignored.
    await expect(
      client.requestEnvelope("discovery.answer", { ...params, freeText: "something else" }, "oc-call-answer-0001"),
    ).rejects.toThrow(/conflict/i);
  }, 120_000);
});
