// covers: AREA-DB — recovery claims, many-project stress, and multi-project RPC edge cases
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { TelemetryDb } from "@ef-harness/db";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient, startDaemon, tempProfile, waitForExit, type RunningDaemon } from "../bootstrap/support.js";
import { HORSE_TINDER_PROMPT, startProviderDouble, type ProviderDouble } from "./provider-double.js";
import { claims, killHard, projectStateDbPath, readState, turns, uniqueSocket, waitFor } from "./support.js";

const OPENING_REVIEW = "prompt_id: opening-review@1";
const savedEnv = {
  base: process.env.EF_HARNESS_CHAT_BASE_URL,
  vault: process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT,
  loopback: process.env.EF_HARNESS_TEST_LOOPBACK_OPENAI,
  probeOnStartup: process.env.EF_HARNESS_PROBE_ON_STARTUP,
};

interface ChatResult {
  readonly accepted?: boolean;
  readonly reply?: string | null;
  readonly questionCard?: { readonly questions?: ReadonlyArray<{ readonly id?: string }> } | null;
  readonly approvals?: readonly unknown[];
  readonly phase?: string;
  readonly turnId?: string | null;
  readonly replayed?: boolean;
}

interface SummaryRow {
  readonly projectId: string;
  readonly title: string;
  readonly phase: string | null;
  readonly open: boolean;
  readonly foreground: boolean;
  readonly needsYou: number;
  readonly lastActivityAt: number | null;
}

interface EventEnvelope {
  readonly type: string;
  readonly projectId?: string | null;
}

function daemonFor(profile: string, pipe: string, double: ProviderDouble): HarnessDaemon {
  const telemetry = TelemetryDb.open({ filePath: path.join(profile, "telemetry-loopback.db") });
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
    modelGateway: createModelGateway({
      telemetry,
      projectId: "m1",
      providerOverride: {
        provider: "openai",
        apiKey: "sk-test-loopback-0001",
        customBaseUrl: double.baseUrl,
      },
    }),
  });
}

function stateDbOf(profile: string, projectId: string): string {
  return path.join(profile, "projects", projectId, "state.db");
}

function rowsOf<T>(profile: string, projectId: string, sql: string): T[] {
  const db = new DatabaseSync(stateDbOf(profile, projectId), { readOnly: true });
  try {
    return db.prepare(sql).all() as unknown as T[];
  } finally {
    db.close();
  }
}

function turnOps(profile: string, projectId: string): string[] {
  return rowsOf<{ op_id: string | null; role: string; status: string }>(
    profile,
    projectId,
    "SELECT op_id, role, status FROM chat_turns ORDER BY seq",
  ).map((row) => `${row.op_id ?? "-"}:${row.role}:${row.status}`);
}

function claimOps(profile: string, projectId: string): string[] {
  return rowsOf<{ op_id: string | null; kind: string }>(
    profile,
    projectId,
    "SELECT op_id, kind FROM run_claims ORDER BY started_at, id",
  ).map((row) => `${row.op_id ?? "-"}:${row.kind}`);
}

