// covers: AREA-BOOT — host bridge roundtrip: session.hello advertises host and a model call returns over the pipe
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NamedPipeClient } from "@ef-harness/ipc";
import { inProcessDaemon, uniquePipe, type InProcessDaemonOptions } from "@ef-harness/test-kit";
import { expect, it } from "vitest";
import { sessionTokenPath } from "../../src/bootstrap/paths.js";
import type { ModelGateway } from "../../src/models/model-gateway.js";

it("advertises host capability in session.hello and roundtrips host.register -> host.request -> host.respond", async () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-h2-daemon-"));
  const pipePath = uniquePipe("h2-host");
  // null falls through the daemon's `??` so this boot builds the real gateway wired to its host bridge.
  const kit = await inProcessDaemon({
    profileDir,
    pipePath,
    daemonVersion: "0.0.0-test",
    sandboxTier: "off",
    handshakeMs: 5_000,
    idleMs: 3_600_000,
    simTask: false,
    simStepMs: 1,
    diffNote: "",
    largeDiffBytes: 1,
    probeOnStartup: false,
    modelGateway: null,
  } as InProcessDaemonOptions);
  const daemon = kit.raw;
  const client = new NamedPipeClient({
    pipePath,
    tokenPath: sessionTokenPath(profileDir),
    clientName: "h2-test-host",
    opIdInParams: true,
    requestTimeoutMs: 10_000,
  });
  try {
    await client.start();
    expect(client.connected).toBe(true);
    expect(client.hello?.features).toContain("host");

    const received: Array<{ requestId: string; method: string; params: unknown }> = [];
    client.on("notification", (note: { method?: string; params?: unknown }) => {
      if (note.method !== "host.request") return;
      const p = note.params as { requestId: string; method: string; params: unknown };
      received.push(p);
      void client
        .request("host.respond", {
          requestId: p.requestId,
          ok: true,
          result: {
            text: "Host pipe reply",
            tokens: { input: 50, output: 10, reasoning: 0, cacheRead: 20, cacheWrite: 0 },
            costUsd: 0.001,
          },
        })
        .catch(() => undefined);
    });

    const reg = (await client.request("host.register", { kind: "opencode", capabilities: ["models"] })) as {
      registered: boolean;
      capabilities: string[];
    };
    expect(reg.registered).toBe(true);
    expect(reg.capabilities).toContain("models");

    await client.request("models.roles.set", { roles: { planner: "opencode:anthropic/claude-sonnet-4" } });
    const gateway = (daemon as unknown as { modelGateway: ModelGateway }).modelGateway;
    const reply = await gateway.completeRoleTurn("planner", {
      systemPrompt: "Plan",
      messages: [{ role: "user", text: "Hello pipe" }],
    });

    expect(received).toHaveLength(1);
    expect(received[0]!.method).toBe("models.generate");
    expect(reply.text).toBe("Host pipe reply");
    expect(reply.costMicroUsd).toBe(1_000);
    expect(reply.usage.cacheReadInputTokens).toBe(20);
  } finally {
    client.removeAllListeners();
    await client.close();
    await kit.close();
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }
});
