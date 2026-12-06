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
