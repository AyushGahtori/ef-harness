import { describe, expect, it, vi } from "vitest";
import { DiscoveryFlow } from "../src/server/discovery-controls.js";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { ProjectMap } from "../src/server/project-map.js";
import { createRpcHandlers, type RpcHandlerPorts } from "../src/server/rpc-handlers.js";
import { EfTurns, type Storage } from "../src/server/turn.js";

// B4.1: chat.send and the discovery calls carry the chat thread (the EF session) they are for.

const noopLog = () => undefined;

function memoryStorage(): Storage {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => map.get(key),
    set: async (key, value) => {
      map.set(key, value);
    },
  };
}

function recordingClient() {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = {
    connected: true,
    sequence: 1,
    projectScope: null,
    call: vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "projects.summary") {
        return { projects: [{ projectId: "proj-1", workspaceDir: "/repo", title: "Repo", phase: "discovering" }] };
      }
      if (method === "chat.send") return { accepted: true, reply: "ok" };
      return {};
    }),
    on: vi.fn(),
    off: vi.fn(),
    registerHost: vi.fn(),
  };
  return { client: client as unknown as HarnessdClient, calls };
}

describe("threadId on chat.send", () => {
  it("names the EF session the message came from", async () => {
    const { client, calls } = recordingClient();
    const turns = new EfTurns(client, new ProjectMap(client, "/repo", noopLog), memoryStorage(), noopLog);

    await turns.userText("ses-42", "hello", "op-1");

    const send = calls.find((call) => call.method === "chat.send");
    expect(send?.params).toMatchObject({ text: "hello", threadId: "ses-42" });
  });
});

describe("threadId on the window's discovery answer", () => {
  it("carries the most recent EF session of the folder when the window has none in scope", async () => {
    const { client, calls } = recordingClient();
    const projects = new ProjectMap(client, "/repo", noopLog);
    projects.noteSession("ses-7");
    const ports = {
      client,
      projects,
      log: noopLog,
      directory: "/repo",
      ensureProject: async () => ({}),
      discovery: new DiscoveryFlow({ client, log: noopLog }),
    } as unknown as RpcHandlerPorts;

    await createRpcHandlers(ports).changeAnswer({ criterionId: "auth", freeText: "Email" });

    const answer = calls.find((call) => call.method === "discovery.answer");
    expect(answer?.params).toMatchObject({ questionId: "auth", freeText: "Email", threadId: "ses-7" });
  });

  it("omits threadId when no EF session has been seen", async () => {
    const { client, calls } = recordingClient();
    const ports = {
      client,
      projects: new ProjectMap(client, "/repo", noopLog),
      log: noopLog,
      directory: "/repo",
      ensureProject: async () => ({}),
      discovery: new DiscoveryFlow({ client, log: noopLog }),
    } as unknown as RpcHandlerPorts;

    await createRpcHandlers(ports).changeAnswer({ criterionId: "auth", freeText: "Email" });

    const answer = calls.find((call) => call.method === "discovery.answer");
    expect(answer?.params).not.toHaveProperty("threadId");
  });
});

describe("threadId on the discovery controls", () => {
  it("uses the thread named for the call, else the folder's recent session", async () => {
    const { client, calls } = recordingClient();
    let recent: string | undefined = "ses-recent";
    const flow = new DiscoveryFlow({ client, log: noopLog, recentThread: () => recent });

    await flow.acceptRecommended();
    await flow.setStage("prototype", "ses-named");
    recent = undefined;
    await flow.setAutopilot(true);

    const accept = calls.find((call) => call.method === "discovery.acceptRecommended");
    const stage = calls.find((call) => call.method === "discovery.setStage");
    expect(accept?.params).toMatchObject({ threadId: "ses-recent" });
    expect(stage?.params).toMatchObject({ stage: "prototype", threadId: "ses-named" });
    const autopilot = calls.filter((call) => call.method === "discovery.autopilot").at(-1);
    expect(autopilot?.params).not.toHaveProperty("threadId");
  });
});