/** Chat needs an open folder, so each case opens one first and uses its id. */
async function openProject(client: PipeClient, profile: string): Promise<string> {
  const created = (await client.request("project.create", { workspaceDir: path.join(profile, "workspaces", "app"), title: "App" })) as {
    project: { projectId: string };
  };
  return created.project.projectId;
}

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
    const profile = tempProfile(label);
    cleanups.push(async () => fs.rmSync(profile, { recursive: true, force: true }));
    return { profile, pipe: uniqueSocket(label), double };
  }

  async function seedProject(profile: string, pipe: string, double: ProviderDouble): Promise<string> {
    const daemon = daemonFor(profile, pipe, double);
    await daemon.start();
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    const project = await openProject(client, profile);
    await client.requestEnvelope("chat.send", { project, target: null, text: HORSE_TINDER_PROMPT, clauses: [] }, "seed-turn-0001");
    client.close();
    await daemon.shutdown("seed");
    return project;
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
    await seedProject(profile, pipe, double);
    const seenAfterSeed = double.seen.length;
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

    const daemon = daemonFor(profile, pipe, double);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    await client.request("session.ping", {});

    const row = turns(profile).find((turn) => turn.id === "assistant-op-stuck");
    expect(row?.status).toBe("complete");
    expect(row?.text).toMatch(/interrupted more than once, so it was not tried again/);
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
  });

  it("marks a streaming turn with no claim as interrupted, keeping its partial text", async () => {
    const { profile, pipe, double } = await prepare("orphan");
    await seedProject(profile, pipe, double);
    writeState(profile, (db) => {
      const workItem = (db.prepare("SELECT work_item AS w FROM chat_turns LIMIT 1").get() as { w: string }).w;
      db.prepare(
        "INSERT INTO chat_turns(id, work_item, role, text, created_at, status, op_id, updated_at) VALUES ('assistant-orphan', ?, 'assistant', 'half an answer', 5, 'streaming', 'op-orphan', 5)",
      ).run(workItem);
    });
    const daemon = daemonFor(profile, pipe, double);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    await client.request("session.ping", {});
    expect(turns(profile).find((turn) => turn.id === "assistant-orphan")).toMatchObject({
      status: "interrupted",
      text: "half an answer",
    });
  });

  it("an open build claim never auto-runs: it is released as abandoned and reported as waiting for Resume", async () => {
    const { profile, pipe, double } = await prepare("build");
    await seedProject(profile, pipe, double);
    writeState(profile, (db) => {
      db.prepare(
        "INSERT INTO run_claims(id, project_id, kind, op_id, payload, started_at, attempts) VALUES ('claim-build', ?, 'build_run', 'build-op', '{}', 1, 1)",
      ).run((db.prepare("SELECT project_id AS p FROM run_claims LIMIT 1").get() as { p: string }).p);
    });
    const daemon = daemonFor(profile, pipe, double);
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
  });

  it("an open pipeline claim resumes the pipeline from its checkpoint and closes the claim when the run ends", async () => {
    const { profile, pipe, double } = await prepare("pipeline");
    await seedProject(profile, pipe, double);
    writeState(profile, (db) => {
      db.prepare(
        "INSERT INTO run_claims(id, project_id, kind, op_id, payload, started_at, attempts) VALUES ('claim-pipe', ?, 'pipeline_stage', NULL, '{}', 1, 1)",
      ).run((db.prepare("SELECT project_id AS p FROM run_claims LIMIT 1").get() as { p: string }).p);
    });
    const daemon = daemonFor(profile, pipe, double);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const closed = await waitFor("the resumed pipeline run to end", () =>
      claims(profile).find((claim) => claim.id === "claim-pipe" && claim.released_at !== null),
    );
    expect(closed.attempts).toBe(2);
    expect(["complete", "failed"]).toContain(closed.outcome);
    expect(claims(profile).filter((claim) => claim.kind === "pipeline_stage" && claim.released_at === null)).toEqual([]);
  });

  it("discovery.answer is deduped by op id and every answer lands in state.db exactly once", async () => {
    const { profile, pipe, double } = await prepare("answer");
    const daemon = daemonFor(profile, pipe, double);
    await daemon.start();
    cleanups.push(() => daemon.shutdown("test").then(() => undefined));
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    const project = await openProject(client, profile);
    const chat = (await client.requestEnvelope(
      "chat.send",
      { project, target: null, text: HORSE_TINDER_PROMPT, clauses: [] },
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
    await expect(
      client.requestEnvelope("discovery.answer", { ...params, freeText: "something else" }, "oc-call-answer-0001"),
    ).rejects.toThrow(/conflict/i);
  });
});

