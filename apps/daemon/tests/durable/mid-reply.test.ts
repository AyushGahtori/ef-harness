import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient, startDaemon, tempProfile, waitForExit, type RunningDaemon } from "../bootstrap/support.js";
import { HORSE_TINDER_PROMPT, startProviderDouble, type ProviderDouble } from "./provider-double.js";
import { claims, killHard, turns, uniqueSocket, waitFor } from "./support.js";

/**
 * Exit tests for fusion milestone M0 (durable single project). Everything is real except the paid model provider:
 * a real harnessd (a separate process for kill -9), a real socket, real SQLite files in a temp profile, and a
 * loopback HTTP double that speaks the OpenAI chat-completions protocol.
 */

interface ChatResult {
  readonly accepted?: boolean;
  readonly reply?: string | null;
  readonly questionCard?: { readonly questions?: ReadonlyArray<{ readonly id?: string }> } | null;
  readonly approvals?: readonly unknown[];
  readonly phase?: string;
  readonly turnId?: string | null;
  readonly replayed?: boolean;
}

const OPENING_REVIEW = "prompt_id: opening-review@1";
const savedEnv = { base: process.env.EF_HARNESS_CHAT_BASE_URL, vault: process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT };

function useProvider(double: ProviderDouble): void {
  process.env.EF_HARNESS_CHAT_BASE_URL = double.baseUrl;
  process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = "1";
}

async function saveKey(client: PipeClient): Promise<void> {
  const saved = (await client.request("connections.saveKey", {
    projectId: "m1",
    label: "Loopback OpenAI",
    rawKey: ["sk-", "test", "-loopback-0001"].join(""),
    provider: "openai",
  })) as { outcome?: string };
  expect(saved.outcome).toBe("saved");
}

async function connect(daemon: { profile: string; pipe: string }): Promise<PipeClient> {
  return PipeClient.connect(daemon.pipe, readSessionToken(path.join(daemon.profile, "session.token")));
}

