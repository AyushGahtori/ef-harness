/**
 * The one list of models EF knows: ids offered and used as defaults, output limits and prices, and the
 * replacement for every id a provider has retired. Every price comes from {@link priceCall}.
 *
 * Prices are micro-USD per 1M tokens (so 2_000_000 is $2). Checked 2026-12-22 against the providers' own
 * pricing and deprecation pages (Anthropic, OpenAI, Google, DeepSeek) and OpenRouter's public model list.
 */

export interface TokenRates {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  /** The 5-minute cache-write rate where a provider charges one. */
  readonly cacheWrite: number;
}

export interface ModelEntry {
  readonly provider: string;
  readonly id: string;
  readonly rates: TokenRates;
  readonly maxOutput: number;
  readonly contextWindow: number;
  /** Shown in the pickers. */
  readonly offered?: boolean;
  /** Retired or about to be: the id to use instead. The rates stay so old receipts price correctly. */
  readonly replacement?: string;
  /** A published price change: these rates apply from `at` (epoch ms). */
  readonly later?: { readonly at: number; readonly rates: TokenRates };
  /** Higher rates for a call whose whole prompt is longer than `over` tokens. */
  readonly longPrompt?: { readonly over: number; readonly rates: TokenRates };
}

function rates(input: number, output: number, cacheRead: number, cacheWrite: number = input): TokenRates {
  const micro = (usd: number): number => Math.round(usd * 1_000_000);
  return { input: micro(input), output: micro(output), cacheRead: micro(cacheRead), cacheWrite: micro(cacheWrite) };
}

type Extra = Partial<Pick<ModelEntry, "offered" | "replacement" | "later" | "longPrompt" | "maxOutput" | "contextWindow">>;

function entry(provider: string, id: string, price: TokenRates, extra: Extra = {}): ModelEntry {
  return { provider, id, rates: price, maxOutput: 128_000, contextWindow: 1_000_000, ...extra };
}

const offered: Extra = { offered: true };
const gemini = { maxOutput: 65_536 } as const;
const deepseek = { maxOutput: 393_216, contextWindow: 1_048_576 } as const;
const gpt4 = { maxOutput: 16_384, contextWindow: 128_000 } as const;
const old = { maxOutput: 8_192, contextWindow: 200_000 } as const;

