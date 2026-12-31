import { createHash } from "node:crypto";
import { NormalizedModelError } from "./model-error.js";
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

/**
 * OpenAI models that take explicit cache breakpoints on an API key: GPT-5.6 to GPT-5.9 and GPT-6. An allow list,
 * because a field an older model does not know is a 400.
 */
export function supportsCacheBreakpoints(provider: string, route: ModelRoute, model: string): boolean {
  return provider === "openai" && route === "api_key" && /^gpt-(5\.[6-9]|6)(-|$)/.test(model.toLowerCase());
}

const refusedBreakpointModels = new Set<string>();

/** A model that answered 400 about `prompt_cache` gets no breakpoints from now on (for this process). */
export function refuseCacheBreakpoints(model: string): void {
  refusedBreakpointModels.add(model.toLowerCase());
}

export function cacheBreakpointsRefused(model: string): boolean {
  return refusedBreakpointModels.has(model.toLowerCase());
}

/**
 * True when this call marks explicit breakpoints: the caller declared a stable prefix shorter than its messages, the
 * caching is on, the model takes breakpoints, and it has not refused them. Otherwise nothing is sent: the provider's
 * default already marks the last message.
 */
export function explicitBreakpointsOn(input: {
  readonly provider: string;
  readonly route: ModelRoute;
  readonly model: string;
  readonly cache: CachePolicy | undefined;
  readonly stableMessageCount: number | undefined;
  readonly messageCount: number;
}): boolean {
  if (!cachingEnabled(input.cache) || input.stableMessageCount === undefined) return false;
  if (input.stableMessageCount >= input.messageCount) return false;
  return supportsCacheBreakpoints(input.provider, input.route, input.model) && !cacheBreakpointsRefused(input.model);
}

/** The explicit breakpoint field, as the provider reads it on the last block that is marked. */
export const EXPLICIT_BREAKPOINT = { mode: "explicit" } as const;

/**
 * A 400 that names `prompt_cache` means the model refused the breakpoint fields. The request is sent once more without
 * them (the refusal is remembered, so the next call does not send them either). Anything else is passed on.
 * The retry happens only before any event, so a stream that already told the caller something is never repeated.
 */
export async function* retryWithoutCacheBreakpoints<T>(
  model: string,
  send: () => AsyncIterable<T>,
): AsyncIterable<T> {
  let yielded = false;
  try {
    for await (const event of send()) {
      yielded = true;
      yield event;
    }
  } catch (error) {
    if (yielded || !isPromptCacheRefusal(error)) throw error;
    refuseCacheBreakpoints(model);
    yield* send();
  }
}

function isPromptCacheRefusal(error: unknown): boolean {
  if (!(error instanceof NormalizedModelError)) return false;
  return error.httpStatus === 400 && /prompt_cache/i.test(`${error.message} ${error.providerCode ?? ""}`);
}