describe("durable chat turns (M0 exit)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
    if (savedEnv.base === undefined) delete process.env.EF_HARNESS_CHAT_BASE_URL;
    else process.env.EF_HARNESS_CHAT_BASE_URL = savedEnv.base;
    if (savedEnv.vault === undefined) delete process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT;
    else process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = savedEnv.vault;
  });

  it("kill -9 of harnessd mid-reply, then a restart, gives one complete assistant turn and no duplicates", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    useProvider(double);
    const profile = tempProfile("kill9");
    cleanups.push(async () => fs.rmSync(profile, { recursive: true, force: true }));
    const pipe = uniqueSocket("kill9");

    const first: RunningDaemon = await startDaemon({ pipe, profile, probeOnStartup: false });
    cleanups.push(() => first.stop().catch(() => undefined));
    const client = await connect(first);
    await saveKey(client);

    // The model is "mid-reply": the opening-review request is held open by the provider double.
    double.hold(OPENING_REVIEW);
    const opId = "oc-msg-kill9-0001";
    const pending = client
      .requestEnvelope("chat.send", { project: "m1", target: null, text: HORSE_TINDER_PROMPT, clauses: [] }, opId)
      .catch(() => "connection lost");
    await double.heldRequest();

    // Write-ahead state is on disk before the model answers: the user turn, a streaming assistant turn, an open claim.
    const midway = turns(profile).filter((row) => row.op_id === opId);
    expect(midway.map((row) => `${row.role}:${row.status}`)).toEqual(["user:complete", "assistant:streaming"]);
    const openClaims = claims(profile).filter((row) => row.released_at === null);
    expect(openClaims).toHaveLength(1);
    expect(openClaims[0]).toMatchObject({ kind: "discovery_turn", op_id: opId });

    killHard(first.pid);
    await waitForExit(first.pid, 10_000);
    expect(await pending).toBe("connection lost");
    double.release();

    // Restart on the same profile: recovery reopens the project and finishes the same turn.
    const second = await startDaemon({ pipe, profile, probeOnStartup: false });
    cleanups.push(() => second.stop().catch(() => undefined));
    const finished = await waitFor("the assistant turn to complete", () =>
      turns(profile).find((row) => row.op_id === opId && row.role === "assistant" && row.status === "complete"),
    );
    expect(finished.text.length).toBeGreaterThan(0);

    const rows = turns(profile).filter((row) => row.op_id === opId);
    expect(rows.map((row) => `${row.role}:${row.status}`)).toEqual(["user:complete", "assistant:complete"]);
    expect(rows[1]?.parent_turn).toBe(rows[0]?.id);
    const allClaims = claims(profile).filter((row) => row.op_id === opId);
    expect(allClaims).toHaveLength(1);
    expect(allClaims[0]).toMatchObject({ outcome: "complete", attempts: 2 });
    expect(allClaims[0]?.released_at).not.toBeNull();

    // A retry of the same request (what OpenCode's retry hook would send) is answered from the finished turn.
    const retryClient = await connect(second);
    cleanups.push(async () => retryClient.close());
    const seenBefore = double.seen.length;
    const retried = (await retryClient.requestEnvelope(
      "chat.send",
      { project: "m1", target: null, text: HORSE_TINDER_PROMPT, clauses: [] },
      opId,
    )) as ChatResult;
    expect(retried.replayed).toBe(true);
    expect(retried.reply).toBe(finished.text);
    expect(retried.turnId).toBe(finished.id);
    expect(retried.phase).toBe("discovering");
    expect(Array.isArray(retried.approvals)).toBe(true);
    expect(double.seen.length).toBe(seenBefore);
    expect(turns(profile).filter((row) => row.op_id === opId)).toHaveLength(2);
  }, 240_000);

  it("killing the client mid-reply and retrying the same op id joins the running call: one turn, one model run", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    useProvider(double);
    const profile = tempProfile("clientkill");
    const pipe = uniqueSocket("clientkill");
    const daemon = createHarnessDaemon({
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
    cleanups.push(async () => {
      await daemon.shutdown("test");
      fs.rmSync(profile, { recursive: true, force: true });
    });
    await daemon.start();
    const token = readSessionToken(path.join(profile, "session.token"));
    const clientA = await PipeClient.connect(pipe, token);
    await saveKey(clientA);

    double.hold(OPENING_REVIEW);
    const opId = "oc-msg-clientkill-0001";
    const params = { project: "m1", target: null, text: HORSE_TINDER_PROMPT, clauses: [] };
    void clientA.requestEnvelope("chat.send", params, opId).catch(() => undefined);
    await double.heldRequest();
    clientA.close(); // the plugin-side client dies mid-reply

    const clientB = await PipeClient.connect(pipe, token);
    cleanups.push(async () => clientB.close());
    const retry = clientB.requestEnvelope("chat.send", params, opId) as Promise<ChatResult>;
    // A different request under the same op id is a conflict, never a silent no-op.
    await expect(
      clientB.requestEnvelope("chat.send", { ...params, text: "something else entirely" }, opId),
    ).rejects.toThrow(/conflict/i);
    double.release();
    const result = await retry;

    expect(result.accepted).toBe(true);
    expect(result.turnId).toBeTruthy();
    expect(typeof result.reply).toBe("string");
    expect(double.seen.filter((prompt) => prompt.includes(OPENING_REVIEW))).toHaveLength(1);
    const rows = turns(profile).filter((row) => row.op_id === opId);
    expect(rows.map((row) => `${row.role}:${row.status}`)).toEqual(["user:complete", "assistant:complete"]);
    expect(claims(profile).filter((row) => row.op_id === opId)).toEqual([
      expect.objectContaining({ outcome: "complete", attempts: 1 }),
    ]);
  }, 120_000);

  it("a clean shutdown mid-reply leaves the claim open, and the next start finishes the same turn", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    useProvider(double);
    const profile = tempProfile("shutdown");
    cleanups.push(async () => fs.rmSync(profile, { recursive: true, force: true }));
    const pipe = uniqueSocket("shutdown");
    const options = {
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
    };
    const first = createHarnessDaemon(options);
    await first.start();
    const token = readSessionToken(path.join(profile, "session.token"));
    const client = await PipeClient.connect(pipe, token);
    await saveKey(client);
    double.hold(OPENING_REVIEW);
    const opId = "oc-msg-shutdown-0001";
    void client
      .requestEnvelope("chat.send", { project: "m1", target: null, text: HORSE_TINDER_PROMPT, clauses: [] }, opId)
      .catch(() => undefined);
    await double.heldRequest();
    await first.shutdown("test restart");
    double.release();
    await new Promise((resolve) => setTimeout(resolve, 300));

    // Nothing was marked failed or complete by the dying process.
    const afterShutdown = turns(profile).filter((row) => row.op_id === opId);
    expect(afterShutdown.map((row) => `${row.role}:${row.status}`)).toEqual(["user:complete", "assistant:streaming"]);
    expect(claims(profile).filter((row) => row.op_id === opId)).toEqual([
      expect.objectContaining({ released_at: null, attempts: 1 }),
    ]);

    const second = createHarnessDaemon(options);
    cleanups.push(async () => {
      await second.shutdown("test");
    });
    await second.start();
    await waitFor("the assistant turn to complete", () =>
      turns(profile).find((row) => row.op_id === opId && row.role === "assistant" && row.status === "complete"),
    );
    expect(turns(profile).filter((row) => row.op_id === opId)).toHaveLength(2);
    expect(claims(profile).filter((row) => row.op_id === opId)).toEqual([
      expect.objectContaining({ outcome: "complete", attempts: 2 }),
    ]);
  }, 120_000);

  it("never dedupes per-launch counter ids: chat-9001 from two launches makes two turns", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    useProvider(double);
    const profile = tempProfile("counter");
    const pipe = uniqueSocket("counter");
    const daemon = createHarnessDaemon({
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
    cleanups.push(async () => {
      await daemon.shutdown("test");
      fs.rmSync(profile, { recursive: true, force: true });
    });
    await daemon.start();
    const client = await PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token")));
    cleanups.push(async () => client.close());
    await saveKey(client);

    const send = (text: string): Promise<ChatResult> =>
      client.requestEnvelope("chat.send", { project: "m1", target: null, text, clauses: [] }, "chat-9001") as Promise<ChatResult>;
    const one = await send(HORSE_TINDER_PROMPT);
    const two = await send("Also make it work offline.");
    expect(one.turnId).toBeTruthy();
    expect(two.turnId).toBeTruthy();
    expect(two.turnId).not.toBe(one.turnId);
    const users = turns(profile).filter((row) => row.role === "user");
    expect(users.map((row) => row.text)).toEqual([HORSE_TINDER_PROMPT, "Also make it work offline."]);
    expect(turns(profile).every((row) => row.status === "complete")).toBe(true);
  }, 120_000);
});
