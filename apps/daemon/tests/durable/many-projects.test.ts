import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient, tempProfile } from "../bootstrap/support.js";
import { HORSE_TINDER_PROMPT, startProviderDouble, type ProviderDouble } from "./provider-double.js";
import { uniqueSocket, waitFor } from "./support.js";

/**
 * Exit test for fusion milestone M1 (many projects, plan section 15.5): switching the foreground between five projects
 * fifty times while discovery turns run gives zero cross-project rows, and the turns still complete.
 *
 * Everything is real except the paid model provider: a real harnessd, a real socket, five real git workspaces, five
 * real `state.db` files read back with separate read-only SQLite connections, and a loopback HTTP double that speaks
 * the OpenAI chat-completions protocol.
 */

const OPENING_REVIEW = "prompt_id: opening-review@1";
const savedEnv = { base: process.env.EF_HARNESS_CHAT_BASE_URL, vault: process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT };

interface ChatResult {
  readonly accepted?: boolean;
  readonly reply?: string | null;
  readonly turnId?: string | null;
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
    process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = "1";
    const profile = tempProfile(label);
    const pipe = uniqueSocket(label);
    const daemon = createHarnessDaemon({
      profileDir: profile,
      pipePath: pipe,
      daemonVersion: "0.0.0",
      sandboxTier: "C",
      idleMs: 120_000,
      handshakeMs: 5_000,
      simTask: false,
      simStepMs: 40,
      diffNote: "m1 test",
      largeDiffBytes: 0,
      probeOnStartup: false,
    });
    cleanups.push(async () => {
      await daemon.shutdown("test");
      fs.rmSync(profile, { recursive: true, force: true });
    });
    await daemon.start();
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    const saved = (await client.request("connections.saveKey", {
      projectId: "m1",
      label: "Loopback OpenAI",
      rawKey: ["sk-", "test", "-loopback-m1"].join(""),
      provider: "openai",
    })) as { outcome?: string };
    expect(saved.outcome).toBe("saved");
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

    // Two discovery turns in two different projects, both held mid-reply by the provider double.
    double.hold(OPENING_REVIEW);
    const params = { target: null, text: HORSE_TINDER_PROMPT, clauses: [] };
    const turnA = client.requestEnvelope("chat.send", { ...params, projectId: p0 }, "oc-m1-turn-p0") as Promise<ChatResult>;
    await double.heldRequest();
    const turnB = client.requestEnvelope("chat.send", { ...params, projectId: p2 }, "oc-m1-turn-p2") as Promise<ChatResult>;
    await waitFor("both turns to reach the model", () => double.seen.filter((p) => p.includes(OPENING_REVIEW)).length >= 2);

    // Fifty switches across all five projects while both turns are mid-reply. A call without a project id means the
    // foreground project, so each snapshot must describe the project just switched to.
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

    // Each turn lives only in its own project's state.db, complete, with its own released claim.
    expect(turnOps(profile, p0)).toEqual(["oc-m1-turn-p0:user:complete", "oc-m1-turn-p0:assistant:complete"]);
    expect(turnOps(profile, p2)).toEqual(["oc-m1-turn-p2:user:complete", "oc-m1-turn-p2:assistant:complete"]);
    expect(claimOps(profile, p0)).toEqual(["oc-m1-turn-p0:discovery_turn"]);
    expect(claimOps(profile, p2)).toEqual(["oc-m1-turn-p2:discovery_turn"]);
    for (const other of projects.filter((id) => id !== p0 && id !== p2)) {
      expect(turnOps(profile, other)).toEqual([]);
      expect(claimOps(profile, other)).toEqual([]);
    }

    // The discovery state (decisions) landed in the turn's own project too: an idle project has no question card.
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
  }, 300_000);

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
    // The other project did produce events: they were filtered, not missing.
    const outbox = new DatabaseSync(path.join(profile, "projects", "m1", "state.db"), { readOnly: true });
    try {
      const count = outbox.prepare("SELECT COUNT(*) AS n FROM outbox_project WHERE project_id = ?").get(p0) as { n: number };
      expect(Number(count.n)).toBeGreaterThan(0);
    } finally {
      outbox.close();
    }
  }, 300_000);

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
    // Persisted in global.db, the store harnessd reads on every model call.
    const db = new DatabaseSync(path.join(profile, "global.db"), { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM settings WHERE key = 'role_models'").get() as { value: string } | undefined;
      expect(row?.value).toContain("deepseek-v4-flash");
    } finally {
      db.close();
    }
  }, 120_000);

  it("rejects a call that names a project the registry does not know", async () => {
    const { client } = await boot("m1-unknown");
    await expect(client.request("snapshot.get", { projectId: "proj-does-not-exist" })).rejects.toThrow(/Unknown project/);
  }, 120_000);
});