describe("many projects at once (fusion M1 exit)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
    if (savedEnv.base === undefined) delete process.env.EF_HARNESS_CHAT_BASE_URL;
    else process.env.EF_HARNESS_CHAT_BASE_URL = savedEnv.base;
    if (savedEnv.vault === undefined) delete process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT;
    else process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = savedEnv.vault;
  });

  async function boot(label: string): Promise<{ profile: string; client: PipeClient; double: ProviderDouble; daemon: HarnessDaemon }> {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    process.env.EF_HARNESS_CHAT_BASE_URL = double.baseUrl;
    const profile = tempProfile(label);
    const pipe = uniqueSocket(label);
    const daemon = daemonFor(profile, pipe, double);
    cleanups.push(async () => {
      await daemon.shutdown("test");
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    });
    await daemon.start();
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    return { profile, client, double, daemon };
  }

  async function createProjects(client: PipeClient, profile: string, count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const workspaceDir = path.join(profile, "workspaces", `app-${String(index)}`);
      const created = (await client.request("project.create", { workspaceDir, title: `App ${String(index)}` })) as {
        project: { projectId: string };
      };
      ids.push(created.project.projectId);
    }
    expect(new Set(ids).size).toBe(count);
    return ids;
  }

  it("switching five projects fifty times during discovery turns writes no row into the wrong project", async () => {
    const { profile, client, double } = await boot("m1-switch");
    const projects = await createProjects(client, profile, 5);
    const [p0, , p2] = projects as [string, string, string, string, string];

    double.hold(OPENING_REVIEW);
    const params = { target: null, text: HORSE_TINDER_PROMPT, clauses: [] };
    const turnA = client.requestEnvelope("chat.send", { ...params, projectId: p0 }, "oc-m1-turn-p0") as Promise<ChatResult>;
    await double.heldRequest();
    const turnB = client.requestEnvelope("chat.send", { ...params, projectId: p2 }, "oc-m1-turn-p2") as Promise<ChatResult>;
    await waitFor("both turns to reach the model", () => double.seen.filter((p) => p.includes(OPENING_REVIEW)).length >= 2);

    for (let step = 0; step < 50; step += 1) {
      const target = projects[step % projects.length] as string;
      const switched = (await client.request("projects.setForeground", { projectId: target })) as {
        foregroundProjectId: string;
      };
      expect(switched.foregroundProjectId).toBe(target);
      if (step % 10 === 0) {
        const snapshot = (await client.request("snapshot.get", {})) as { sections: { project: { projectId: string } | null } };
        expect(snapshot.sections.project?.projectId).toBe(target);
      }
    }

    double.release();
    const [resultA, resultB] = await Promise.all([turnA, turnB]);
    expect(resultA.accepted).toBe(true);
    expect(resultB.accepted).toBe(true);
    expect(typeof resultA.reply).toBe("string");
    expect(typeof resultB.reply).toBe("string");

    expect(turnOps(profile, p0)).toEqual(["oc-m1-turn-p0:user:complete", "oc-m1-turn-p0:assistant:complete"]);
    expect(turnOps(profile, p2)).toEqual(["oc-m1-turn-p2:user:complete", "oc-m1-turn-p2:assistant:complete"]);
    expect(claimOps(profile, p0)).toEqual(["oc-m1-turn-p0:discovery_turn"]);
    expect(claimOps(profile, p2)).toEqual(["oc-m1-turn-p2:discovery_turn"]);
    for (const other of projects.filter((id) => id !== p0 && id !== p2)) {
      expect(turnOps(profile, other)).toEqual([]);
      expect(claimOps(profile, other)).toEqual([]);
    }

    const summary = (await client.request("projects.summary", {})) as {
      foregroundProjectId: string;
      projects: SummaryRow[];
    };
    expect(summary.foregroundProjectId).toBe(projects[49 % projects.length]);
    expect(summary.projects).toHaveLength(5);
    const byId = new Map(summary.projects.map((row) => [row.projectId, row]));
    expect(byId.get(p0)?.open).toBe(true);
    expect(byId.get(p0)?.phase).toBe("discovering");
    expect(byId.get(projects[1] as string)?.needsYou).toBe(0);
    expect(byId.get(projects[49 % projects.length] as string)?.foreground).toBe(true);
    expect((byId.get(p0)?.lastActivityAt ?? 0) > 0).toBe(true);
  });

  it("a subscriber that follows one project gets only that project's events", async () => {
    const { profile, client } = await boot("m1-filter");
    const projects = await createProjects(client, profile, 2);
    const [p0, p1] = projects as [string, string];
    const sub = (await client.request("events.subscribe", { project: p1, since_seq: 0, projectIds: [p1] })) as {
      status: string;
    };
    expect(sub.status).toBe("live");

    await client.requestEnvelope("chat.send", { target: null, text: HORSE_TINDER_PROMPT, clauses: [], projectId: p0 }, "oc-m1-f-p0");
    await client.requestEnvelope("chat.send", { target: null, text: HORSE_TINDER_PROMPT, clauses: [], projectId: p1 }, "oc-m1-f-p1");

    const events = (): EventEnvelope[] => {
      const out: EventEnvelope[] = [];
      for (const note of client.notifications() as Array<{ method?: string; params?: { events?: EventEnvelope[] } }>) {
        if (note.method === "events.batch") out.push(...(note.params?.events ?? []));
      }
      return out;
    };
    await waitFor("events of the followed project", () => events().some((event) => event.projectId === p1));
    const tagged = events().filter((event) => event.projectId !== null && event.projectId !== undefined);
    expect(tagged.length).toBeGreaterThan(0);
    expect(tagged.every((event) => event.projectId === p1)).toBe(true);
    const outbox = new DatabaseSync(path.join(profile, "projects", "m1", "state.db"), { readOnly: true });
    try {
      const count = outbox.prepare("SELECT COUNT(*) AS n FROM outbox_project WHERE project_id = ?").get(p0) as { n: number };
      expect(Number(count.n)).toBeGreaterThan(0);
    } finally {
      outbox.close();
    }
  });

  it("stores role models from the EF settings page and refuses unknown roles", async () => {
    const { client, profile } = await boot("m1-roles");
    const set = (await client.request("models.roles.set", { roles: { planner: "deepseek-v4-pro", worker: "deepseek-v4-flash" } })) as {
      roles: Record<string, string>;
    };
    expect(set.roles).toEqual({ planner: "deepseek-v4-pro", worker: "deepseek-v4-flash" });
    const got = (await client.request("models.roles.get", {})) as { roles: Record<string, string>; available: string[] };
    expect(got.roles).toEqual(set.roles);
    expect(got.available).toContain("discoveryPrimary");
    await expect(client.request("models.roles.set", { roles: { boss: "x" } })).rejects.toThrow(/unknown role/);
    const db = new DatabaseSync(path.join(profile, "global.db"), { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'role_models'").get() as { value: string } | undefined;
      expect(row?.value).toContain("deepseek-v4-flash");
    } finally {
      db.close();
    }
  });

  it("rejects a call that names a project the registry does not know", async () => {
    const { client } = await boot("m1-unknown");
    await expect(client.request("snapshot.get", { projectId: "proj-does-not-exist" })).rejects.toThrow(/Unknown project/);
  });

  it("build.pauseProject parks only the named project: another project's build keeps running", async () => {
    const { profile, client, daemon } = await boot("m1-pause");
    const [p0, p1] = (await createProjects(client, profile, 2)) as [string, string];
    const contexts = (daemon as unknown as {
      contexts: { get(projectId: string): { build: { isPaused: boolean } } };
    }).contexts;
    const other = contexts.get(p1).build;
    expect(other.isPaused).toBe(false);

    await expect(client.request("build.pauseProject", {})).rejects.toThrow(/projectId required/);
    const paused = (await client.request("build.pauseProject", { projectId: p0 })) as {
      paused: boolean;
      projectId: string;
      state: string;
    };
    expect(paused).toMatchObject({ paused: true, projectId: p0, state: "PAUSED" });

    expect(contexts.get(p0).build.isPaused).toBe(true);
    expect(other.isPaused).toBe(false);
    const controlOf = (projectId: string): string | null => {
      const db = new DatabaseSync(stateDbOf(profile, projectId), { readOnly: true });
      try {
        const row = db.prepare("SELECT value FROM meta WHERE key = 'build_coordinator_control'").get() as
          | { value: string }
          | undefined;
        return row?.value ?? null;
      } finally {
        db.close();
      }
    };
    expect(controlOf(p0)).toContain('"paused":true');
    expect(controlOf(p1)?.includes('"paused":true') ?? false).toBe(false);
  });
});

