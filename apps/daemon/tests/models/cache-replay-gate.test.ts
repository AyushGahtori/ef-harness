// covers: AREA-CONN — cache replay gate passes only on a matching baseline
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { TelemetryDb } from "@ef-harness/db/auxiliary-dbs/telemetry-db.js";
import type { ChatTransportRequest } from "../../src/chat/send-chat.js";
import { readUsageReceiptRows } from "../../src/connections/usage-and-keys.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { usageFromChat } from "../../../../packages/worker-loop/src/protocols/openai-compatible-chat.js";
import { cacheRegressions, readCacheBaseline, writeCacheBaseline } from "../replay/cache-baseline.js";
import { createGatewayCacheHarness, type GatewayCacheHarness } from "../replay/gateway-cache-harness.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const BASELINE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "cache-replay-baseline.json");

const harnesses: GatewayCacheHarness[] = [];
const dirs: string[] = [];
const closers: Array<() => void> = [];

afterEach(() => {
  for (const h of harnesses.splice(0)) h.close();
  for (const close of closers.splice(0)) close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function sseChatReply(usage: Record<string, unknown>): string {
  return (
    `data: ${JSON.stringify({ choices: [{ delta: { content: "{}" }, finish_reason: "stop" }] })}\n\n` +
    `data: ${JSON.stringify({ choices: [], usage })}\n\n` +
    "data: [DONE]\n\n"
  );
}

function sseAnthropicReply(usage: Record<string, number>): string {
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return (
    sse("message_start", { type: "message_start", message: { usage } }) +
    sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }) +
    sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "{}" } }) +
    sse("content_block_stop", { type: "content_block_stop", index: 0 }) +
    sse("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }) +
    sse("message_stop", { type: "message_stop" })
  );
}

function openTempTelemetry(): TelemetryDb {
  const dir = tempDir("ef-p07-gate");
  dirs.push(dir);
  const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db") });
  closers.push(() => telemetry.close());
  return telemetry;
}

function roleHitRatio(harness: GatewayCacheHarness, role: string): number {
  const roleCalls = harness.calls.filter((call) => call.role === role);
  const warmCalls = roleCalls.slice(1);
  const totalInput = warmCalls.reduce((sum, call) => sum + call.inputTokens, 0);
  if (totalInput === 0) return 0;
  return warmCalls.reduce((sum, call) => sum + call.hitTokens, 0) / totalInput;
}

async function runP07RoleReplay(): Promise<Record<string, number>> {
  const h = createGatewayCacheHarness({
    answer: (role, idx) => JSON.stringify({ role, turn: idx, status: "ok" }),
  });
  harnesses.push(h);
  h.state.decisions = {
    "stack.database": "sqlite",
    "auth.method": "email-password",
    "desktop.runtime": "electron-opencode-fork",
    "packaging.installer": "nsis",
  };

  const roles = ["discoveryPrimary", "planner", "worker"] as const;
  for (const role of roles) {
    const history: Array<{ role: "user" | "assistant"; text: string }> = [];
    for (let turn = 1; turn <= 4; turn += 1) {
      h.state.now += 15_000;
      const prompt = `Role ${role} turn ${String(turn)}: evaluate prefix cache stability and delta appending.`;
      await h.gateway.completeRoleTurn(role, {
        messages: [...history, { role: "user", text: prompt }],
        snapshot: "project",
        expectJson: true,
        taskProfile: { kind: role === "discoveryPrimary" ? "discovery_review" : "planning" },
      });
      history.push({ role: "user", text: prompt }, { role: "assistant", text: `{"role":"${role}","turn":${String(turn)}}` });
      if (turn === 2) {
        h.state.decisions[`settled.${role}`] = `settled-at-turn-${String(turn)}`;
      }
    }
  }

  return {
    discoveryPrimary: roleHitRatio(h, "discoveryPrimary"),
    planner: roleHitRatio(h, "planner"),
    worker: roleHitRatio(h, "worker"),
  };
}