export const MODEL_CATALOG: readonly ModelEntry[] = [
  entry("anthropic", "claude-fable-5-2", rates(8, 40, 0.2, 10), offered),
  entry("anthropic", "claude-opus-5-6", rates(4, 20, 0.2, 5), offered),
  entry("anthropic", "claude-sonnet-5-6", rates(2, 10, 0.1, 2.5), offered),
  entry("anthropic", "claude-haiku-5-5", rates(0.1, 0.5, 0.01, 0.125), {
    offered: true,
    longPrompt: { over: 100_000, rates: rates(0.5, 2.5, 0.05, 0.625) },
  }),
  // Still served, not offered.
  entry("anthropic", "claude-fable-5-1", rates(10, 50, 0.25, 12.5)),
  entry("anthropic", "claude-opus-5-5", rates(4, 20, 0.2, 5)),
  entry("anthropic", "claude-sonnet-5-5", rates(2, 10, 0.1, 2.5)),
  entry("anthropic", "claude-sonnet-4-6", rates(3, 15, 0.3, 3.75)),
  entry("anthropic", "claude-haiku-4-5", rates(1, 5, 0.1, 1.25), { maxOutput: 64_000, contextWindow: 200_000 }),
  // Retired.
  ...["claude-3-5-sonnet-latest", "claude-3-7-sonnet-latest", "claude-sonnet-4", "claude-sonnet-4-0", "claude-sonnet-4-20250514", "claude-sonnet-4-5"].map(
    (id) => entry("anthropic", id, rates(3, 15, 0.3, 3.75), { ...old, replacement: "claude-sonnet-5-6" }),
  ),
  ...["claude-opus-4", "claude-opus-4-0", "claude-opus-4-20250514", "claude-opus-4-1"].map((id) =>
    entry("anthropic", id, rates(15, 75, 1.5, 18.75), { ...old, replacement: "claude-opus-5-6" }),
  ),
  ...["claude-3-5-haiku-latest", "claude-3-5-haiku-20241022", "claude-3-haiku-20240307"].map((id) =>
    entry("anthropic", id, rates(0.8, 4, 0.08, 1), { ...old, replacement: "claude-haiku-5-5" }),
  ),

  // OpenAI. Only ids that take function tools on Chat Completions are offered.
  entry("openai", "gpt-6-sol", rates(2, 10, 0.2, 2.5), offered),
  entry("openai", "gpt-6-luna", rates(0.1, 0.5, 0.01, 0.125), offered),
  entry("openai", "gpt-5.6-sol", rates(5, 30, 0.5, 6.25), offered),
  entry("openai", "gpt-5.6-terra", rates(2, 12, 0.2, 2.5), offered),
  entry("openai", "gpt-5.6-luna", rates(0.2, 1.2, 0.02, 0.25), offered),
  entry("openai", "gpt-5.4", rates(2.5, 15, 0.25)),
  entry("openai", "gpt-6.2-sol", rates(2, 10, 0.1, 2.5)),
  entry("openai", "gpt-6.1-sol", rates(2, 10, 0.1, 2.5)),
  entry("openai", "gpt-6.1-terra", rates(1, 5, 0.05, 1.25)),
  entry("openai", "gpt-4o", rates(2.5, 10, 1.25), { ...gpt4, replacement: "gpt-6-sol" }),
  entry("openai", "gpt-4.1", rates(2, 8, 0.5), { ...gpt4, replacement: "gpt-6-sol" }),
  entry("openai", "gpt-4o-mini", rates(0.15, 0.6, 0.075), { ...gpt4, replacement: "gpt-6-luna" }),
  entry("openai", "gpt-4.1-mini", rates(0.4, 1.6, 0.1), { ...gpt4, replacement: "gpt-6-luna" }),
  entry("openai", "gpt-5", rates(2.5, 10, 0.25), { replacement: "gpt-6-sol" }),
  entry("openai", "gpt-5-mini", rates(0.25, 2, 0.03), { replacement: "gpt-6-luna" }),
  entry("openai", "o3", rates(2, 8, 0.5), { replacement: "gpt-6-sol" }),
  entry("openai", "o4-mini", rates(1.1, 4.4, 0.28), { replacement: "gpt-6-luna" }),
  entry("openai", "o3-mini", rates(1.1, 4.4, 0.55), { replacement: "gpt-6-luna" }),

  entry("gemini", "gemini-3.8-flash", rates(0.75, 3.75, 0.075), {
    ...gemini,
    offered: true,
    later: { at: Date.UTC(2027, 0, 1), rates: rates(1.5, 7.5, 0.15) },
  }),
  entry("gemini", "gemini-3.5-flash-lite", rates(0.3, 2.5, 0.03), { ...gemini, offered: true }),
  entry("gemini", "gemini-3.1-pro-preview", rates(2, 12, 0.2), {
    ...gemini,
    offered: true,
    longPrompt: { over: 200_000, rates: rates(4, 18, 0.4) },
  }),
  entry("gemini", "gemini-2.5-flash-lite", rates(0.1, 0.4, 0.01), gemini),
  entry("gemini", "gemini-2.5-pro", rates(1.25, 10, 0.3125), { ...gemini, replacement: "gemini-3.8-flash" }),
  entry("gemini", "gemini-2.5-flash", rates(0.3, 2.5, 0.03), { ...gemini, replacement: "gemini-3.5-flash-lite" }),
  entry("gemini", "gemini-2.0-flash", rates(0.1, 0.4, 0.025), { ...gemini, replacement: "gemini-3.5-flash-lite" }),

  // DeepSeek rates are the peak ones; off-peak is half (the gateway applies it).
  // `deepseek-flash` serves DeepSeek-V4.1-Flash-1214 (Dec 14, 2026); legacy/explicit aliases normalize to it.
  entry("deepseek", "deepseek-flash", rates(0.3, 1.2, 0.006), { ...deepseek, offered: true }),
  entry("deepseek", "deepseek-v4-pro", rates(1.32, 3.96, 0.044), { ...deepseek, offered: true }),
  entry("deepseek", "deepseek-v4.1-flash-1214", rates(0.3, 1.2, 0.006), { ...deepseek, replacement: "deepseek-flash" }),
  entry("deepseek", "deepseek-v4.1-flash", rates(0.3, 1.2, 0.006), { ...deepseek, replacement: "deepseek-flash" }),
  entry("deepseek", "deepseek-v4-flash", rates(0.3, 1.2, 0.006), { ...deepseek, replacement: "deepseek-flash" }),
  entry("deepseek", "deepseek-chat", rates(0.27, 1.1, 0.07), { ...deepseek, replacement: "deepseek-flash" }),
  entry("deepseek", "deepseek-reasoner", rates(0.55, 2.19, 0.14), { ...deepseek, replacement: "deepseek-flash" }),

  entry("openrouter", "anthropic/claude-sonnet-5.6", rates(2, 10, 0.1, 2.5), offered),
  entry("openrouter", "anthropic/claude-opus-5.6", rates(4, 20, 0.2, 5), offered),
  entry("openrouter", "anthropic/claude-haiku-5.5", rates(0.1, 0.5, 0.01, 0.125), offered),
  entry("openrouter", "openai/gpt-6-sol", rates(2, 10, 0.2, 2.5), offered),
  entry("openrouter", "google/gemini-3.8-flash", rates(0.825, 4.125, 0.0825), { ...gemini, offered: true }),
  entry("openrouter", "deepseek/deepseek-v4.1-flash-1214", rates(0.015, 0.06, 0.0003), { ...deepseek, offered: true }),
  entry("openrouter", "deepseek/deepseek-v4-pro", rates(0.77416, 1.5734, 0.2), { ...deepseek, offered: true }),
  entry("openrouter", "deepseek/deepseek-v4.1-flash-1017", rates(0.04, 0.3, 0.0111), { ...deepseek, replacement: "deepseek/deepseek-v4.1-flash-1214" }),
  entry("openrouter", "deepseek/deepseek-v4.1-flash", rates(0.05, 0.24, 0.018), { ...deepseek, replacement: "deepseek/deepseek-v4.1-flash-1214" }),
  entry("openrouter", "deepseek/deepseek-chat", rates(0.27, 1.1, 0.07), { maxOutput: 16_000, contextWindow: 163_840 }),
  entry("openrouter", "openai/gpt-4o-mini", rates(0.15, 0.6, 0.075), gpt4),
  entry("openrouter", "anthropic/claude-3.5-sonnet", rates(3, 15, 0.3, 3.75), { replacement: "anthropic/claude-sonnet-5.6" }),
  entry("openrouter", "anthropic/claude-sonnet-4", rates(3, 15, 0.3, 3.75), { replacement: "anthropic/claude-sonnet-5.6" }),
  entry("openrouter", "openai/gpt-5", rates(1.25, 10, 0.125), { replacement: "openai/gpt-6-sol" }),
  entry("openrouter", "google/gemini-2.5-pro", rates(1.25, 10, 0.3125), { replacement: "google/gemini-3.8-flash" }),
  entry("openrouter", "deepseek/deepseek-r1", rates(0.55, 2.19, 0.14), { replacement: "deepseek/deepseek-v4.1-flash-1214" }),
];

