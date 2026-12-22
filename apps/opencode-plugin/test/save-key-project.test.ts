import { describe, expect, it } from "vitest";
import type { HarnessdClient } from "../src/server/harnessd/client.js";
import { DiscoveryFlow } from "../src/server/discovery-controls.js";
import { createRpcHandlers, type RpcHandlerPorts } from "../src/server/rpc-handlers.js";
import { keyOutcomeText } from "../src/gui/key-outcome.js";

// BUG-043: a key is saved under the open folder's project, never a fixed "m1", and a failed save says why.

interface Call {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function handlersWith(options: {
  projectId: string | null;
  saveKeyReply?: unknown;
  ensureProjectError?: Error;
  saveKeyError?: Error;
}) {
  const calls: Call[] = [];
  const client = {
    connected: true,
    sequence: 1,
    call: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      if (method === "connections.saveKey") {
        if (options.saveKeyError) throw options.saveKeyError;
        return options.saveKeyReply ?? { outcome: "saved" };
      }
      return {};
    },
  };
  const ports = {
    client,
    projects: { projectId: options.projectId, project: null, sessionIDs: new Set<string>() },
    log: () => undefined,
    directory: "C:/work/app",
    ensureProject: async () => {
      if (options.ensureProjectError) throw options.ensureProjectError;
      return {};
    },
    discovery: new DiscoveryFlow({ client: client as unknown as HarnessdClient, log: () => undefined }),
  } as unknown as RpcHandlerPorts;
  return { handlers: createRpcHandlers(ports), calls };
}

describe("saveKey names the open project", () => {
  it("sends the open folder's project id, not m1, and returns the outcome", async () => {
    const { handlers, calls } = handlersWith({ projectId: "proj-folder" });

    const reply = await handlers.saveKey({ provider: "openai", rawKey: " sk-test-1 " });

    expect(reply).toEqual({ outcome: "saved" });
    const save = calls.find((call) => call.method === "connections.saveKey");
    expect(save?.params).toMatchObject({ projectId: "proj-folder", provider: "openai", rawKey: "sk-test-1" });
    expect(JSON.stringify(calls)).not.toContain('"m1"');
  });

  it("falls back to the global vault when no folder project is open yet", async () => {
    const { handlers, calls } = handlersWith({
      projectId: null,
      ensureProjectError: new Error("There is no EF project in this folder yet. Send a message and EF asks where it should go."),
    });

    const reply = await handlers.saveKey({ provider: "deepseek", rawKey: "sk-test-1" });

    expect(reply).toEqual({ outcome: "saved" });
    const save = calls.find((call) => call.method === "connections.saveKey");
    expect(save?.params).toMatchObject({ projectId: "global", provider: "deepseek", rawKey: "sk-test-1" });
    expect(JSON.stringify(calls)).not.toContain('"m1"');
  });

  it("returns a readable failed outcome and redacts the key when the daemon call throws", async () => {
    const { handlers } = handlersWith({
      projectId: "proj-folder",
      saveKeyError: new Error("pipe closed while sending sk-secret-999"),
    });

    const reply = await handlers.saveKey({ provider: "deepseek", rawKey: "sk-secret-999" });

    expect(reply).toEqual({ outcome: "failed", message: "Not saved: pipe closed while sending [redacted]" });
    expect(JSON.stringify(reply)).not.toContain("sk-secret-999");
  });

  it("passes the daemon's readable message through with a failed outcome, and never the key", async () => {
    const { handlers } = handlersWith({
      projectId: "proj-folder",
      saveKeyReply: { outcome: "failed", message: "Not saved: the vault is locked" },
    });

    const reply = await handlers.saveKey({ provider: "openai", rawKey: "sk-test-1" });

    expect(reply).toEqual({ outcome: "failed", message: "Not saved: the vault is locked" });
    expect(JSON.stringify(reply)).not.toContain("sk-test-1");
  });
});

describe("keyOutcomeText", () => {
  it("says saved on a save, and shows the daemon's message for a failed one", () => {
    expect(keyOutcomeText({ outcome: "saved" })).toBe("saved");
    expect(keyOutcomeText({ outcome: "failed", message: "Not saved: the vault is locked" })).toBe("Not saved: the vault is locked");
    expect(keyOutcomeText({ outcome: "rejected" })).toBe("rejected");
    expect(keyOutcomeText(undefined)).toBe("saved");
  });
});
