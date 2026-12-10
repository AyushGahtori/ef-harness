// covers: AREA-MODELS — streamed answer text reaches the window as outputDelta, so a provider without reasoning still shows its draft
import { describe, expect, it } from "vitest";
import type { LiveActivityEvent } from "../../src/diagnostics/live-activity.js";
import { createModelGateway } from "../../src/models/model-gateway.js";

describe("model gateway answer draft", () => {
  it("sends the streamed answer as redacted outputDelta chunks that rebuild the answer", async () => {
    const events: LiveActivityEvent[] = [];
    const sse = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: "{\"ok\":true," } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "\"plan\":\"v1\"}" }, finish_reason: "stop" }], usage: { prompt_tokens: 40, completion_tokens: 12 } })}`,
      "data: [DONE]",
    ].join("\n\n");
    const gateway = createModelGateway({
      providerOverride: { provider: "deepseek", apiKey: ["gateway", "test", "draft", "key", "9902"].join("-") },
      transport: {
        async post() {
          return { status: 200, body: sse };
        },
      },
      onActivity: (event) => {
        events.push(event);
      },
    });

    const result = await gateway.adapterForRole("discoveryStrongerReviewer").completeJson({
      messages: [{ role: "user", text: "Review" }],
    });

    expect(result.parsed).toEqual({ ok: true, plan: "v1" });
    const drafted = events
      .filter((event) => event.type === "model.thinking.delta")
      .map((event) => (event.payload as { readonly outputDelta?: string }).outputDelta ?? "")
      .join("");
    expect(drafted).toBe("{\"ok\":true,\"plan\":\"v1\"}");
  });
});
