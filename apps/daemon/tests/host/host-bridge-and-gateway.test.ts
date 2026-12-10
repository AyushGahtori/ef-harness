// covers: AREA-BOOT — host bridge: request and respond over the host connection, and a dropped host rejects its requests
import { describe, expect, it } from "vitest";
import { HostBridge, HostRequestError, type HostConnection } from "../../src/host/host-bridge.js";
import {
  BudgetExceededError,
  ModelGateway,
  type HostModelRequest,
} from "../../src/models/model-gateway.js";
import { isOpenCodeHostModel, parseOpenCodeHostModel } from "../../src/models/task-model-policy.js";

function createTestHostConn(id = "host-1"): {
  conn: HostConnection;
  sent: Array<{ method: string; params: unknown }>;
  close: () => void;
} {
  let alive = true;
  const sent: Array<{ method: string; params: unknown }> = [];
  return {
    conn: {
      id,
      isAlive: () => alive,
      sendNotification: (method, params) => {
        sent.push({ method, params });
      },
    },
    sent,
    close: () => {
      alive = false;
    },
  };
}

describe("parseOpenCodeHostModel", () => {
  it("parses opencode:<providerID>/<modelID> and rejects direct model names", () => {
    expect(parseOpenCodeHostModel("opencode:anthropic/claude-sonnet-4")).toEqual({
      providerID: "anthropic",
      modelID: "claude-sonnet-4",
      raw: "opencode:anthropic/claude-sonnet-4",
    });
    expect(parseOpenCodeHostModel("opencode:github-copilot/gpt-5.2")).toEqual({
      providerID: "github-copilot",
      modelID: "gpt-5.2",
      raw: "opencode:github-copilot/gpt-5.2",
    });
    expect(parseOpenCodeHostModel("deepseek-flash")).toBeNull();
    expect(parseOpenCodeHostModel("opencode:")).toBeNull();
    expect(parseOpenCodeHostModel("opencode:anthropic/")).toBeNull();
    expect(isOpenCodeHostModel("opencode:openai/gpt-5")).toBe(true);
    expect(isOpenCodeHostModel("gpt-5")).toBe(false);
  });
});

describe("HostBridge (H2)", () => {
  it("dispatches host.request notifications and settles via host.respond", async () => {
    const bridge = new HostBridge();
    const { conn, sent } = createTestHostConn();
    const reg = bridge.register(conn, { kind: "opencode", capabilities: ["models"] });
    expect(reg.registered).toBe(true);
    expect(bridge.hasHost("models")).toBe(true);

    const pending = bridge.request<{ text: string }>("models.generate", { modelID: "claude-sonnet-4" }, { capability: "models" });
    expect(sent).toHaveLength(1);
    const frame = sent[0]!;
    expect(frame.method).toBe("host.request");
    const params = frame.params as { requestId: string; method: string; params: unknown };
    expect(params.method).toBe("models.generate");

    const ack = bridge.respond({ requestId: params.requestId, ok: true, result: { text: "hello" } });
    expect(ack).toEqual({ accepted: true });
    await expect(pending).resolves.toEqual({ text: "hello" });
  });

  it("rejects pending requests when the host connection drops", async () => {
    const bridge = new HostBridge();
    const { conn, close } = createTestHostConn();
    bridge.register(conn, { capabilities: ["models"] });

    const pending = bridge.request("models.generate", {}, { capability: "models" });
    close();
    bridge.unregister(conn);
    await expect(pending).rejects.toBeInstanceOf(HostRequestError);
    expect(bridge.hasHost("models")).toBe(false);
  });
});

describe("HostModelAdapter in ModelGateway (H5)", () => {
  it("routes opencode:<providerID>/<modelID> through hostBridge, reserves budget, and settles returned tokens and cost", async () => {
    const calls: HostModelRequest[] = [];
    const gateway = new ModelGateway({
      projectId: "proj-h5",
      budgetCapMicroUsd: 50_000,
      roleModels: { planner: "opencode:anthropic/claude-sonnet-4" },
      hostBridge: {
        hasHost: (cap) => cap === "models",
        requestModel: async (payload) => {
          calls.push(payload);
          return {
            text: "Plan ready",
            finishReason: "end_turn",
            tokens: {
              input: 1_200,
              output: 300,
              reasoning: 40,
              cacheRead: 800,
              cacheWrite: 100,
            },
            costUsd: 0.0125,
          };
        },
      },
    });

    const result = await gateway.completeRoleTurn("planner", {
      systemPrompt: "You are a planner.",
      messages: [{ role: "user", text: "Build a todo app." }],
      reserveMicroUsd: 5_000,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.providerID).toBe("anthropic");
    expect(calls[0]!.modelID).toBe("claude-sonnet-4");
    expect(result.text).toBe("Plan ready");
    expect(result.costMicroUsd).toBe(12_500);
    expect(result.usage.inputTokens).toBe(1_200);
    expect(result.usage.outputTokens).toBe(300);
    expect(result.usage.reasoningTokens).toBe(40);
    expect(result.usage.cacheReadInputTokens).toBe(800);
    expect(result.usage.cacheCreationInputTokens).toBe(100);
    expect(gateway.spentMicroUsd()).toBe(12_500);
    expect(gateway.routingSummary().reservedMicroUsd).toBe(0);
    expect(gateway.routingSummary().configured).toBe(true);
  });

  it("enforces governor budget before calling hostBridge", async () => {
    let called = false;
    const gateway = new ModelGateway({
      projectId: "proj-h5-cap",
      budgetCapMicroUsd: 500,
      roleModels: { worker: "opencode:openai/gpt-5" },
      hostBridge: {
        hasHost: () => true,
        requestModel: async () => {
          called = true;
          return { text: "should not run" };
        },
      },
    });

    await expect(
      gateway.completeRoleTurn("worker", {
        systemPrompt: "Worker",
        messages: [{ role: "user", text: "Hi" }],
        reserveMicroUsd: 1_000,
      }),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(called).toBe(false);
  });
});
