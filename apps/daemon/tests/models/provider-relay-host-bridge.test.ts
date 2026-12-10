// covers: AREA-CONN — provider relay reaches the model through the host bridge
import { describe, expect, it, vi } from "vitest";
import { startProviderRelay } from "../../src/models/provider-relay.js";

describe("provider-relay opencode:* host-bridge leg", () => {
  it("forwards opencode:<providerID>/<modelID> requests to hostBridge and returns OpenAI-shaped JSON", async () => {
    const requestModel = vi.fn(async () => ({
      text: "Implemented via host subscription.",
      tokens: { input: 12, output: 8 },
    }));

    const relay = await startProviderRelay({
      provider: "anthropic",
      apiKey: "unused-vault-key",
      upstreamBaseUrl: "https://api.anthropic.com/v1",
      basePath: "/v1",
      attemptTokens: () => ["attempt-tok-1"],
      attemptPolicy: () => ({ model: "opencode:anthropic/claude-sonnet-4-5" }),
      hostBridge: {
        hasHost: (cap) => cap === "models",
        requestModel,
      },
    });

    try {
      const response = await fetch(`${relay.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer attempt-tok-1",
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-5",
          messages: [
            { role: "system", content: "You are a worker." },
            { role: "user", content: "Implement the endpoint." },
          ],
        }),
      });

      expect(response.status).toBe(200);
      const json = (await response.json()) as {
        choices: Array<{ message: { content: string } }>;
        usage: { prompt_tokens: number; completion_tokens: number };
      };
      expect(json.choices[0]?.message.content).toBe("Implemented via host subscription.");
      expect(json.usage.prompt_tokens).toBe(12);
      expect(json.usage.completion_tokens).toBe(8);
      expect(requestModel).toHaveBeenCalledWith(
        expect.objectContaining({
          providerID: "anthropic",
          modelID: "claude-sonnet-4-5",
        }),
        expect.any(Object),
      );
    } finally {
      await relay.close();
    }
  });
});
