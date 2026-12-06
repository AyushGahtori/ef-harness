import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveConfig } from "../src/server/config.js";
import { HarnessdClient } from "../src/server/harnessd/client.js";
import {
  GATEWAY_AGENT_ID,
  HostModelGateway,
  registerGatewayAgent,
  type GatewayPluginContext,
  type GatewaySessionContext,
} from "../src/server/models.js";
import { builtDaemonPresent, daemonMain, sleep, until } from "./support/live.js";

const quiet = (): void => undefined;

function createPluginSessionDouble() {
  let seq = 0;
  const created: Array<{ id: string; parentID?: string | null; agent?: string | null; permissions?: unknown }> = [];
  const forked: Array<{ id: string; from: string }> = [];
  const contextObserved: Array<{ sessionID: string; agent: string; systemCount: number; messageCount: number; toolsCount: number }> = [];
  let gateway: HostModelGateway | undefined;

  const ctx: GatewayPluginContext = {
    location: { directory: "C:\\work\\test-repo" },
    agent: {
      transform: async (cb) => {
        cb({ update: () => undefined });
      },
    },
    session: {
      create: async (input) => {
        seq += 1;
        const id = `oc-sess-${seq}`;
        created.push({ id, parentID: input.parentID ?? null, agent: input.agent ?? null, permissions: input.permissions });
        return { id };
      },
      fork: async (input) => {
        seq += 1;
        const id = `oc-fork-${seq}`;
        forked.push({ id, from: input.sessionID });
        return { id };
      },
      generate: async (input) => {
        const hookEvent: GatewaySessionContext = {
          sessionID: input.sessionID,
          agent: GATEWAY_AGENT_ID,
          system: [],
          messages: [],
          tools: { bash: { description: "should be cleared" } },
          options: {},
        };
        gateway?.applyContext(hookEvent);
        contextObserved.push({
          sessionID: hookEvent.sessionID,
          agent: hookEvent.agent,
          systemCount: hookEvent.system.length,
          messageCount: hookEvent.messages.length,
          toolsCount: Object.keys(hookEvent.tools).length,
        });
        return {
          text: `echo:${input.prompt}`,
          tokens: { input: 100, output: 25, reasoning: 5, cache: { read: 80, write: 10 } },
          cost: 0.0042,
        };
      },
    },
  };

  return {
    ctx,
    created,
    forked,
    contextObserved,
    attachGateway: (g: HostModelGateway) => {
      gateway = g;
    },
  };
}

describe("HostModelGateway hidden-session mapping and context hook", () => {
  it("creates a hidden tool-less session, forks sibling lineages, and injects PromptLayout", async () => {
    const dbl = createPluginSessionDouble();
    await registerGatewayAgent(dbl.ctx);
    const gateway = new HostModelGateway(dbl.ctx, quiet);
    dbl.attachGateway(gateway);

    const first = await gateway.generate({
      role: "planner",
      providerID: "anthropic",
      modelID: "claude-sonnet-4",
      lineageKey: "proj1:planner",
      layout: {
        role: "Planner role",
        stageGuide: "Return JSON",
        snapshot: { revision: "r1", body: { goal: "ship" } },
        history: [],
        volatile: [{ role: "user", text: "Plan step 1" }],
      },
    });
    expect(first.text).toBe("echo:Plan step 1");
    expect(first.sessionId).toBe("oc-sess-1");
    expect(first.tokens).toEqual({ input: 100, output: 25, reasoning: 5, cacheRead: 80, cacheWrite: 10 });
    expect(first.costUsd).toBe(0.0042);
    expect(dbl.created[0]?.agent).toBe(GATEWAY_AGENT_ID);
    expect(dbl.contextObserved[0]).toEqual({
      sessionID: "oc-sess-1",
      agent: GATEWAY_AGENT_ID,
      systemCount: 2,
      messageCount: 2,
      toolsCount: 0,
    });

    const sibling = await gateway.generate({
      role: "worker",
      providerID: "anthropic",
      modelID: "claude-sonnet-4",
      lineageKey: "proj1:worker",
      layout: {
        role: "Worker role",
        stageGuide: "Edit files",
        history: [],
        volatile: [{ role: "user", text: "Run task 1" }],
      },
    });
    expect(sibling.sessionId).toBe("oc-fork-2");
    expect(dbl.forked).toEqual([{ id: "oc-fork-2", from: "oc-sess-1" }]);
  });
});

describe.skipIf(!builtDaemonPresent())("Reverse channel H2 over real harnessd pipe", () => {
  let profileDir: string;
  let pipePath: string;
  let tokenPath: string;
  let daemonProc: ReturnType<typeof spawn>;
  let client: HarnessdClient;

  beforeAll(async () => {
    profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plugin-h2-"));
    pipePath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\ef-plugin-h2-${crypto.randomUUID().slice(0, 8)}`
        : path.join(profileDir, "harnessd.sock");
    tokenPath = path.join(profileDir, "session.token");
    daemonProc = spawn(process.execPath, [daemonMain], {
      env: {
        ...process.env,
        EF_HARNESS_PROFILE: profileDir,
        EF_HARNESS_PIPE: pipePath,
        EF_HARNESS_IDLE_MS: "60000",
      },
      stdio: "ignore",
    });
    await until("daemon ready", () => fs.existsSync(path.join(profileDir, "harnessd.ready.json")) && fs.existsSync(tokenPath), 30_000);
    const config = resolveConfig({}, { EF_HARNESS_PROFILE: profileDir, EF_HARNESS_PIPE: pipePath }, [process.cwd()]);
    client = new HarnessdClient(config, quiet);
    await client.connect();
  }, 45_000);

  afterAll(async () => {
    await client?.close();
    daemonProc?.kill("SIGTERM");
    await sleep(300);
    fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("registers as host and answers host.register / host.respond against real harnessd", async () => {
    const reg = (await client.call("host.register", { kind: "opencode", capabilities: ["models"] })) as {
      registered: boolean;
      capabilities: string[];
    };
    expect(reg.registered).toBe(true);
    expect(reg.capabilities).toContain("models");

    const ack = (await client.call("host.respond", { requestId: "nonexistent-id", ok: true, result: {} })) as {
      accepted: boolean;
      reason?: string;
    };
    expect(ack).toEqual({ accepted: false, reason: "unknown_or_expired" });

    await until("client connected", () => client.connected, 5_000);
  });
});