describe("P07 prefix-cache replay regression gate", () => {
  it("keeps simulated hit ratios per role within 5 percentage points of the committed baseline", async () => {
    const measured = await runP07RoleReplay();
    for (const [role, ratio] of Object.entries(measured)) {
      expect(ratio, `${role} warm hit ratio`).toBeGreaterThan(0.5);
    }
    if (process.env.EF_UPDATE_CACHE_BASELINE === "1") {
      writeCacheBaseline(measured, {
        fixture: "p07-role-replay",
        tolerancePoints: 5,
        file: BASELINE_PATH,
      });
    }
    const baseline = readCacheBaseline(BASELINE_PATH);
    expect(baseline.tolerancePoints).toBe(5);
    expect(cacheRegressions(baseline, measured)).toEqual([]);

    // Verify the gate rejects a >5 point regression
    const regressed = {
      ...measured,
      planner: Math.max(0, baseline.hitRatio.planner! - 0.06),
    };
    const failures = cacheRegressions(baseline, regressed);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("planner:");
  });

  it("parses provider-reported cached tokens across DeepSeek, OpenAI, and Anthropic", async () => {
    // 1. DeepSeek: prompt_cache_hit_tokens
    const dsUsage = usageFromChat(
      { prompt_tokens: 1200, completion_tokens: 80, prompt_cache_hit_tokens: 960 },
      null,
    );
    expect(dsUsage.cacheReadInputTokens).toBe(960);

    const dsTelemetry = openTempTelemetry();
    const dsGateway = createModelGateway({
      telemetry: dsTelemetry,
      projectId: "proj-p07-ds",
      providerOverride: { provider: "deepseek", apiKey: "deepseek-p07-test-key-0001" },
      transport: {
        async post(_req: ChatTransportRequest) {
          return {
            status: 200,
            body: sseChatReply({ prompt_tokens: 1200, completion_tokens: 80, prompt_cache_hit_tokens: 960 }),
          };
        },
      },
    });
    const dsResult = await dsGateway.completeRoleTurn("planner", {
      messages: [{ role: "user", text: "check deepseek cache" }],
      expectJson: true,
      taskProfile: { kind: "planning" },
    });
    expect(dsResult.usage.cacheReadInputTokens).toBe(960);
    expect(readUsageReceiptRows(dsTelemetry, { project: "proj-p07-ds" })[0]?.cachedTokens).toBe(960);

    // 2. OpenAI: prompt_tokens_details.cached_tokens
    const oaiTelemetry = openTempTelemetry();
    const oaiGateway = createModelGateway({
      telemetry: oaiTelemetry,
      projectId: "proj-p07-oai",
      providerOverride: { provider: "openai", apiKey: "openai-p07-test-key-0001" },
      transport: {
        async post(_req: ChatTransportRequest) {
          return {
            status: 200,
            body: sseChatReply({
              prompt_tokens: 1500,
              completion_tokens: 60,
              prompt_tokens_details: { cached_tokens: 1280 },
            }),
          };
        },
      },
    });
    const oaiResult = await oaiGateway.completeRoleTurn("planner", {
      messages: [{ role: "user", text: "check openai cache" }],
      expectJson: true,
      taskProfile: { kind: "planning" },
    });
    expect(oaiResult.usage.cacheReadInputTokens).toBe(1280);
    expect(readUsageReceiptRows(oaiTelemetry, { project: "proj-p07-oai" })[0]?.cachedTokens).toBe(1280);

    // 3. Anthropic: cache_read_input_tokens + cache_creation_input_tokens
    const antTelemetry = openTempTelemetry();
    const antGateway = createModelGateway({
      telemetry: antTelemetry,
      projectId: "proj-p07-ant",
      providerOverride: { provider: "anthropic", apiKey: "anthropic-p07-test-key-0001" },
      transport: {
        async post(_req: ChatTransportRequest) {
          return {
            status: 200,
            body: sseAnthropicReply({
              input_tokens: 45,
              cache_read_input_tokens: 1800,
              cache_creation_input_tokens: 155,
            }),
          };
        },
      },
    });
    const antResult = await antGateway.completeRoleTurn("discoveryPrimary", {
      messages: [{ role: "user", text: "check anthropic cache" }],
      expectJson: true,
      taskProfile: { kind: "discovery_review" },
    });
    expect(antResult.usage.cacheReadInputTokens).toBe(1800);
    expect(antResult.usage.cacheCreationInputTokens).toBe(155);
    expect(readUsageReceiptRows(antTelemetry, { project: "proj-p07-ant" })[0]).toMatchObject({
      cachedTokens: 1800,
      cacheWriteTokens: 155,
    });
  });
});
