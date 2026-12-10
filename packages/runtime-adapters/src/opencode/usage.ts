import { isRecord, readNumber } from "./json.js";
import { OPENCODE_ADAPTER_ID, type NormalizedUsageReceipt, type ProviderId, type UsageTotals } from "./types.js";

export const EMPTY_USAGE: UsageTotals = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoning: 0,
};

function pickNumber(record: Record<string, unknown>, keys: readonly string[]): number | null {
  for (const key of keys) {
    const value = readNumber(record[key]);
    if (value !== null) return value;
  }
  return null;
}

export function parseAcpUsageUpdate(payload: unknown): UsageTotals | null {
  if (!isRecord(payload)) return null;
  const nested = isRecord(payload.usage) ? payload.usage : isRecord(payload.update) ? payload.update : payload;
  const marker = nested.sessionUpdate ?? payload.sessionUpdate;
  const explicitInput = pickNumber(nested, ["input", "inputTokens"]);
  const explicitOutput = pickNumber(nested, ["output", "outputTokens"]);
  const used = pickNumber(nested, ["used"]);
  const looksLikeUsage =
    marker === "usage_update" ||
    explicitInput !== null ||
    explicitOutput !== null ||
    used !== null;
  if (!looksLikeUsage) return null;
  const input = explicitInput ?? (explicitOutput === null && used !== null ? used : 0);
  const output = explicitOutput ?? 0;
  return {
    input,
    output,
    cacheRead: pickNumber(nested, ["cacheRead", "cache_read", "cachedInputTokens"]) ?? 0,
    cacheWrite: pickNumber(nested, ["cacheWrite", "cache_write"]) ?? 0,
    reasoning: pickNumber(nested, ["reasoning", "reasoningTokens"]) ?? 0,
  };
}

/**
 * Usage carried by a `session/prompt` result (`{ stopReason, usage: { inputTokens, outputTokens,
 * thoughtTokens, cachedReadTokens, cachedWriteTokens } }`). Null when the reply has no usage.
 */
export function parsePromptUsage(result: unknown): UsageTotals | null {
  if (!isRecord(result) || !isRecord(result.usage)) return null;
  const usage = result.usage;
  const input = pickNumber(usage, ["inputTokens", "input"]);
  const output = pickNumber(usage, ["outputTokens", "output"]);
  if (input === null && output === null) return null;
  return {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: pickNumber(usage, ["cachedReadTokens", "cacheRead"]) ?? 0,
    cacheWrite: pickNumber(usage, ["cachedWriteTokens", "cacheWrite"]) ?? 0,
    reasoning: pickNumber(usage, ["thoughtTokens", "reasoningTokens", "reasoning"]) ?? 0,
  };
}

export function parseRelayUsage(payload: unknown): UsageTotals | null {
  if (!isRecord(payload)) return null;
  const usage = isRecord(payload.usage) ? payload.usage : payload;
  const input = pickNumber(usage, ["prompt_tokens", "input_tokens", "input", "inputTokens"]);
  const output = pickNumber(usage, ["completion_tokens", "output_tokens", "output", "outputTokens"]);
  if (input === null && output === null) return null;
  const promptDetails = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : null;
  const completionDetails = isRecord(usage.completion_tokens_details) ? usage.completion_tokens_details : null;
  return {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead:
      pickNumber(usage, ["cache_read_input_tokens", "cacheRead", "cache_read", "cachedInputTokens"]) ??
      (promptDetails ? pickNumber(promptDetails, ["cached_tokens"]) : null) ??
      0,
    cacheWrite: pickNumber(usage, ["cache_creation_input_tokens", "cacheWrite", "cache_write"]) ?? 0,
    reasoning:
      pickNumber(usage, ["reasoning_tokens", "reasoning", "reasoningTokens"]) ??
      (completionDetails ? pickNumber(completionDetails, ["reasoning_tokens"]) : null) ??
      0,
  };
}

export function mergeUsageWithRelay(acpUsage: UsageTotals, relayUsage: UsageTotals | null | undefined): UsageTotals {
  if (!relayUsage) return acpUsage;
  // v2 ACP `usage_update` only reports total `used` with output=0; prefer the relay's exact split when present.
  if (acpUsage.output === 0 && (relayUsage.input > 0 || relayUsage.output > 0)) {
    return relayUsage;
  }
  return acpUsage;
}

export function readCostMicroUsd(payload: unknown, provider: ProviderId): number {
  if (provider === "ollama") return 0;
  if (!isRecord(payload)) return 0;
  const direct = readNumber(payload.costMicroUsd);
  if (direct !== null) return direct;
  if (isRecord(payload.cost)) {
    const micro = readNumber(payload.cost.microUsd);
    if (micro !== null) return micro;
    const usd = readNumber(payload.cost.usd);
    if (usd !== null) return Math.round(usd * 1_000_000);
    const amount = readNumber(payload.cost.amount);
    if (amount !== null) {
      const currency = typeof payload.cost.currency === "string" ? payload.cost.currency.toUpperCase() : "USD";
      if (currency === "USD") return Math.round(amount * 1_000_000);
    }
  }
  return 0;
}

export function toReceipt(input: {
  readonly attemptId: string;
  readonly connectionId: string;
  readonly provider: ProviderId;
  readonly usage: UsageTotals;
  readonly costMicroUsd: number;
}): NormalizedUsageReceipt {
  const costMicroUsd = input.provider === "ollama" ? 0 : input.costMicroUsd;
  return {
    attemptId: input.attemptId,
    adapterId: OPENCODE_ADAPTER_ID,
    connectionId: input.connectionId,
    provider: input.provider,
    inputTokens: input.usage.input,
    outputTokens: input.usage.output,
    cacheReadTokens: input.usage.cacheRead,
    cacheWriteTokens: input.usage.cacheWrite,
    reasoningTokens: input.usage.reasoning,
    costMicroUsd,
    currency: input.provider === "ollama" ? "usd-zero" : "micro-usd",
  };
}