describe("events carry projectId and a reconnect replays without loss or duplicates", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
    if (savedEnv.base === undefined) delete process.env.EF_HARNESS_CHAT_BASE_URL;
    else process.env.EF_HARNESS_CHAT_BASE_URL = savedEnv.base;
    if (savedEnv.vault === undefined) delete process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT;
    else process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = savedEnv.vault;
  });

  interface WireEvent {
    readonly seq: number;
    readonly id: string;
    readonly type: string;
    readonly ephemeral?: boolean;
    readonly projectId?: string | null;
  }

  function batches(client: PipeClient): WireEvent[] {
    const events: WireEvent[] = [];
    for (const note of client.notifications() as Array<{ method?: string; params?: { events?: WireEvent[] } }>) {
      if (note.method === "events.batch") events.push(...(note.params?.events ?? []));
    }
    return events;
  }

  // Every project's events are in the central database the backend keeps under projects/m1.
  function outboxRows(profile: string): Array<{ seq: number; project_id: string | null }> {
    const db = new DatabaseSync(path.join(profile, "projects", "m1", "state.db"), { readOnly: true });
    try {
      return db
        .prepare(
          "SELECT o.seq AS seq, p.project_id AS project_id FROM outbox o LEFT JOIN outbox_project p ON p.seq = o.seq ORDER BY o.seq",
        )
        .all() as Array<{ seq: number; project_id: string | null }>;
    } finally {
      db.close();
    }
  }

  it("replays from as_of seq: the union of both subscriptions is the whole outbox, with no overlap", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    process.env.EF_HARNESS_CHAT_BASE_URL = double.baseUrl;
    process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = "1";
    const profile = tempProfile("replay");
    const pipe = uniqueSocket("replay");
    const daemon = daemonFor(profile, pipe, double);
    cleanups.push(async () => {
      await daemon.shutdown("test");
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    });
    await daemon.start();
    const token = readSessionToken(path.join(profile, "session.token"));

    const first = await PipeClient.connect(pipe, token);
    const project = await openProject(first, profile);
    const sub = (await first.request("events.subscribe", { project, since_seq: 0 })) as { status: string };
    expect(sub.status).toBe("live");
    await first.requestEnvelope("chat.send", { project, target: null, text: HORSE_TINDER_PROMPT, clauses: [] }, "oc-msg-replay-1");
    await new Promise((resolve) => setTimeout(resolve, 300));
    const seenByFirst = batches(first).filter((event) => event.ephemeral !== true);
    expect(seenByFirst.length).toBeGreaterThan(0);
    const lastSeen = Math.max(...seenByFirst.map((event) => event.seq));
    first.close();

    const second = await PipeClient.connect(pipe, token);
    await second.requestEnvelope("chat.send", { project, target: null, text: "Add a favourites tab.", clauses: [] }, "oc-msg-replay-2");

    const third = await PipeClient.connect(pipe, token);
    cleanups.push(async () => third.close());
    const resumed = (await third.request("events.subscribe", { project, since_seq: lastSeen })) as {
      status: string;
      from_seq: number;
    };
    expect(resumed.status).toBe("live");
    expect(resumed.from_seq).toBe(lastSeen);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const replayed = batches(third).filter((event) => event.ephemeral !== true);
    second.close();

    const all = outboxRows(profile);
    const firstSeqs = seenByFirst.map((event) => event.seq);
    const replaySeqs = replayed.map((event) => event.seq);
    expect(replaySeqs.every((seq) => seq > lastSeen)).toBe(true);
    expect(new Set(replaySeqs).size).toBe(replaySeqs.length);
    expect(replaySeqs).toEqual([...replaySeqs].sort((a, b) => a - b));
    expect(firstSeqs.filter((seq) => replaySeqs.includes(seq))).toEqual([]);
    expect([...new Set([...firstSeqs, ...replaySeqs])].sort((a, b) => a - b)).toEqual(all.map((row) => row.seq));

    const tagged = all.filter((row) => row.project_id !== null);
    expect(tagged.length).toBeGreaterThan(0);
    for (const event of [...seenByFirst, ...replayed]) {
      const stored = all.find((row) => row.seq === event.seq);
      expect(event.projectId ?? null).toBe(stored?.project_id ?? null);
    }
    expect(tagged.every((row) => String(row.project_id).startsWith("proj-"))).toBe(true);
  });
});