/** Default ids per API provider: `strong` plans and reviews, `cheap` does the light calls. */
export const PROVIDER_DEFAULTS = {
  deepseek: { strong: "deepseek-flash", cheap: "deepseek-flash" },
  openai: { strong: "gpt-6-sol", cheap: "gpt-6-luna" },
  openrouter: { strong: "anthropic/claude-sonnet-5.6", cheap: "deepseek/deepseek-v4.1-flash-1214" },
  anthropic: { strong: "claude-sonnet-5-6", cheap: "claude-haiku-5-5" },
  gemini: { strong: "gemini-3.8-flash", cheap: "gemini-3.5-flash-lite" },
} as const;

export function offeredModels(provider: string): readonly string[] {
  return MODEL_CATALOG.filter((model) => model.provider === provider && model.offered).map((model) => model.id);
}

const DATE_SUFFIX = /-(20\d{6}|20\d\d-\d\d-\d\d)$/;

/** The catalog entry for a model; the same id under another provider name counts (hosted routes). */
export function findModel(provider: string, model: string): ModelEntry | undefined {
  const bare = model.replace(/^opencode:[^/]+\//, "").replace(/\[1m\]$/, "");
  for (const id of [bare, bare.replace(DATE_SUFFIX, "")]) {
    const found =
      MODEL_CATALOG.find((row) => row.provider === provider && row.id === id) ?? MODEL_CATALOG.find((row) => row.id === id);
    if (found) return found;
  }
  return undefined;
}

/** A saved or default id that the provider has retired, swapped for its replacement. Others pass unchanged. */
export function currentModel(provider: string, model: string): string {
  if (provider === "custom") return model;
  const row = MODEL_CATALOG.find(
    (candidate) => candidate.provider === provider && (candidate.id === model || candidate.id === model.replace(DATE_SUFFIX, "")),
  );
  return row?.replacement ?? model;
}

/** The output limit for a model, or `fallback` when the model is not in the catalog. */
export function modelOutputLimit(provider: string, model: string, fallback: number): number {
  return findModel(provider, model)?.maxOutput ?? fallback;
}

/** The highest rate of each kind among current models: what an unknown model is counted at. */
export const UNKNOWN_MODEL_RATES: TokenRates = MODEL_CATALOG.filter((row) => !row.replacement).reduce<TokenRates>(
  (max, row) => ({
    input: Math.max(max.input, row.rates.input),
    output: Math.max(max.output, row.rates.output),
    cacheRead: Math.max(max.cacheRead, row.rates.cacheRead),
    cacheWrite: Math.max(max.cacheWrite, row.rates.cacheWrite),
  }),
  { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
);

const LOCAL_PROVIDERS = new Set(["local", "ollama", "lmstudio", "lm_studio"]);
/** Receipts of subscription and local backends are named `<backend>/<model>`; they cost nothing per token. */
const BACKEND_PREFIX = /^(cursor|codex|copilot|gemini|claude-code|opencode|ollama|lmstudio|openai)\//;

export interface CallUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
  readonly reasoningTokens: number;
}

export interface PricedCall {
  readonly costMicroUsd: number;
  /** True when the model is not in the catalog, so the price is a deliberately high guess. */
  readonly unknownModel: boolean;
}

/**
 * Anthropic's web search costs 10 USD per 1,000 searches, on top of the tokens. A failed search is not billed
 * and not counted. Source: platform.claude.com/docs/en/about-claude/pricing, "Web search tool" (read December 2026).
 * OpenAI's "web_search" is 10 USD per 1,000 calls too, its search content billed as input tokens
 * (developers.openai.com/api/docs/pricing, read December 2026 through a search tool's summary).
 */
export const WEB_SEARCH_MICRO_USD = 10_000;

/**
 * The price of one call by the model that was used. Cache writes are passed already scaled for a 1-hour
 * lifetime. An unknown model is counted at the highest catalog rates, never as free.
 */
export function priceCall(provider: string, model: string, usage: CallUsage, at: number): PricedCall {
  if (LOCAL_PROVIDERS.has(provider) || (provider !== "openrouter" && provider !== "custom" && BACKEND_PREFIX.test(model))) {
    return { costMicroUsd: 0, unknownModel: false };
  }
  const found = findModel(provider, model);
  // Anthropic counts cached tokens outside `input`; the others count them inside it.
  const prompt =
    provider === "anthropic"
      ? usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens
      : usage.inputTokens;
  let price = found?.rates ?? UNKNOWN_MODEL_RATES;
  if (found?.later && at >= found.later.at) price = found.later.rates;
  if (found?.longPrompt && prompt > found.longPrompt.over) price = found.longPrompt.rates;
  const input = provider === "anthropic" ? usage.inputTokens : Math.max(0, usage.inputTokens - usage.cacheReadInputTokens);
  // OpenAI-style completion counts include reasoning; Gemini's candidate count and Anthropic's do not need it taken out.
  const output =
    provider === "anthropic" || provider === "gemini" ? usage.outputTokens : Math.max(0, usage.outputTokens - usage.reasoningTokens);
  const micro = (tokens: number, rate: number): number => Math.ceil((tokens * rate) / 1_000_000);
  return {
    costMicroUsd:
      micro(input, price.input) +
      micro(output + usage.reasoningTokens, price.output) +
      micro(usage.cacheReadInputTokens, price.cacheRead) +
      micro(usage.cacheCreationInputTokens, price.cacheWrite),
    unknownModel: !found,
  };
}

/** True when a provider's error says the model id itself is the problem. */
export function isModelNotFound(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status = (error as { httpStatus?: unknown }).httpStatus;
  const text = `${(error as { providerCode?: unknown }).providerCode ?? ""} ${error.message}`;
  if (status === 404 && /model/i.test(text)) return true;
  return /model_not_found|model[^.]{0,80}(does not exist|not found|is not found|has been retired|is retired|decommissioned|no longer (available|supported))|no endpoints found for/i.test(
    text,
  );
}

const LIST_URLS: Readonly<Record<string, string>> = {
  anthropic: "https://api.anthropic.com/v1/models?limit=1000",
  openai: "https://api.openai.com/v1/models",
  openrouter: "https://openrouter.ai/api/v1/models",
  deepseek: "https://api.deepseek.com/models",
  gemini: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
};

/** Asks the provider which models this key may use. Empty when the provider cannot be asked. */
export async function listProviderModels(
  provider: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<readonly string[]> {
  const url = LIST_URLS[provider];
  if (!url) return [];
  const headers: Record<string, string> =
    provider === "anthropic"
      ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
      : provider === "gemini"
        ? { "x-goog-api-key": apiKey }
        : { authorization: `Bearer ${apiKey}` };
  try {
    const response = await fetchImpl(url, { method: "GET", headers, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return [];
    const body = (await response.json()) as { data?: unknown; models?: unknown };
    const rows = (Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : []) as readonly {
      id?: unknown;
      name?: unknown;
    }[];
    return rows
      .map((row) => (typeof row.id === "string" ? row.id : typeof row.name === "string" ? row.name.replace(/^models\//, "") : ""))
      .filter((id) => id.length > 0);
  } catch {
    return [];
  }
}

/**
 * The model to use instead of one the provider refused: the first of the same provider's defaults it does
 * list, preferring the refused model's tier. Null when the list is unavailable or holds neither.
 */
export function substituteModel(provider: string, refused: string, listed: readonly string[]): string | null {
  if (!(provider in PROVIDER_DEFAULTS)) return null;
  const defaults = PROVIDER_DEFAULTS[provider as keyof typeof PROVIDER_DEFAULTS];
  const has = (id: string): boolean => listed.some((row) => row === id || row.replace(DATE_SUFFIX, "") === id);
  const price = findModel(provider, refused)?.rates.output;
  const cheapFirst = price !== undefined && price <= (findModel(provider, defaults.cheap)?.rates.output ?? 0);
  const order = [
    ...(cheapFirst ? [defaults.cheap, defaults.strong] : [defaults.strong, defaults.cheap]),
    ...offeredModels(provider),
  ];
  return order.find((id) => id !== refused && has(id)) ?? null;
}
