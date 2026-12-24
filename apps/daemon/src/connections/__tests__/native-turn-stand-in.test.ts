// Stand-in answers for the signed-in and local backends: nothing here leaves the process.
import { WindowsDpapiSecretsVault } from "@ef-harness/governor";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runLocalRuntimeTurn, runOpenAiSiwcTurn, type NativeTurnInput } from "../native-oauth-turn.js";
import type { ConnectionKeyContext } from "../usage-and-keys.js";

const ask: NativeTurnInput = { model: "default", effort: "off", messages: [{ role: "user", content: "Say hello" }] };

function sse(events: readonly unknown[], end: "done" | "drop" = "done"): Response {
  const lines = events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
  if (end === "done") lines.push("data: [DONE]\n\n");
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent < lines.length) controller.enqueue(new TextEncoder().encode(lines[sent++]));
      else if (end === "drop") controller.error(new TypeError("terminated"));
      else controller.close();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

/** A local server: `window` is the context length Ollama gave the loaded model. */
function localServer(chat: () => Response, window = 32_000, models: readonly string[] = ["nomic-embed-text", "qwen3-coder:30b"]) {
  const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const path = String(url);
    if (path.endsWith("/v1/models")) return Response.json({ data: models.map((id) => ({ id })) });
    if (path.endsWith("/api/ps")) return Response.json({ models: [{ name: "qwen3-coder:30b", context_length: window }] });
    sent.push({ url: path, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    return chat();
  });
  return sent;
}

const piece = (content: string, finish: string | null = null) => ({ choices: [{ delta: { content }, finish_reason: finish }] });

afterEach(() => vi.restoreAllMocks());

describe("local model turns", () => {
  it("uses the first installed chat model when none was picked, and reads a streamed answer", async () => {
    const sent = localServer(() => sse([piece("Hel"), piece("lo", "stop"), { choices: [], usage: { prompt_tokens: 4, completion_tokens: 2 } }]));
    const result = await runLocalRuntimeTurn("ollama", ask);
    expect(sent[0]!.body.model).toBe("qwen3-coder:30b");
    expect(result).toMatchObject({ text: "Hello", usage: { inputTokens: 4, outputTokens: 2 } });
    expect(result.finishReason).toBeUndefined();
  });

  it("marks an answer the output limit cut off", async () => {
    localServer(() => sse([piece("Hal", "length")]));
    await expect(runLocalRuntimeTurn("ollama", ask)).resolves.toMatchObject({ finishReason: "length" });
  });

  it("does not return half an answer when the connection drops", async () => {
    localServer(() => sse([piece("Hal")], "drop"));
    await expect(runLocalRuntimeTurn("ollama", ask)).rejects.toMatchObject({ code: "network_error", message: expect.stringContaining("dropped") });
  });

  it("refuses an answer to a prompt Ollama only partly read", async () => {
    localServer(() => sse([piece("Sure", "stop")]), 4_096);
    const long = { ...ask, messages: [{ role: "user" as const, content: "x".repeat(40_000) }] };
    await expect(runLocalRuntimeTurn("ollama", long)).rejects.toMatchObject({
      message: expect.stringContaining("4096 tokens"),
      hint: expect.stringContaining("context length"),
    });
  });

  it("says when the server is not running or has no model", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    await expect(runLocalRuntimeTurn("lmstudio", ask)).rejects.toMatchObject({ code: "network_error", hint: expect.stringContaining("running") });
    vi.restoreAllMocks();
    localServer(() => sse([]), 32_000, []);
    await expect(runLocalRuntimeTurn("ollama", ask)).rejects.toMatchObject({ hint: expect.stringContaining("ollama pull") });
  });
});

describe("Sign in with ChatGPT turns", () => {
  const ctx = {
    broker: { writer: { get: () => ({ id: "c1", vault_ref: "v1" }) } },
    project: {},
    profileDir: fs.mkdtempSync(path.join(os.tmpdir(), "ef-native-turn-")),
  } as unknown as ConnectionKeyContext;

  function answer(response: Response): Promise<unknown> {
    // Windows keys are not touched: the read below is a stand-in. Elsewhere the vault has no store of its own.
    vi.stubEnv("EF_HARNESS_TEST_PLAINTEXT_VAULT", "1");
    vi.spyOn(WindowsDpapiSecretsVault.prototype, "readPlaintextForKernel").mockResolvedValue(JSON.stringify({ accessToken: "stand-in" }));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    return runOpenAiSiwcTurn(ctx, ask);
  }

  const delta = { type: "response.output_text.delta", delta: "Hi" };

  it("reports a failed response instead of an empty answer", async () => {
    await expect(
      answer(sse([{ type: "response.failed", response: { error: { code: "rate_limit_exceeded", message: "Too many requests" } } }])),
    ).rejects.toMatchObject({ code: "quota_exceeded" });
  });

  it("marks an incomplete response and refuses a stream that just stops", async () => {
    await expect(answer(sse([delta, { type: "response.incomplete", response: {} }]))).resolves.toMatchObject({ text: "Hi", finishReason: "length" });
    await expect(answer(sse([delta], "drop"))).rejects.toMatchObject({ code: "network_error" });
  });
});
