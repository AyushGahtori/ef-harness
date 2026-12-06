import { NamedPipeClient } from "@ef-harness/ipc";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { builtDaemonPresent, startRealDaemon, until, type RealDaemon } from "./support/live.js";

// The fix under test: NamedPipeClient used to be rejected by the real harnessd at `session.hello`, dropped
// every `events.batch` push, and sent `op_id` only in the envelope where harnessd does not read it. These
// assertions read the daemon's own answers: nothing here is a local flag.
describe.skipIf(!builtDaemonPresent())("NamedPipeClient against a real harnessd process", () => {
  let daemon: RealDaemon;
  let client: NamedPipeClient;
  const pushed: { seq: number; type: string }[] = [];

  beforeAll(async () => {
    daemon = await startRealDaemon({ sim: true });
    client = new NamedPipeClient({ pipePath: daemon.pipePath, tokenPath: daemon.tokenPath, clientName: "pipe-client-live", opIdInParams: true, requestTimeoutMs: 15_000 });
    client.on("events", (batch: { events: { seq: number; type: string }[] }) => pushed.push(...batch.events));
    await client.start();
  }, 60_000);
  afterAll(async () => {
    await client?.close();
    await daemon?.stop();
  });

  it("completes session.hello with the daemon's own pid and feature list", () => {
    expect(client.connected).toBe(true);
    expect(client.hello?.pid).toBe(daemon.pid);
    expect(client.hello?.features).toEqual(expect.arrayContaining(["events", "build.stop"]));
    expect(client.hello?.protocol).toBe("1.1");
  });

  it("delivers events.batch pushes after events.subscribe", async () => {
    const snapshot = (await client.request("snapshot.get", {})) as { as_of_seq: number; stream_epoch: number };
    const sub = (await client.request("events.subscribe", { since_seq: snapshot.as_of_seq, stream_epoch: snapshot.stream_epoch })) as { status: string };
    expect(sub.status).toBe("live");
    await client.request("build.start", {}, "pipe-live-start-1");
    await until("a pushed event", () => pushed.length > 0, 10_000);
    expect(pushed[0]?.seq).toBeGreaterThan(snapshot.as_of_seq);
    const seqs = pushed.map((event) => event.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it("sends op_id in params, so a mutating call is accepted and a repeat is deduplicated by the daemon", async () => {
    const first = (await client.request("build.stop", {}, "pipe-live-stop-1")) as Record<string, unknown>;
    const again = (await client.request("build.stop", {}, "pipe-live-stop-1")) as Record<string, unknown>;
    expect(again).toEqual(first);
    await expect(client.request("build.stop", {})).rejects.toThrow(/op_id required/);
  });
});
