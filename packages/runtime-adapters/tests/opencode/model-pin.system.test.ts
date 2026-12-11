// covers: AREA-RUNTIME — opencoderuntimeadapter model pin
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryBudgetLedger, InMemoryCheckpointStore, OpenCodeRuntimeAdapter } from "../../src/opencode/index.js";
import type { ProviderConnection, StartSessionSpec } from "../../src/opencode/index.js";

const fake = fileURLToPath(new URL("./fake-opencode-acp.mjs", import.meta.url));
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

function layout(): { worktree: string; configDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-pin-"));
  roots.push(root);
  const worktree = path.join(root, "wt");
  const configDir = path.join(root, "cfg");
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  return { worktree, configDir };
}

function connection(overrides: Partial<ProviderConnection> = {}): ProviderConnection {
  return {
    connectionId: "conn-pin",
    provider: "openai",
    model: "gpt-test",
    baseUrl: "http://127.0.0.1:18080/v1",
    apiKey: "provider-key-pin",
    paid: true,
    ...overrides,
  };
}

function spec(paths: { worktree: string; configDir: string }, model: ProviderConnection): StartSessionSpec {
  return {
    attemptId: "attempt-pin",
    taskId: "task-pin",
    worktreePath: paths.worktree,
    configDir: paths.configDir,
    brief: "Reply with the single word ok.",
    writeScope: ["src/**"],
    mustChecklist: [],
    pinnedBaseCommitSha: "abc123",
    contextCeilingTokens: 10_000,
    connection: model,
    mcp: { url: "http://127.0.0.1:19777/mcp", bearerToken: "attempt-bearer-pin" },
  };
}

function adapter(): OpenCodeRuntimeAdapter {
  return new OpenCodeRuntimeAdapter({
    binaryPath: fake,
    ledger: new InMemoryBudgetLedger(),
    checkpoints: new InMemoryCheckpointStore(),
    connection: connection(),
    hostEnv: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  });
}

async function rejection(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (caught: Error & { code?: string }) => caught,
  );
}

describe("OpenCodeRuntimeAdapter model pin", () => {
  it("pins the configured provider/model on the session, so the turn runs on that model", async () => {
    const a = adapter();
    const paths = layout();
    const started = await a.startSession(spec(paths, connection()));
    // The fake answers with the model the session is pinned to; the binary's own default would be a different model.
    await a.sendTurn(started.sessionId, "MODE:echo-model");
    const text = a
      .inspect(started.sessionId)
      .events.filter((event) => event.type === "assistant_delta")
      .map((event) => (event.type === "assistant_delta" ? event.text : ""))
      .join("");
    expect(text).toBe("openai/gpt-test");
    await a.terminate(started.sessionId);
    await a.dispose();
  });

  it("fails with model_not_configured when the connection has no model, and never falls back", async () => {
    const a = adapter();
    const error = await rejection(a.startSession(spec(layout(), connection({ model: "   " }))));
    expect(error.code).toBe("model_not_configured");
    expect(error.message).toContain("no model is configured for provider openai");
    await a.dispose();
  });

  it("fails with model_pin_failed when the binary does not know the configured model, and never falls back", async () => {
    const a = adapter();
    const error = await rejection(a.startSession(spec(layout(), connection({ model: "not-in-catalog" }))));
    expect(error.code).toBe("model_pin_failed");
    expect(error.message).toContain("could not pin model openai/not-in-catalog");
    expect(error.message).toContain("model not found: openai/not-in-catalog");
    await a.dispose();
  });

  it("pins a second provider's model the same way", async () => {
    const a = adapter();
    const started = await a.startSession(spec(layout(), connection({ provider: "ollama", model: "llama", baseUrl: "http://127.0.0.1:11434/v1" })));
    await a.sendTurn(started.sessionId, "MODE:echo-model");
    const text = a
      .inspect(started.sessionId)
      .events.filter((event) => event.type === "assistant_delta")
      .map((event) => (event.type === "assistant_delta" ? event.text : ""))
      .join("");
    expect(text).toBe("ollama/llama");
    await a.terminate(started.sessionId);
    await a.dispose();
  });
});
