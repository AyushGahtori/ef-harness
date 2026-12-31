import { createHash } from "node:crypto";

/**
 * Imitates DeepSeek's prefix cache. A unit is persisted at each request boundary (the end of the
 * input and the end of the output). A new request counts as cache hit the longest prefix it shares
 * with any stored unit, rounded down to whole cache blocks; everything after that is a miss.
 * A request that starts with a whole stored unit is the special case of the longest match, and two
 * forks of one parent hit the parent's part even though their volatile tails differ.
 *
 * Tokens are whitespace words: the same unit the planner's token counter uses. DeepSeek caches in
 * 64-token blocks, so that is the default `blockSize`; hand-made tests use 1.
 */
export interface SimulatedRequest {
  readonly inputTokens: number;
  readonly hitTokens: number;
  readonly missTokens: number;
  readonly outputTokens: number;
}

export function tokenize(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

export class PrefixCacheSimulator {
  private readonly units: string[][] = [];

  constructor(private readonly blockSize = 64) {}

  request(input: readonly string[], output: readonly string[]): SimulatedRequest {
    let shared = 0;
    for (const unit of this.units) shared = Math.max(shared, commonPrefix(input, unit));
    const hit = Math.floor(shared / this.blockSize) * this.blockSize;
    this.units.push([...input], [...input, ...output]);
    return { inputTokens: input.length, hitTokens: hit, missTokens: input.length - hit, outputTokens: output.length };
  }

  get storedUnits(): number {
    return this.units.length;
  }
}

function commonPrefix(input: readonly string[], unit: readonly string[]): number {
  const limit = Math.min(input.length, unit.length);
  let index = 0;
  while (index < limit && input[index] === unit[index]) index += 1;
  return index;
}

/*
 * Provider modes (B5). Each one takes the request the way the provider stores it: a list of content
 * blocks, the indices the request marks for caching, and the words the model answers with. The
 * `longest-prefix` mode above is kept as it was; the four rules below are the ones the provider docs
 * describe. Each stores only what its rule stores, and matches a later request only as its rule says.
 */

export const CACHE_MODES = ["longest-prefix", "deepseek-units", "openai-breakpoint", "anthropic-marks"] as const;
export type CacheMode = (typeof CACHE_MODES)[number];

/** A content block of one request, as its words. */
export type WireBlock = readonly string[];

export interface WireRequest {
  /** Blocks in the order the provider reads them: tool definitions, system, then the messages. */
  readonly blocks: readonly WireBlock[];
  /**
   * Blocks the request marks for caching (`cache_control` or `prompt_cache_breakpoint`). Undefined means the
   * provider's default: OpenAI then writes at the end of the input, and Anthropic (which has no default) writes nothing.
   */
  readonly marks?: readonly number[];
  /** What the model answered: stored by DeepSeek with the input, never sent back by EF's worker. */
  readonly output: readonly string[];
}

export interface CacheModeSimulator {
  readonly mode: CacheMode;
  /** Whole-block granularity of a hit: 64 for DeepSeek, 128 for OpenAI, 1 for Anthropic (exact prefixes). */
  readonly blockSize: number;
  request(wire: WireRequest): SimulatedRequest;
}

export const MODE_BLOCK_SIZE: Readonly<Record<CacheMode, number>> = {
  "longest-prefix": 64,
  "deepseek-units": 64,
  "openai-breakpoint": 128,
  "anthropic-marks": 1,
};

/** Anthropic looks back this many blocks from each marked block for a stored entry. */
export const ANTHROPIC_LOOKBACK_BLOCKS = 20;

export function flattenBlocks(blocks: readonly WireBlock[]): string[] {
  return blocks.flat();
}

/**
 * SHA-256 over the first `length` words, for each length asked. The key of a prefix depends only on its words, so the
 * same prefix gets the same key in every request.
 */
function prefixKeys(words: readonly string[], lengths: Iterable<number>): Map<number, string> {
  const wanted = [...new Set(lengths)].filter((length) => length <= words.length).sort((a, b) => a - b);
  const keys = new Map<number, string>();
  const hash = createHash("sha256");
  let at = 0;
  for (const length of wanted) {
    for (; at < length; at += 1) hash.update(`${words[at]}\u0001`);
    keys.set(length, hash.copy().digest("hex"));
  }
  return keys;
}

function blockEnds(blocks: readonly WireBlock[]): number[] {
  const ends: number[] = [];
  let total = 0;
  for (const block of blocks) {
    total += block.length;
    ends.push(total);
  }
  return ends;
}

function roundDown(length: number, blockSize: number): number {
  return Math.floor(length / blockSize) * blockSize;
}

/**
 * DeepSeek: a unit at the end of the input and one at the end of the output, matched only in full (a later request
 * must start with the whole unit). A prefix at a block boundary is stored once it has been sent twice. No fixed
 * interval is modelled, so the hits are a lower bound.
 */
class DeepSeekUnitsMode implements CacheModeSimulator {
  readonly mode = "deepseek-units" as const;
  readonly blockSize = MODE_BLOCK_SIZE["deepseek-units"];
  private readonly units: { readonly length: number; readonly key: string }[] = [];
  private readonly sentCount = new Map<string, number>();
  private readonly stored = new Map<string, number>();

  request(wire: WireRequest): SimulatedRequest {
    const words = flattenBlocks(wire.blocks);
    const outputWords = [...wire.output];
    const inputLength = words.length;
    const boundaries: number[] = [];
    for (let length = this.blockSize; length <= inputLength; length += this.blockSize) boundaries.push(length);
    const keys = prefixKeys([...words, ...outputWords], [...boundaries, inputLength, inputLength + outputWords.length, ...this.units.map((unit) => unit.length)]);

    let hit = 0;
    for (const [key, length] of this.stored) {
      if (length <= inputLength && keys.get(length) === key) hit = Math.max(hit, length);
    }
    for (const unit of this.units) {
      if (unit.length <= inputLength && keys.get(unit.length) === unit.key) hit = Math.max(hit, roundDown(unit.length, this.blockSize));
    }
    hit = Math.min(hit, inputLength);

    for (const length of boundaries) {
      const key = keys.get(length)!;
      const count = (this.sentCount.get(key) ?? 0) + 1;
      this.sentCount.set(key, count);
      if (count >= 2) this.stored.set(key, length);
    }
    this.units.push({ length: inputLength, key: keys.get(inputLength)! });
    if (outputWords.length > 0) this.units.push({ length: inputLength + outputWords.length, key: keys.get(inputLength + outputWords.length)! });
    return { inputTokens: inputLength, hitTokens: hit, missTokens: inputLength - hit, outputTokens: outputWords.length };
  }
}

/**
 * OpenAI with explicit breakpoints: a write happens only at a marked block (or at the end of the input when nothing is
 * marked). A later request hits the longest stored write it starts with, rounded down to whole blocks.
 */
class OpenAIBreakpointMode implements CacheModeSimulator {
  readonly mode = "openai-breakpoint" as const;
  readonly blockSize = MODE_BLOCK_SIZE["openai-breakpoint"];
  private readonly writes = new Map<string, number>();

  request(wire: WireRequest): SimulatedRequest {
    const words = flattenBlocks(wire.blocks);
    const inputLength = words.length;
    const ends = blockEnds(wire.blocks);
    const offsets = wire.marks === undefined ? [inputLength] : wire.marks.map((index) => ends[index]!);
    const keys = prefixKeys(words, [...offsets, ...this.writes.values()]);

    let hit = 0;
    for (const [key, length] of this.writes) {
      if (length <= inputLength && keys.get(length) === key) hit = Math.max(hit, roundDown(length, this.blockSize));
    }
    hit = Math.min(hit, inputLength);
    for (const offset of offsets) this.writes.set(keys.get(offset)!, offset);
    return { inputTokens: inputLength, hitTokens: hit, missTokens: inputLength - hit, outputTokens: wire.output.length };
  }
}

/**
 * Anthropic: each marked block stores the prefix that ends there. A marked block also looks back up to
 * ANTHROPIC_LOOKBACK_BLOCKS blocks for a stored prefix and reads the longest one it finds. Exact tokens, no rounding.
 */
class AnthropicMarksMode implements CacheModeSimulator {
  readonly mode = "anthropic-marks" as const;
  readonly blockSize = MODE_BLOCK_SIZE["anthropic-marks"];
  private readonly entries = new Set<string>();

  request(wire: WireRequest): SimulatedRequest {
    const words = flattenBlocks(wire.blocks);
    const inputLength = words.length;
    const ends = blockEnds(wire.blocks);
    const keys = prefixKeys(words, ends);
    const blockKey = (index: number): string => keys.get(ends[index]!)!;
    const marks = wire.marks ?? [];

    let hit = 0;
    for (const mark of marks) {
      for (let index = mark; index >= Math.max(0, mark - ANTHROPIC_LOOKBACK_BLOCKS + 1); index -= 1) {
        if (this.entries.has(blockKey(index))) {
          hit = Math.max(hit, ends[index]!);
          break;
        }
      }
    }
    for (const mark of marks) this.entries.add(blockKey(mark));
    return { inputTokens: inputLength, hitTokens: hit, missTokens: inputLength - hit, outputTokens: wire.output.length };
  }
}

/** The existing longest-prefix rule, on the flattened request. */
class LongestPrefixMode implements CacheModeSimulator {
  readonly mode = "longest-prefix" as const;
  readonly blockSize = MODE_BLOCK_SIZE["longest-prefix"];
  private readonly inner = new PrefixCacheSimulator(MODE_BLOCK_SIZE["longest-prefix"]);

  request(wire: WireRequest): SimulatedRequest {
    return this.inner.request(flattenBlocks(wire.blocks), wire.output);
  }
}

export function createCacheModeSimulator(mode: CacheMode): CacheModeSimulator {
  switch (mode) {
    case "longest-prefix":
      return new LongestPrefixMode();
    case "deepseek-units":
      return new DeepSeekUnitsMode();
    case "openai-breakpoint":
      return new OpenAIBreakpointMode();
    case "anthropic-marks":
      return new AnthropicMarksMode();
  }
}
