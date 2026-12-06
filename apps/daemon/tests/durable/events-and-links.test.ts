import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createHarnessDaemon, type HarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient, tempProfile } from "../bootstrap/support.js";
import { HORSE_TINDER_PROMPT, startProviderDouble } from "./provider-double.js";
import { uniqueSocket } from "./support.js";

interface WireEvent {
  readonly seq: number;
  readonly id: string;
  readonly type: string;
  readonly ephemeral?: boolean;
  readonly projectId?: string | null;
}

function startInProcess(profile: string, pipe: string): HarnessDaemon {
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
  });
}

function batches(client: PipeClient): WireEvent[] {
  const events: WireEvent[] = [];
  for (const note of client.notifications() as Array<{ method?: string; params?: { events?: WireEvent[] } }>) {
    if (note.method === "events.batch") events.push(...(note.params?.events ?? []));
  }
  return events;
}

function outboxRows(profile: string): Array<{ seq: number; project_id: string | null }> {
  const db = new DatabaseSync(path.join(profile, "projects", "m1", "state.db"), { readOnly: true });
  try {
    return db
      .prepare("SELECT o.seq AS seq, p.project_id AS project_id FROM outbox o LEFT JOIN outbox_project p ON p.seq = o.seq ORDER BY o.seq")
      .all() as Array<{ seq: number; project_id: string | null }>;
  } finally {
    db.close();
  }
}

const settle = (ms = 300): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("events carry projectId and a reconnect replays without loss or duplicates", () => {
  const cleanups: Array<() => Promise<void>> = [];
  const savedEnv = { base: process.env.EF_HARNESS_CHAT_BASE_URL, vault: process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT };
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
    if (savedEnv.base === undefined) delete process.env.EF_HARNESS_CHAT_BASE_URL;
    else process.env.EF_HARNESS_CHAT_BASE_URL = savedEnv.base;
    if (savedEnv.vault === undefined) delete process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT;
    else process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = savedEnv.vault;
  });

  it("replays from as_of seq: the union of both subscriptions is the whole outbox, with no overlap", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    process.env.EF_HARNESS_CHAT_BASE_URL = double.baseUrl;
    process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = "1";
    const profile = tempProfile("replay");
    const pipe = uniqueSocket("replay");
    const daemon = startInProcess(profile, pipe);
    cleanups.push(async () => {
      await daemon.shutdown("test");
      fs.rmSync(profile, { recursive: true, force: true });
    });
    await daemon.start();
    const token = readSessionToken(path.join(profile, "session.token"));

    const first = await PipeClient.connect(pipe, token);
    const sub = (await first.request("events.subscribe", { project: "m1", since_seq: 0 })) as { status: string };
    expect(sub.status).toBe("live");
    await first.request("connections.saveKey", {
      projectId: "m1",
      label: "Loopback OpenAI",
      rawKey: ["sk-", "test", "-loopback-0001"].join(""),
      provider: "openai",
    });
    await first.requestEnvelope("chat.send", { project: "m1", target: null, text: HORSE_TINDER_PROMPT, clauses: [] }, "oc-msg-replay-1");
    await settle();
    const seenByFirst = batches(first).filter((event) => event.ephemeral !== true);
    expect(seenByFirst.length).toBeGreaterThan(0);
    const lastSeen = Math.max(...seenByFirst.map((event) => event.seq));
    first.close(); // the connection drops (sidecar restart, plugin reconnect)

    // Events happen while nobody is subscribed.
    const second = await PipeClient.connect(pipe, token);
    await second.requestEnvelope("chat.send", { project: "m1", target: null, text: "Add a favourites tab.", clauses: [] }, "oc-msg-replay-2");

    const third = await PipeClient.connect(pipe, token);
    cleanups.push(async () => third.close());
    const resumed = (await third.request("events.subscribe", { project: "m1", since_seq: lastSeen })) as {
      status: string;
      from_seq: number;
    };
    expect(resumed.status).toBe("live");
    expect(resumed.from_seq).toBe(lastSeen);
    await settle();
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

    // Every persisted event is tagged with the project it belongs to, live and on replay.
    const tagged = all.filter((row) => row.project_id !== null);
    expect(tagged.length).toBeGreaterThan(0);
    for (const event of [...seenByFirst, ...replayed]) {
      const stored = all.find((row) => row.seq === event.seq);
      expect(event.projectId ?? null).toBe(stored?.project_id ?? null);
    }
    expect(tagged.every((row) => String(row.project_id).startsWith("proj-"))).toBe(true);
  }, 120_000);

  it("links.put/get: created, unchanged, conflict without replace, replaced with replace, and they survive a restart", async () => {
    const profile = tempProfile("links");
    const pipe = uniqueSocket("links");
    let daemon = startInProcess(profile, pipe);
    cleanups.push(async () => {
      await daemon.shutdown("test").catch(() => undefined);
      fs.rmSync(profile, { recursive: true, force: true });
    });
    await daemon.start();
    let client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    const put = (params: Record<string, unknown>) =>
      client.request("links.put", params) as Promise<{ status: string; link: { efProjectId: string } | null }>;
    const base = { opencodeProjectId: "oc-proj", opencodeSessionId: "ses_1", efProjectId: "proj-a", role: "primary" };

    expect((await put(base)).status).toBe("created");
    expect((await put(base)).status).toBe("unchanged");
    const clash = await put({ ...base, efProjectId: "proj-b" });
    expect(clash.status).toBe("conflict");
    expect(clash.link?.efProjectId).toBe("proj-a");
    expect((await put({ ...base, efProjectId: "proj-b", replace: true })).status).toBe("replaced");
    expect((await put({ ...base, role: "thread", workItemId: "wi-2" })).status).toBe("created");
    await expect(client.request("links.put", { ...base, role: "bogus" })).rejects.toThrow();

    client.close();
    await daemon.shutdown("restart");
    daemon = startInProcess(profile, pipe);
    await daemon.start();
    client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    const got = (await client.request("links.get", { opencodeSessionId: "ses_1" })) as {
      links: Array<{ role: string; efProjectId: string; workItemId: string | null }>;
    };
    expect(got.links.map((link) => `${link.role}:${link.efProjectId}:${link.workItemId}`).sort()).toEqual([
      "primary:proj-b:null",
      "thread:proj-a:wi-2",
    ]);
    const byProject = (await client.request("links.get", { efProjectId: "proj-b" })) as { links: unknown[] };
    expect(byProject.links).toHaveLength(1);
  }, 60_000);
});
