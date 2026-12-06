/** One model call's numbers, as the gateway records them. */
export interface TokenReceipt {
  readonly stage: string;
  readonly feature?: string | null;
  readonly inputTokens: number;
  /** Prompt tokens the provider served from its prefix cache. */
  readonly cacheHitTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly costMicroUsd: number;
}

export interface TokenRow {
  readonly stage: string;
  readonly feature: string | null;
  readonly calls: number;
  readonly inputTokens: number;
  readonly cacheHitTokens: number;
  readonly cacheMissTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly costMicroUsd: number;
  /** hit / (hit + miss); 0 when nothing was sent. */
  readonly cacheHitRatio: number;
}

export function cacheHitRatio(hit: number, miss: number): number {
  const total = hit + miss;
  return total <= 0 ? 0 : hit / total;
}

interface Accumulator {
  stage: string;
  feature: string | null;
  calls: number;
  inputTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costMicroUsd: number;
}

function empty(stage: string, feature: string | null): Accumulator {
  return { stage, feature, calls: 0, inputTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, outputTokens: 0, reasoningTokens: 0, costMicroUsd: 0 };
}

function toRow(acc: Accumulator): TokenRow {
  return { ...acc, cacheHitRatio: cacheHitRatio(acc.cacheHitTokens, acc.cacheMissTokens) };
}

/** Aggregates receipts by stage and by (stage, feature). */
export class TokenLedger {
  private readonly stages = new Map<string, Accumulator>();
  private readonly features = new Map<string, Accumulator>();

  record(receipt: TokenReceipt): void {
    const hit = Math.max(0, Math.min(receipt.cacheHitTokens, receipt.inputTokens));
    const miss = Math.max(0, receipt.inputTokens - hit);
    const feature = receipt.feature ?? null;
    const targets = [this.slot(this.stages, receipt.stage, receipt.stage, null)];
    if (feature !== null) targets.push(this.slot(this.features, `${receipt.stage}\u0000${feature}`, receipt.stage, feature));
    for (const acc of targets) {
      acc.calls += 1;
      acc.inputTokens += receipt.inputTokens;
      acc.cacheHitTokens += hit;
      acc.cacheMissTokens += miss;
      acc.outputTokens += receipt.outputTokens;
      acc.reasoningTokens += receipt.reasoningTokens;
      acc.costMicroUsd += receipt.costMicroUsd;
    }
  }

  /** One row per stage, in the order stages first appeared. */
  byStage(): TokenRow[] {
    return [...this.stages.values()].map(toRow);
  }

  stage(stage: string): TokenRow | undefined {
    const acc = this.stages.get(stage);
    return acc === undefined ? undefined : toRow(acc);
  }

  byFeature(stage?: string): TokenRow[] {
    return [...this.features.values()].filter((acc) => stage === undefined || acc.stage === stage).map(toRow);
  }

  total(): TokenRow {
    const sum = empty("total", null);
    for (const acc of this.stages.values()) {
      sum.calls += acc.calls;
      sum.inputTokens += acc.inputTokens;
      sum.cacheHitTokens += acc.cacheHitTokens;
      sum.cacheMissTokens += acc.cacheMissTokens;
      sum.outputTokens += acc.outputTokens;
      sum.reasoningTokens += acc.reasoningTokens;
      sum.costMicroUsd += acc.costMicroUsd;
    }
    return toRow(sum);
  }

  reset(): void {
    this.stages.clear();
    this.features.clear();
  }

  private slot(map: Map<string, Accumulator>, key: string, stage: string, feature: string | null): Accumulator {
    let acc = map.get(key);
    if (acc === undefined) {
      acc = empty(stage, feature);
      map.set(key, acc);
    }
    return acc;
  }
}
