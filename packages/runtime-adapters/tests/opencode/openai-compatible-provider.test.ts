// covers: AREA-RUNTIME — openai-compatible custom provider
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OpenCodeConfigGenerator, providerEnv, type ProviderConnection } from "../../src/opencode/index.js";

// The custom "openai-compatible" provider: a loopback chat-completions endpoint reached through the native
// @ai-sdk/openai-compatible package. The model is declared in config, and the key is read from the child environment
// through {env:...}, so it is never written into opencode.json.
const generator = new OpenCodeConfigGenerator();
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function input(overrides: Partial<ProviderConnection> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "oc-compat-"));
  roots.push(root);
  const worktree = path.join(root, "wt");
  const configDir = path.join(root, "cfg");
  fs.mkdirSync(worktree, { recursive: true });
  fs.mkdirSync(configDir, { recursive: true });
  const connection: ProviderConnection = {
    connectionId: "conn-compatible",
    provider: "openai-compatible",
    model: "double-model",
    baseUrl: "http://127.0.0.1:18081/v1",
    apiKey: "compat-placeholder-key-149",
    paid: false,
    ...overrides,
  };
  return {
    configDir,
    worktreePath: worktree,
    mode: "wrapped" as const,
    connection,
    mcp: { url: "http://127.0.0.1:19778/mcp", bearerToken: "attempt-bearer-149" },
  };
}

describe("openai-compatible custom provider", () => {
  it("declares the model in config through the native compatible package, with the key as an env reference", () => {
    const generated = generator.generate(input());
    const text = JSON.stringify(generated.document);
    expect(generated.document.model).toBe("openai-compatible/double-model");
    const provider = generated.document.provider["openai-compatible"] as {
      npm: string;
      options: { baseURL: string; apiKey: string };
      models: Record<string, unknown>;
    };
    expect(provider.npm).toBe("@ai-sdk/openai-compatible");
    expect(provider.options.baseURL).toBe("http://127.0.0.1:18081/v1");
    expect(provider.options.apiKey).toBe("{env:EF_OPENAI_COMPATIBLE_API_KEY}");
    expect(Object.keys(provider.models)).toEqual(["double-model"]);
    expect(text).not.toContain("compat-placeholder-key-149");
  });

  it("passes the key to the child environment under the name the config references", () => {
    const env = providerEnv(input().connection);
    expect(env).toEqual({ EF_OPENAI_COMPATIBLE_API_KEY: "compat-placeholder-key-149" });
  });

  it("refuses a non-loopback endpoint for the custom provider", () => {
    expect(() => generator.generate(input({ baseUrl: "https://api.example.com/v1" }))).toThrow(/loopback/);
  });

  it("keeps the built-in openai route unchanged", () => {
    const generated = generator.generate(input({ provider: "openai", model: "gpt-test", apiKey: "openai-placeholder-149", baseUrl: "http://127.0.0.1:18082/v1" }));
    expect(generated.document.provider.openai).toEqual({ settings: { baseURL: "http://127.0.0.1:18082/v1" } });
    expect(generated.document.model).toBe("openai/gpt-test");
  });
});
