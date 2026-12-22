// covers: AREA-DB — mid-reply durability without a second harnessd boot
import fs from "node:fs";
import path from "node:path";
import { TelemetryDb } from "@ef-harness/db";
import { inProcessDaemon, type TestDaemon } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it } from "vitest";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { PipeClient } from "../bootstrap/pipe-client.js";
import { tempProfile } from "../bootstrap/support.js";
import { HORSE_TINDER_PROMPT, startProviderDouble, type ProviderDouble } from "./provider-double.js";
import { claims, turns, uniqueSocket, waitFor } from "./support.js";

interface ChatResult {
  readonly accepted?: boolean;
  readonly reply?: string | null;
  readonly turnId?: string | null;
}

const OPENING_REVIEW = "prompt_id: opening-review@1";
const savedEnv = { base: process.env.EF_HARNESS_CHAT_BASE_URL, vault: process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT };

async function openDurable(
  profile: string,
  pipe: string,
  double: ProviderDouble,
): Promise<{ stop: () => Promise<void>; connect: () => Promise<PipeClient> }> {
  const telemetry = TelemetryDb.open({ filePath: path.join(profile, "telemetry-loopback.db") });
  const kit: TestDaemon = await inProcessDaemon({
    profileDir: profile,
    pipePath: pipe,
    probeOnStartup: false,
    simTask: false,
    diffNote: "durable test",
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
  await kit.hello();
  return {
    stop: async () => {
      await kit.close();
      telemetry.close();
    },
    connect: () => PipeClient.connect(pipe, readSessionToken(path.join(profile, "session.token"))),
  };
}

/** Chat needs an open folder, so each case opens one first and uses its id. */
async function openProject(client: PipeClient, profile: string): Promise<string> {
  const created = (await client.request("project.create", { workspaceDir: path.join(profile, "workspaces", "app"), title: "App" })) as {
    project: { projectId: string };
  };
  return created.project.projectId;
}

describe("durable chat turns (in-process)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
    if (savedEnv.base === undefined) delete process.env.EF_HARNESS_CHAT_BASE_URL;
    else process.env.EF_HARNESS_CHAT_BASE_URL = savedEnv.base;
    if (savedEnv.vault === undefined) delete process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT;
    else process.env.EF_HARNESS_TEST_PLAINTEXT_VAULT = savedEnv.vault;
  });

  it("killing the client mid-reply and retrying the same op id joins the running call: one turn, one model run", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    const profile = tempProfile("clientkill");
    cleanups.push(async () => fs.rmSync(profile, { recursive: true, force: true }));
    const pipe = uniqueSocket("clientkill");
    const harness = await openDurable(profile, pipe, double);
    cleanups.push(() => harness.stop());
    const clientA = await harness.connect();

    double.hold(OPENING_REVIEW);
    const opId = "oc-msg-clientkill-0001";
    const project = await openProject(clientA, profile);
    const params = { project, target: null, text: HORSE_TINDER_PROMPT, clauses: [] };
    void clientA.requestEnvelope("chat.send", params, opId).catch(() => undefined);
    await double.heldRequest();
    clientA.close();

    const clientB = await harness.connect();
    cleanups.push(async () => clientB.close());
    const retry = clientB.requestEnvelope("chat.send", params, opId) as Promise<ChatResult>;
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
  });

  it("a clean shutdown mid-reply leaves the claim open, and the next start finishes the same turn", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    const profile = tempProfile("shutdown");
    cleanups.push(async () => fs.rmSync(profile, { recursive: true, force: true }));
    const pipe = uniqueSocket("shutdown");
    const first = await openDurable(profile, pipe, double);
    const client = await first.connect();
    double.hold(OPENING_REVIEW);
    const opId = "oc-msg-shutdown-0001";
    const project = await openProject(client, profile);
    void client
      .requestEnvelope("chat.send", { project, target: null, text: HORSE_TINDER_PROMPT, clauses: [] }, opId)
      .catch(() => undefined);
    await double.heldRequest();
    await first.stop();
    double.release();
    await waitFor("the assistant turn to stay open after shutdown", () =>
      turns(profile).find((row) => row.op_id === opId && row.role === "assistant" && row.status === "streaming"),
    );

    const afterShutdown = turns(profile).filter((row) => row.op_id === opId);
    expect(afterShutdown.map((row) => `${row.role}:${row.status}`)).toEqual(["user:complete", "assistant:streaming"]);
    expect(claims(profile).filter((row) => row.op_id === opId)).toEqual([
      expect.objectContaining({ released_at: null, attempts: 1 }),
    ]);

    const second = await openDurable(profile, pipe, double);
    cleanups.push(() => second.stop());
    await waitFor("the assistant turn to complete", () =>
      turns(profile).find((row) => row.op_id === opId && row.role === "assistant" && row.status === "complete"),
    );
    expect(turns(profile).filter((row) => row.op_id === opId)).toHaveLength(2);
    expect(claims(profile).filter((row) => row.op_id === opId)).toEqual([
      expect.objectContaining({ outcome: "complete", attempts: 2 }),
    ]);
  });

  it("never dedupes per-launch counter ids: chat-9001 from two launches makes two turns", async () => {
    const double = await startProviderDouble();
    cleanups.push(() => double.close());
    const profile = tempProfile("counter");
    cleanups.push(async () => fs.rmSync(profile, { recursive: true, force: true }));
    const pipe = uniqueSocket("counter");
    const harness = await openDurable(profile, pipe, double);
    cleanups.push(() => harness.stop());
    const client = await harness.connect();
    cleanups.push(async () => client.close());

    const project = await openProject(client, profile);
    const send = (text: string): Promise<ChatResult> =>
      client.requestEnvelope("chat.send", { project, target: null, text, clauses: [] }, "chat-9001") as Promise<ChatResult>;
    const one = await send(HORSE_TINDER_PROMPT);
    const two = await send("Also make it work offline.");
    expect(one.turnId).toBeTruthy();
    expect(two.turnId).toBeTruthy();
    expect(two.turnId).not.toBe(one.turnId);
    const users = turns(profile).filter((row) => row.role === "user");
    expect(users.map((row) => row.text)).toEqual([HORSE_TINDER_PROMPT, "Also make it work offline."]);
    expect(turns(profile).every((row) => row.status === "complete")).toBe(true);
  });
});