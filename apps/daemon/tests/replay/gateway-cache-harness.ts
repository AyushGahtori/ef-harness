import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TelemetryDb } from "@ef-harness/db";
import type { ChatTransportRequest } from "../../src/chat/send-chat.js";
import { createModelGateway, type ModelGateway } from "../../src/models/model-gateway.js";
import { PrefixCacheSimulator, tokenize } from "./prefix-cache-simulator.js";

/**
 * A real ModelGateway whose transport is a simulated DeepSeek prefix cache. Every request the
 * gateway really builds (system blocks, role message, history, deltas, volatile part) is flattened
 * into the order the provider sees, run through the cache simulator, and answered with the cached
 * token count the simulator computed. Nothing here opens a socket.
 */
export interface HarnessCall {
  readonly role: string;
  readonly body: { readonly messages: ReadonlyArray<{ readonly role: string; readonly content: string }> };
  readonly inputTokens: number;
  readonly hitTokens: number;
}

export interface GatewayCacheHarness {
  readonly gateway: ModelGateway;
  readonly calls: HarnessCall[];
  /** Mutable inputs the gateway reads on each call. */
  readonly state: { now: number; decisions: Record<string, string>; projectId: string };
  /** Hit ratio over calls that match `filter` (default: every call after the first). */
  ratio(filter?: (call: HarnessCall, index: number) => boolean): number;
  close(): void;
}

export function createGatewayCacheHarness(options: { readonly answer?: (role: string, callIndex: number) => string; readonly blockSize?: number } = {}): GatewayCacheHarness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-cache-harness-"));
  const telemetry = TelemetryDb.open({ filePath: path.join(dir, "telemetry.db") });
  const simulator = new PrefixCacheSimulator(options.blockSize ?? 64);
  const calls: HarnessCall[] = [];
  const state = { now: 1_000_000, decisions: {} as Record<string, string>, projectId: "proj-k1" };
  let nextRole = "";
  const gateway = createModelGateway({
    telemetry,
    projectId: state.projectId,
    resolveProjectId: () => state.projectId,
    resolveProjectSnapshot: () => ({ decisions: { ...state.decisions } }),
    now: () => state.now,
    providerOverride: { provider: "deepseek", apiKey: "k1-harness-test-key-0001" },
    transport: {
      async post(request: ChatTransportRequest) {
        const body = JSON.parse(request.body) as HarnessCall["body"];
        const input = tokenize(body.messages.map((message) => `${message.role}: ${message.content}`).join("\n"));
        const text = options.answer?.(nextRole, calls.length) ?? "{}";
        const simulated = simulator.request(input, tokenize(text));
        calls.push({ role: nextRole, body, inputTokens: simulated.inputTokens, hitTokens: simulated.hitTokens });
        return {
          status: 200,
          body: JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: text } }],
            usage: {
              prompt_tokens: simulated.inputTokens,
              completion_tokens: simulated.outputTokens,
              total_tokens: simulated.inputTokens + simulated.outputTokens,
              prompt_cache_hit_tokens: simulated.hitTokens,
              prompt_cache_miss_tokens: simulated.missTokens,
            },
          }),
        };
      },
    },
  });
  // The role of the next call is only known to the caller; wrap the entry points the tests use.
  const completeRoleTurn = gateway.completeRoleTurn.bind(gateway);
  gateway.completeRoleTurn = (role, input) => {
    nextRole = role;
    return completeRoleTurn(role, input);
  };
  return {
    gateway,
    calls,
    state,
    ratio(filter = (_call, index) => index > 0) {
      const chosen = calls.filter(filter);
      const input = chosen.reduce((sum, call) => sum + call.inputTokens, 0);
      return input === 0 ? 0 : chosen.reduce((sum, call) => sum + call.hitTokens, 0) / input;
    },
    close() {
      telemetry.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
