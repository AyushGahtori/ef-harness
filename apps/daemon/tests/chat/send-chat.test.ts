import http from "node:http";
import { describe, expect, it } from "vitest";
import { completeChat, fetchChatTransport, isLocalChatNotice, safeChatFailure, type ChatTransportRequest } from "../../src/chat/send-chat.js";

describe("provider chat completion", () => {
  it("posts the user text to DeepSeek and reads the reply without putting the key in the URL", async () => {
    let seen: ChatTransportRequest | null = null;
    const reply = await completeChat({
      provider: "deepseek",
      apiKey: "sk-test-key",
      messages: [{ role: "user", text: "hi" }],
      transport: {
        async post(request) {
          seen = request;
          return { status: 200, body: JSON.stringify({ choices: [{ message: { content: "Hello" } }] }) };
        },
      },
    });
    expect(reply).toBe("Hello");
    expect(seen?.url).toBe("https://api.deepseek.com/chat/completions");
    expect(seen?.url.includes("sk-test-key")).toBe(false);
    expect(seen?.headers.authorization).toBe("Bearer sk-test-key");
    expect(seen?.body).toContain("hi");
    expect(seen?.body.includes("sk-test-key")).toBe(false);
  });

  it("reads Anthropic and Gemini replies and keeps the key out of the Gemini URL", async () => {
    const anthropic = await completeChat({
      provider: "anthropic",
      apiKey: "sk-ant-test",
      messages: [{ role: "user", text: "hi" }],
      transport: {
        async post() {
          return { status: 200, body: JSON.stringify({ content: [{ type: "text", text: "Hello from Claude" }] }) };
        },
      },
    });
    expect(anthropic).toBe("Hello from Claude");
    let geminiUrl = "";
    const gemini = await completeChat({
      provider: "gemini",
      apiKey: "AIza-test",
      messages: [
        { role: "user", text: "hi" },
        { role: "assistant", text: "Hello" },
      ],
      transport: {
        async post(request) {
          geminiUrl = request.url;
          expect(request.headers["x-goog-api-key"]).toBe("AIza-test");
          expect(request.body).toContain('"role":"model"');
          return {
            status: 200,
            body: JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hello from Gemini" }] } }] }),
          };
        },
      },
    });
    expect(gemini).toBe("Hello from Gemini");
    expect(geminiUrl.includes("AIza-test")).toBe(false);
  });

  it("uses a loopback override and refuses a public http endpoint", async () => {
    let url = "";
    const reply = await completeChat({
      provider: "openai",
      apiKey: "sk-test-key",
      messages: [{ role: "user", text: "hi" }],
      baseUrl: "http://127.0.0.1:9/v1/chat/completions",
      transport: {
        async post(request) {
          url = request.url;
          return { status: 200, body: JSON.stringify({ choices: [{ message: { content: "local" } }] }) };
        },
      },
    });
    expect(reply).toBe("local");
    expect(url).toBe("http://127.0.0.1:9/v1/chat/completions");
    await expect(
      completeChat({
        provider: "openai",
        apiKey: "sk-test-key",
        messages: [{ role: "user", text: "hi" }],
        baseUrl: "http://example.com/chat",
        transport: {
          async post() {
            throw new Error("transport should not be called");
          },
        },
      }),
    ).rejects.toThrow(/refused/);
  });

  it("completes a real loopback request with fetch", async () => {
    const seen: { authorization: string; body: string } = { authorization: "", body: "" };
    const server = http.createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        seen.authorization = request.headers.authorization ?? "";
        seen.body = Buffer.concat(chunks).toString("utf8");
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ choices: [{ message: { content: "Hello from loopback" } }] }));
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    const port = address && typeof address === "object" ? address.port : 0;
    try {
      const reply = await completeChat({
        provider: "deepseek",
        apiKey: "sk-test-key",
        messages: [{ role: "user", text: "hi" }],
        baseUrl: `http://127.0.0.1:${String(port)}/chat`,
        transport: fetchChatTransport(),
      });
      expect(reply).toBe("Hello from loopback");
      expect(seen.authorization).toBe("Bearer sk-test-key");
      expect(seen.body).toContain("hi");
      expect(seen.body.includes("sk-test-key")).toBe(false);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it("hides provider failures that contain a key", () => {
    expect(safeChatFailure(new Error("Bearer sk-test-key failed"))).toBe("The provider did not answer.");
    expect(safeChatFailure(new Error("The provider did not answer (401)."))).toBe("The provider did not answer (401).");
    expect(isLocalChatNotice("The message is saved. Add a provider key in Connections for a reply.")).toBe(true);
    expect(isLocalChatNotice("Hello")).toBe(false);
  });
});
