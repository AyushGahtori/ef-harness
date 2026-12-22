// covers: AREA-PLUGIN — the pipe client against a real daemon process: session.hello, pushed events, and op_id dedupe
import { NamedPipeClient } from "@ef-harness/ipc";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { builtDaemonPresent, startRealDaemon, until, type RealDaemon } from "./support/live.js";

// The fix under test: NamedPipeClient used to be rejected by the real harnessd at `session.hello`, dropped
// every `events.batch` push, and sent `op_id` only in the envelope where harnessd does not read it. These
// assertions read the daemon's own answers: nothing here is a local flag.
describe("NamedPipeClient against a real harnessd process", () => {
  let daemon: RealDaemon;
  let client: NamedPipeClient;
  let folder: string;
  const pushed: { seq: number; type: string }[] = [];

  beforeAll(async () => {
    if (!builtDaemonPresent()) throw new Error("the daemon is not built: run pnpm build, then pnpm --filter @ef-harness/opencode-plugin build");
    daemon = await startRealDaemon({ sim: true });
    client = new NamedPipeClient({ pipePath: daemon.pipePath, tokenPath: daemon.tokenPath, clientName: "pipe-client-live", opIdInParams: true, requestTimeoutMs: 15_000 });
    client.on("events", (batch: { events: { seq: number; type: string }[] }) => pushed.push(...batch.events));
    await client.start();
    // The daemon opens no project on its own, so one is opened here before anything asks about it.
    folder = fs.mkdtempSync(path.join(os.tmpdir(), "ef-pipe-client-"));
    await client.request("project.create", { workspaceDir: folder, title: "Pipe client" }, "pipe-live-create");
  }, 60_000);
  afterAll(async () => {
    await client?.close();
    await daemon?.stop();
    if (folder) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("completes session.hello with the daemon's own pid and feature list", () => {
    expect(client.connected).toBe(true);
    expect(client.hello?.pid).toBe(daemon.pid);
    expect(client.hello?.features).toEqual(expect.arrayContaining(["events", "build.stop"]));
    expect(client.hello?.protocol).toBe("1.1");
  });

  it("delivers events.batch pushes after events.subscribe", async () => {
    // The simulated build runs at boot and is ACCEPTED before this test subscribes, so a build.start now changes
    // nothing. Subscribing from seq 0 replays the boot-time outbox: the batch pump must deliver it over the pipe.
    const snapshot = (await client.request("snapshot.get", {})) as { as_of_seq: number; stream_epoch: number };
    const sub = (await client.request("events.subscribe", { since_seq: 0, stream_epoch: snapshot.stream_epoch })) as { status: string };
    expect(sub.status).toBe("live");
    await until("a pushed event", () => pushed.length > 0, 10_000);
    // The first one is a replay of something from before the snapshot; later events may follow it live.
    expect(pushed[0]?.seq).toBeGreaterThan(0);
    expect(pushed[0]?.seq).toBeLessThanOrEqual(snapshot.as_of_seq);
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
