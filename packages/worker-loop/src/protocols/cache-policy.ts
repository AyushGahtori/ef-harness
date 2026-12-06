import { createHash } from "node:crypto";
import type { ModelRoute } from "./types.js";

/**
 * How long a provider should keep a cached prompt prefix. Anthropic takes "5m" or "1h"
 * (`cache_control.ttl`); OpenAI takes "24h" (`prompt_cache_retention`).
 */
export type CacheTtl = "5m" | "1h" | "24h";

/**
 * One cache policy for every provider family, using the same meaning OpenCode gives it:
 * `"auto"` places the provider's breakpoints on the last tool, the system parts and the
 * conversation tail; `"off"` sends none. `lineageKey` groups related calls so a provider that
 * routes by key (OpenAI) sends them to the same cache.
 */
export interface CachePolicy {
  readonly mode?: "auto" | "off";
  readonly ttl?: CacheTtl;
  readonly lineageKey?: string;
}

/** The Anthropic API allows at most four `cache_control` breakpoints per request. */
export const ANTHROPIC_MAX_CACHE_BREAKPOINTS = 4;

/** Enforces Anthropic's 4-breakpoint cap across system, tools, and messages (matching `@opencode/ai` lowering). */
export class AnthropicBreakpointBudget {
  private remaining: number;

  constructor(limit = ANTHROPIC_MAX_CACHE_BREAKPOINTS) {
    this.remaining = Math.max(0, Math.floor(limit));
  }

  take(): boolean {
    if (this.remaining <= 0) return false;
    this.remaining -= 1;
    return true;
  }

  get left(): number {
    return this.remaining;
  }
}

export function cachingEnabled(policy: CachePolicy | undefined): boolean {
  return policy?.mode !== "off";
}

/** Anthropic only knows "5m" (the default, so it is left out of the body) and "1h". */
export function anthropicCacheControl(policy: CachePolicy | undefined): {
  readonly type: "ephemeral";
  readonly ttl?: "1h";
} {
  return policy?.ttl === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
}

/** OpenAI rejects keys over 64 characters, and a lineage key can embed long ids, so long keys are hashed. */
export function promptCacheKeyOf(lineageKey: string): string {
  const trimmed = lineageKey.trim();
  if (trimmed.length <= 64 && /^[\w.:-]+$/.test(trimmed)) return trimmed;
  return `ef-${createHash("sha256").update(trimmed).digest("hex").slice(0, 32)}`;
}

/**
 * `prompt_cache_key` is sent only to first-party OpenAI on an API key. OpenAI-compatible servers
 * (DeepSeek, OpenRouter, Ollama, custom base URLs) may reject an unknown field, and the ChatGPT
 * subscription route has a strict body, so none of those get it.
 */
export function supportsPromptCacheKey(provider: string, route: ModelRoute): boolean {
  return provider === "openai" && route === "api_key";
}

/**
 * Models that accept `prompt_cache_retention: "24h"`. An unsupported model answers 400, so this is
 * an allow list: gpt-5 up to gpt-5.5 and gpt-4.1. Newer models already default to long retention
 * and take `prompt_cache_options.ttl`, which EF does not send yet.
 */
export function supportsPromptCacheRetention(provider: string, route: ModelRoute, model: string): boolean {
  if (!supportsPromptCacheKey(provider, route)) return false;
  return /^(gpt-5(\.[0-5])?|gpt-4\.1)(-|$)/.test(model.toLowerCase());
}

/** The OpenAI body fields a policy produces for this provider, route and model. Empty when none apply. */
export function openAiCacheBodyFields(
  policy: CachePolicy | undefined,
  provider: string,
  route: ModelRoute,
  model: string,
): Record<string, unknown> {
  if (!cachingEnabled(policy) || policy === undefined) return {};
  if (!supportsPromptCacheKey(provider, route)) return {};
  const fields: Record<string, unknown> = {};
  if (policy.lineageKey !== undefined && policy.lineageKey.trim().length > 0) {
    fields.prompt_cache_key = promptCacheKeyOf(policy.lineageKey);
  }
  if (policy.ttl === "24h" && supportsPromptCacheRetention(provider, route, model)) {
    fields.prompt_cache_retention = "24h";
  }
  return fields;
}