describe("kill -9 mid-reply on a real harnessd child", () => {
  let double: ProviderDouble;
  let killProfile: string;
  let killPipe: string;
  let first: RunningDaemon;
  const saved = {
    base: process.env.EF_HARNESS_CHAT_BASE_URL,
    loopback: process.env.EF_HARNESS_TEST_LOOPBACK_OPENAI,
    probeOnStartup: process.env.EF_HARNESS_PROBE_ON_STARTUP,
  };

  beforeAll(async () => {
    double = await startProviderDouble();
    process.env.EF_HARNESS_CHAT_BASE_URL = double.baseUrl;
    process.env.EF_HARNESS_TEST_LOOPBACK_OPENAI = "1";
    process.env.EF_HARNESS_PROBE_ON_STARTUP = "0";
    killProfile = fs.mkdtempSync(path.join(os.tmpdir(), "ef-durable-kill9-"));
    killPipe = uniqueSocket("durable-kill9");
    first = await startDaemon({ pipe: killPipe, profile: killProfile, idleMs: 120_000, handshakeMs: 2_000 });
  });

  afterAll(async () => {
    await first?.stop().catch(() => undefined);
    await double?.close().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 300));
    try {
      fs.rmSync(killProfile, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    } catch {
      // The profile can stay locked for a moment after the child exits.
    }
    const restore = (key: keyof typeof saved, envKey: string) => {
      const value = saved[key];
      if (value === undefined) delete process.env[envKey];
      else process.env[envKey] = value;
    };
    restore("base", "EF_HARNESS_CHAT_BASE_URL");
    restore("loopback", "EF_HARNESS_TEST_LOOPBACK_OPENAI");
    restore("probeOnStartup", "EF_HARNESS_PROBE_ON_STARTUP");
  });

  it("kill -9 of harnessd mid-reply, then a restart, gives one complete assistant turn and no duplicates", async () => {
    const client = await PipeClient.connect(killPipe, readSessionToken(path.join(killProfile, "session.token")));

    // A real daemon takes a message only for a project that is open.
    const created = (await client.request("project.create", { workspaceDir: path.join(killProfile, "workspaces", "app"), title: "App" })) as {
      project: { projectId: string };
    };
    const message = { project: created.project.projectId, target: null, text: HORSE_TINDER_PROMPT, clauses: [] };

    double.hold(OPENING_REVIEW);
    const opId = "oc-msg-kill9-0001";
    const pending = client
      .requestEnvelope("chat.send", message, opId)
      .catch(() => "connection lost");
    await double.heldRequest();

    const midway = turns(killProfile).filter((row) => row.op_id === opId);
    expect(midway.map((row) => `${row.role}:${row.status}`)).toEqual(["user:complete", "assistant:streaming"]);
    const openClaims = claims(killProfile).filter((row) => row.released_at === null);
    expect(openClaims).toHaveLength(1);
    expect(openClaims[0]).toMatchObject({ kind: "discovery_turn", op_id: opId });

    killHard(first.pid);
    fs.rmSync(path.join(killProfile, "harnessd.ready.json"), { force: true });
    const pipeAfterKill = uniqueSocket("durable-kill9-b");
    const [, second] = await Promise.all([
      waitForExit(first.pid, 8_000).then(async () => {
        expect(await pending).toBe("connection lost");
        client.close();
        double.release();
      }),
      startDaemon({ pipe: pipeAfterKill, profile: killProfile, idleMs: 120_000, handshakeMs: 2_000 }),
    ]);
    try {
      const finished = await waitFor("the assistant turn to complete", () =>
        turns(killProfile).find((row) => row.op_id === opId && row.role === "assistant" && row.status === "complete"),
        10_000,
      );
      expect(finished.text.length).toBeGreaterThan(0);

      const rows = turns(killProfile).filter((row) => row.op_id === opId);
      expect(rows.map((row) => `${row.role}:${row.status}`)).toEqual(["user:complete", "assistant:complete"]);
      expect(rows[1]?.parent_turn).toBe(rows[0]?.id);
      const released = await waitFor(
        "the released claim",
        () => {
          const row = claims(killProfile).find((claim) => claim.op_id === opId && claim.released_at !== null);
          return row?.outcome === "complete" ? row : null;
        },
        8_000,
      );
      expect(released).toMatchObject({ outcome: "complete", attempts: 2 });

      const retryClient = await PipeClient.connect(pipeAfterKill, readSessionToken(path.join(killProfile, "session.token")));
      const seenBefore = double.seen.length;
      const retried = (await retryClient.requestEnvelope(
        "chat.send",
        message,
        opId,
      )) as { replayed?: boolean; reply?: string | null; turnId?: string | null; phase?: string; approvals?: unknown[] };
      expect(retried.replayed).toBe(true);
      expect(retried.reply).toBe(finished.text);
      expect(retried.turnId).toBe(finished.id);
      expect(retried.phase).toBe("discovering");
      expect(Array.isArray(retried.approvals)).toBe(true);
      expect(double.seen.length).toBe(seenBefore);
      expect(turns(killProfile).filter((row) => row.op_id === opId)).toHaveLength(2);
      retryClient.close();
    } finally {
      await second.stop().catch(() => undefined);
    }
  });
});