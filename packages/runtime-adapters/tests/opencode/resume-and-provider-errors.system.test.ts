// covers: AREA-RUNTIME — opencoderuntimeadapter resume
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { AcpRpcError, OpenCodeAdapterError } from "../../src/opencode/errors.js";
import { PROVIDER_ERROR, PROVIDER_UNREACHABLE, providerFailure } from "../../src/opencode/provider-failure.js";
import { InMemoryBudgetLedger, InMemoryCheckpointStore, OpenCodeRuntimeAdapter, parsePromptUsage } from "../../src/opencode/index.js";
import type { ProviderConnection, StartSessionSpec } from "../../src/opencode/index.js";

const fake = fileURLToPath(new URL("./fake-opencode-acp.mjs", import.meta.url));
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

function layout(): { worktree: string; configDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-resume-"));
  roots.push(root);
  const worktree = path.join(root, "wt");
  const configDir = path.join(root, "cfg");
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return { worktree, configDir };
}

function openai(): ProviderConnection {
  return {
    connectionId: "conn-openai",
    provider: "openai",
    model: "gpt-test",
    baseUrl: "http://127.0.0.1:18080/v1",
    apiKey: "provider-key-openai",
    paid: true,
  };
}

function spec(paths: { worktree: string; configDir: string }): StartSessionSpec {
  return {
    attemptId: "attempt-resume",
    taskId: "task-resume",
    worktreePath: paths.worktree,
    configDir: paths.configDir,
    brief: "Reply with the single word ok.",
    writeScope: ["src/**"],
    mustChecklist: ["MUST keep the pinned checklist"],
    pinnedBaseCommitSha: "abc123",
    contextCeilingTokens: 10_000,
    connection: openai(),
    mcp: { url: "http://127.0.0.1:19777/mcp", bearerToken: "attempt-bearer-resume" },
  };
}

function adapter(): OpenCodeRuntimeAdapter {
  return new OpenCodeRuntimeAdapter({
    binaryPath: fake,
    ledger: new InMemoryBudgetLedger(),
    checkpoints: new InMemoryCheckpointStore(),
    connection: openai(),
    hostEnv: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  });
}

describe("OpenCodeRuntimeAdapter resume", () => {
  it("resumes a live session through session/load and returns supported true", async () => {
    const a = adapter();
    const started = await a.startSession(spec(layout()));
    // The fake rejects session/load without mcpServers, so a supported result also proves the request shape.
    const resumed = await a.resume(started.sessionId, { nativeSessionId: started.sessionId, delta: "none" });
    expect(resumed).toMatchObject({ supported: true, sessionId: started.sessionId, fallback: "none", reason: "loaded" });
    await a.terminate(started.sessionId);
    await a.dispose();
  });

  it("falls back to a labeled fresh session for an unknown checkpoint, with the binary's reason", async () => {
    const a = adapter();
    const started = await a.startSession(spec(layout()));
    const resumed = await a.resume(started.sessionId, "missing");
    expect(resumed.supported).toBe(false);
    expect(resumed.fallback).toBe("fresh_session_labeled_wip");
    expect(resumed.reason).toContain("session not found");
    await a.terminate(started.sessionId);
    await a.dispose();
  });
});

describe("OpenCodeRuntimeAdapter provider failures", () => {
  it("surfaces an unreachable provider as a typed error and records it on the event stream", async () => {
    const a = adapter();
    const started = await a.startSession(spec(layout()));
    const error = await a.sendTurn(started.sessionId, "MODE:provider-down").then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(OpenCodeAdapterError);
    expect((error as OpenCodeAdapterError).code).toBe(PROVIDER_UNREACHABLE);
    expect((error as Error).message).toMatch(/^model provider unreachable: openai \(Can't reach 127\.0\.0\.1/);
    const seen = a.inspect(started.sessionId).events;
    expect(seen).toContainEqual(expect.objectContaining({ type: "session_error", message: (error as Error).message }));
    expect(seen.some((event) => event.type === "turn_completed")).toBe(false);
    await a.terminate(started.sessionId);
    await a.dispose();
  });

  it("maps the binary's authentication-required reply to the same typed error and keeps its detail", async () => {
    const a = adapter();
    const started = await a.startSession(spec(layout()));
    const error = await a.sendTurn(started.sessionId, "MODE:provider-auth").then(
      () => null,
      (caught: unknown) => caught,
    );
    expect((error as OpenCodeAdapterError).code).toBe(PROVIDER_UNREACHABLE);
    expect((error as Error).message).toContain("model provider unreachable: openai");
    expect((error as Error).message).toContain("Authentication required: provider authentication required");
    await a.terminate(started.sessionId);
    await a.dispose();
  });

  it("reports the output tokens carried by the prompt reply in the usage receipt", async () => {
    const a = adapter();
    const started = await a.startSession(spec(layout()));
    const turn = await a.sendTurn(started.sessionId, "MODE:prompt-usage");
    expect(turn.stopReason).toBe("end_turn");
    const usage = await a.usage(started.sessionId);
    expect(usage).toMatchObject({ outputTokens: 4, inputTokens: 10, cacheReadTokens: 3, reasoningTokens: 1 });
    await a.terminate(started.sessionId);
    await a.dispose();
  });
});

describe("providerFailure", () => {
  it("classifies a provider.transport reply as unreachable and names the provider", () => {
    const error = providerFailure(
      new AcpRpcError("Can't reach 127.0.0.1. Check the network connection.", -32603, { errorName: "provider.transport" }),
      "openai",
    );
    expect(error?.code).toBe(PROVIDER_UNREACHABLE);
    expect(error?.message).toBe("model provider unreachable: openai (Can't reach 127.0.0.1. Check the network connection.)");
  });

  it("classifies authentication-required as unreachable and keeps the explanation that it cannot be told apart", () => {
    const error = providerFailure(
      new AcpRpcError("Authentication required: provider authentication required", -32000, {}),
      "openai",
    );
    expect(error?.code).toBe(PROVIDER_UNREACHABLE);
    expect(error?.message).toContain("unreachable endpoint and a rejected key look the same");
  });

  it("classifies other provider.* errors as provider_error, not unreachable", () => {
    const error = providerFailure(new AcpRpcError("upstream 500", -32603, { errorName: "provider.internal" }), "openai");
    expect(error?.code).toBe(PROVIDER_ERROR);
    expect(error?.message).toBe("model provider failed: openai (provider.internal: upstream 500)");
  });

  it("returns null for anything that is not a provider failure", () => {
    expect(providerFailure(new AcpRpcError("Invalid params", -32602, {}), "openai")).toBeNull();
    expect(providerFailure(new Error("socket closed"), "openai")).toBeNull();
  });
});

describe("parsePromptUsage", () => {
  it("reads the prompt reply's usage and returns null when there is none", () => {
    expect(parsePromptUsage({ stopReason: "end_turn" })).toBeNull();
    expect(
      parsePromptUsage({
        stopReason: "end_turn",
        usage: { inputTokens: 291, outputTokens: 2, cachedReadTokens: 14336, thoughtTokens: 34 },
      }),
    ).toEqual({ input: 291, output: 2, cacheRead: 14336, cacheWrite: 0, reasoning: 34 });
  });
});
