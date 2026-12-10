// covers: AREA-CONN — prompt version is stamped on every model call
import { describe, expect, it } from "vitest";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { promptVersionOf } from "../../src/prompts/registry.js";

function gatewayWithLog() {
  const logs: Array<{ msg: string; fields: Record<string, unknown> }> = [];
  const gateway = createModelGateway({
    projectId: "proj-prompt-version",
    providerOverride: { provider: "deepseek", apiKey: ["prompt", "version", "key", "5521"].join("-") },
    onLog: (_level, msg, fields) => logs.push({ msg, fields }),
    transport: {
      async post() {
        return {
          status: 200,
          body: JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          }),
        };
      },
    },
  });
  return { gateway, logs };
}

describe("P04 prompt version on gateway calls", () => {
  it("defaults to the role's prompt entry and shows it on the result and the usage log", async () => {
    const { gateway, logs } = gatewayWithLog();
    const result = await gateway.completeRoleTurn("architect", { messages: [{ role: "user", text: "hi" }], expectJson: true });
    expect(result.promptVersion).toBe(promptVersionOf("role.architect"));
    const usage = logs.find((entry) => entry.msg === "model call usage recorded");
    expect(usage?.fields.promptVersion).toBe("role.architect@1.0.0");
  });

  it("uses the version a caller passes", async () => {
    const { gateway, logs } = gatewayWithLog();
    const result = await gateway.completeRoleTurn("taskAuthor", { messages: [{ role: "user", text: "hi" }], expectJson: true, promptVersion: "task-author@1" });
    expect(result.promptVersion).toBe("task-author@1");
    expect(logs.find((entry) => entry.msg === "model call usage recorded")?.fields.promptVersion).toBe("task-author@1");
  });
});
