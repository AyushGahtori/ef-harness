// covers: AREA-CONN — subscription turns send the prompt-cache lineage the way OpenCode does
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WindowsDpapiSecretsVault } from "@ef-harness/governor";
import { promptCacheKeyOf } from "@ef-harness/worker-loop";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runGitHubCopilotTurn, runOpenAiSiwcTurn } from "../../src/connections/native-oauth-turn.js";
import type { ConnectionKeyContext } from "../../src/connections/usage-and-keys.js";

const secrets = new Map<string, string>();
const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-oauth-cache-"));

// A spy, not a module mock: the fast tier shares modules between files, so a mocked vault would reach the others.
beforeEach(() => {
  vi.stubEnv("EF_HARNESS_TEST_PLAINTEXT_VAULT", "1");
  vi.spyOn(WindowsDpapiSecretsVault.prototype, "readPlaintextForKernel").mockImplementation(async (ref: string) => {
    const value = secrets.get(ref);
    if (value === undefined) throw new Error("no secret");
    return value;
  });
});

interface Sent {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
}

function ctxFor(provider: string, route: string, payload: Record<string, unknown>): ConnectionKeyContext {
  secrets.set(`ref-${provider}-${route}`, JSON.stringify(payload));
  const broker = {
    writer: {
      get: (sql: string, params: unknown[]) =>
        sql.includes("FROM connections") && params[0] === provider && params[1] === route
          ? { id: `conn-${provider}`, vault_ref: `ref-${provider}-${route}` }
          : undefined,
    },
  };
  return { broker, project: {}, profileDir } as unknown as ConnectionKeyContext;
}

function stubFetch(reply: (url: string) => Response): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>));
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      if (typeof url === "string" && url.includes("/chat/completions") || url.includes("/responses")) {
        sent.push({ url, headers, body });
      }
      return reply(url);
    }),
  );
  return sent;
}

const chatGptReply = (): Response =>
  new Response(
    [
      `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "{}" })}`,
      `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 3, output_tokens: 1 } } })}`,
      "",
      "",
    ].join("\n\n"),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );

const copilotReply = (url: string): Response => {
  if (url.includes("copilot_internal")) {
    return new Response(JSON.stringify({ token: "copilot-session", endpoints: { api: "https://copilot.test" } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  return new Response(
    JSON.stringify({
      choices: [{ message: { content: "{}" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 1 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
};

const input = (overrides: Record<string, unknown> = {}) =>
  ({
    model: "gpt-6.2-sol",
    effort: "off",
    messages: [
      { role: "system" as const, content: "system text" },
      { role: "user" as const, content: "stable" },
      { role: "user" as const, content: "volatile" },
    ],
    ...overrides,
  }) as Parameters<typeof runOpenAiSiwcTurn>[1];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  secrets.clear();
});

describe("ChatGPT subscription turn", () => {
  const siwc = () => ctxFor("openai", "siwc", { accessToken: "chatgpt-token", expiresAt: 0 });

  it("sends the lineage as prompt_cache_key in the body and as session-id in the headers", async () => {
    const sent = stubFetch(chatGptReply);
    await runOpenAiSiwcTurn(siwc(), input({ cacheKey: "proj-1:conversation" }));
    expect(sent).toHaveLength(1);
    const key = promptCacheKeyOf("proj-1:conversation");
    expect(sent[0]!.body.prompt_cache_key).toBe(key);
    expect(sent[0]!.headers["session-id"]).toBe(key);
  });

  it("keeps the rest of the body as before", async () => {
    const sent = stubFetch(chatGptReply);
    await runOpenAiSiwcTurn(siwc(), input({ cacheKey: "proj-1:conversation" }));
    expect(Object.keys(sent[0]!.body).sort()).toEqual(["input", "model", "prompt_cache_key", "store", "stream"]);
    expect(sent[0]!.body.store).toBe(false);
    expect(sent[0]!.body.stream).toBe(true);
  });

  it("sends neither field when no lineage is given", async () => {
    const sent = stubFetch(chatGptReply);
    await runOpenAiSiwcTurn(siwc(), input());
    expect(sent[0]!.body).not.toHaveProperty("prompt_cache_key");
    expect(sent[0]!.headers).not.toHaveProperty("session-id");
  });

  it("does not send the thread or request ids that the OpenCode plugin also sets", async () => {
    const sent = stubFetch(chatGptReply);
    await runOpenAiSiwcTurn(siwc(), input({ cacheKey: "proj-1:conversation" }));
    expect(sent[0]!.headers).not.toHaveProperty("thread-id");
    expect(sent[0]!.headers).not.toHaveProperty("x-client-request-id");
  });
});

describe("GitHub Copilot turn", () => {
  const copilot = () => ctxFor("copilot", "copilot_sdk", { accessToken: "gh-oauth" });

  it("marks what a Claude model should cache, and sends no other cache field", async () => {
    const sent = stubFetch(copilotReply);
    await runGitHubCopilotTurn(copilot(), input({ model: "claude-sonnet-5.6", cacheKey: "proj-1:conversation", stableMessageCount: 2 }));
    expect(Object.keys(sent[0]!.body).sort()).toEqual(["messages", "model", "stream"]);
    const messages = sent[0]!.body.messages as Record<string, unknown>[];
    expect(messages.map((m) => m.copilot_cache_control)).toEqual([{ type: "ephemeral" }, { type: "ephemeral" }, { type: "ephemeral" }]);
    expect(sent[0]!.headers).not.toHaveProperty("session-id");
  });

  it("sends an OpenAI model the lineage and model as prompt_cache_key, and no Claude marker", async () => {
    const sent = stubFetch(copilotReply);
    await runGitHubCopilotTurn(copilot(), input({ cacheKey: "proj-1:conversation" }));
    expect(sent[0]!.body.prompt_cache_key).toBe(`${promptCacheKeyOf("proj-1:conversation")}:gpt-6.2-sol`);
    expect(JSON.stringify(sent[0]!.body)).not.toContain("cache_control");
  });

  it("sends neither to another family", async () => {
    const sent = stubFetch(copilotReply);
    await runGitHubCopilotTurn(copilot(), input({ model: "gemini-3.8-pro", cacheKey: "proj-1:conversation" }));
    expect(Object.keys(sent[0]!.body).sort()).toEqual(["messages", "model", "stream"]);
    expect(JSON.stringify(sent[0]!.body)).not.toContain("cache_control");
  });

  it("asks once more without the field when the server rejects it", async () => {
    let calls = 0;
    const sent = stubFetch((url) =>
      !url.includes("copilot_internal") && ++calls === 1 ? new Response("unknown field prompt_cache_key", { status: 400 }) : copilotReply(url),
    );
    await runGitHubCopilotTurn(copilot(), input({ cacheKey: "proj-1:conversation" }));
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).not.toHaveProperty("prompt_cache_key");
  });
});
