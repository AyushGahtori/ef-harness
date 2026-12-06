import crypto from "node:crypto";
import type { CasBlobStore, CasHolderKind } from "@ef-harness/db";
import { serializeForPrompt } from "./prompt-serialize.js";

/** Default 7-day TTL for deterministic temp-0 / seeded model results. */
export const RESULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface ResultCacheCasPort {
  putBlob(
    content: Uint8Array,
    pin: { readonly holderKind: CasHolderKind; readonly holderId: string },
  ): Promise<{ readonly hash?: string; readonly digest?: string }>;
  getBytes(digest: string): Promise<Uint8Array | null>;
}

export interface ResultCacheKeyInput {
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly systemPrompt?: string;
  readonly zone2?: string;
  readonly messages: readonly { readonly role: string; readonly text: string }[];
  readonly temperature?: number;
  readonly seed?: number;
  readonly responseFormat?: unknown;
  readonly tools?: unknown;
}

export interface CachedResultEnvelope<T = unknown> {
  readonly cacheKey: string;
  readonly promptVersion: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly value: T;
}

export interface ResultCacheLookup<T = unknown> {
  readonly hit: true;
  readonly cacheKey: string;
  readonly digest: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly value: T;
}

interface IndexEntry {
  readonly cacheKey: string;
  readonly digest: string;
  readonly promptVersion: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
}

export interface ResultCacheOptions {
  readonly cas: ResultCacheCasPort | CasBlobStore;
  readonly holderKind?: CasHolderKind;
  readonly holderId?: string;
  readonly ttlMs?: number;
  readonly now?: () => number;
}

/**
 * Only temperature-0 or explicitly seeded calls are deterministic enough for result caching.
 */
export function isDeterministicCacheable(input: Pick<ResultCacheKeyInput, "temperature" | "seed">): boolean {
  return input.temperature === 0 || input.seed !== undefined;
}

export function computeResultCacheKey(input: ResultCacheKeyInput): string {
  const canonical = serializeForPrompt({
    provider: input.provider,
    model: input.model,
    promptVersion: input.promptVersion,
    systemPrompt: input.systemPrompt ?? "",
    zone2: input.zone2 ?? "",
    messages: input.messages,
    temperature: input.temperature ?? null,
    seed: input.seed ?? null,
    responseFormat: input.responseFormat ?? null,
    tools: input.tools ?? null,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * CAS-backed deterministic result cache for temperature-0 / seeded model calls.
 * Stores serialized response envelopes in `CasBlobStore` with a 7-day TTL and
 * explicit `promptVersion` invalidation.
 */
export class DeterministicResultCache {
  private readonly cas: ResultCacheCasPort;
  private readonly holderKind: CasHolderKind;
  private readonly holderId: string;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly index = new Map<string, IndexEntry>();

  constructor(options: ResultCacheOptions) {
    this.cas = options.cas;
    this.holderKind = options.holderKind ?? "research";
    this.holderId = options.holderId ?? "result-cache";
    this.ttlMs = options.ttlMs ?? RESULT_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  async get<T = unknown>(input: ResultCacheKeyInput): Promise<ResultCacheLookup<T> | null> {
    if (!isDeterministicCacheable(input)) return null;
    const cacheKey = computeResultCacheKey(input);
    const entry = this.index.get(cacheKey);
    if (!entry) return null;

    const currentNow = this.now();
    if (entry.promptVersion !== input.promptVersion || currentNow >= entry.expiresAtMs) {
      this.index.delete(cacheKey);
      return null;
    }

    const bytes = await this.cas.getBytes(entry.digest);
    if (!bytes) {
      this.index.delete(cacheKey);
      return null;
    }

    try {
      const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as CachedResultEnvelope<T>;
      if (
        !parsed ||
        parsed.cacheKey !== cacheKey ||
        parsed.promptVersion !== input.promptVersion ||
        currentNow >= parsed.expiresAtMs
      ) {
        this.index.delete(cacheKey);
        return null;
      }
      return {
        hit: true,
        cacheKey,
        digest: entry.digest,
        createdAtMs: parsed.createdAtMs,
        expiresAtMs: parsed.expiresAtMs,
        value: parsed.value,
      };
    } catch {
      this.index.delete(cacheKey);
      return null;
    }
  }

  async set<T = unknown>(
    input: ResultCacheKeyInput,
    value: T,
  ): Promise<{ readonly cacheKey: string; readonly digest: string; readonly expiresAtMs: number } | null> {
    if (!isDeterministicCacheable(input)) return null;
    const cacheKey = computeResultCacheKey(input);
    const createdAtMs = this.now();
    const expiresAtMs = createdAtMs + this.ttlMs;
    const envelope: CachedResultEnvelope<T> = {
      cacheKey,
      promptVersion: input.promptVersion,
      createdAtMs,
      expiresAtMs,
      value,
    };
    const bytes = Buffer.from(JSON.stringify(envelope), "utf8");
    const put = await this.cas.putBlob(bytes, {
      holderKind: this.holderKind,
      holderId: this.holderId,
    });
    const digest = put.hash ?? put.digest ?? "";
    this.index.set(cacheKey, {
      cacheKey,
      digest,
      promptVersion: input.promptVersion,
      createdAtMs,
      expiresAtMs,
    });
    return { cacheKey, digest, expiresAtMs };
  }

  invalidatePromptVersion(promptVersion: string): number {
    let removed = 0;
    for (const [key, entry] of this.index) {
      if (entry.promptVersion === promptVersion) {
        this.index.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  pruneExpired(now = this.now()): number {
    let removed = 0;
    for (const [key, entry] of this.index) {
      if (now >= entry.expiresAtMs) {
        this.index.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  size(): number {
    return this.index.size;
  }
}
