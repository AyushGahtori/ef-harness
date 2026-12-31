import type { UsageReceiptRow } from "@ef-harness/shared-contracts";
import { TokenLedger, cacheHitRatio, promptTokensOf, type TokenReceipt, type TokenRow } from "./token-ledger.js";

/** Why a call did not read its whole prompt from the cache, as far as the receipts can tell. */
export type MissReason =
  /** First call of its lineage: nothing was cached yet. */
  | "cold"
  /** The role text or stage guide changed since the previous call of the lineage. */
  | "t0"
  /** The project snapshot changed. */
  | "t1"
  /** The session history changed in a way other than appending. */
  | "t2"
  /** Layers all match the previous call: the new tail is the only uncached part, which is expected. */
  | "tail"
  /** The receipt carries no layer hashes (older receipts, or calls that did not use a prompt layout). */
  | "unknown";

export interface CacheRoleRow {
  readonly role: string;
  readonly calls: number;
  /** Whole prompt tokens sent, cached or not. */
  readonly promptTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** cache read / whole prompt, 0 when nothing was sent. */
  readonly hitRatio: number;
  /**
   * `hitRatio` over the warm calls only: every call except the first of its lineage. A short task's cold
   * start is not read as a cache fault. 0 when a role has no warm call.
   */
  readonly warmHitRatio: number;
  /**
   * Money the cache saved on prompt tokens, in micro-USD: what the prompts would have cost with no
   * caching minus what they did cost. Negative when cache writes cost more than the reads saved.
   */
  readonly savedMicroUsd: number;
  /** Calls that missed, counted by the first layer that differs from the lineage's previous call. */
  readonly misses: Readonly<Record<MissReason, number>>;
}

export interface CacheDiagnostics {
  readonly project: string | null;
  readonly total: Omit<CacheRoleRow, "role" | "misses"> & { readonly misses: Readonly<Record<MissReason, number>> };
  readonly roles: readonly CacheRoleRow[];
}

/** Prices a prompt in micro-USD. Supplied by the gateway so this module stays free of price tables. */
export type PromptPricer = (
  provider: string,
  model: string,
  usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadInputTokens: number;
    readonly cacheCreationInputTokens: number;
    readonly reasoningTokens: number;
  },
  timestampMs: number,
  cacheTtl: string | undefined,
) => number;

function emptyMisses(): Record<MissReason, number> {
  return { cold: 0, t0: 0, t1: 0, t2: 0, tail: 0, unknown: 0 };
}

function usageOf(row: UsageReceiptRow): {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
  reasoningTokens: number;
} {
  return {
    inputTokens: row.inputTokens,
    outputTokens: 0,
    cacheReadInputTokens: row.cachedTokens,
    cacheCreationInputTokens: row.cacheWriteTokens ?? 0,
    reasoningTokens: 0,
  };
}

/** The ledger receipt for one persisted usage row. Rows saved before the cache fields existed still work. */
export function tokenReceiptOf(row: UsageReceiptRow): TokenReceipt {
  const usage = usageOf(row);
  return {
    stage: row.stage ?? row.role,
    feature: row.feature.length > 0 ? row.feature : null,
    role: row.role,
    inputTokens: promptTokensOf(row.provider, usage),
    cacheHitTokens: row.cachedTokens,
    cacheWriteTokens: row.cacheWriteTokens ?? 0,
    outputTokens: row.outputTokens,
    reasoningTokens: row.reasoningTokens,
    costMicroUsd: row.costMicroUsd,
  };
}

/** The `TokenLedger` the gateway would hold had it never restarted. Only dollar-priced API receipts count. */
export function rebuildTokenLedger(rows: readonly UsageReceiptRow[], project?: string): TokenLedger {
  return TokenLedger.fromReceipts(
    rows.filter((row) => row.currency === "micro_usd" && (project === undefined || row.project === project)).map(tokenReceiptOf),
  );
}

function missReasonOf(row: UsageReceiptRow, previous: UsageReceiptRow | undefined): MissReason | null {
  const prompt = promptTokensOf(row.provider, usageOf(row));
  if (prompt > 0 && row.cachedTokens >= prompt) return null;
  if (previous === undefined) return "cold";
  if (row.t0Hash === undefined || row.t1Hash === undefined || row.t2Hash === undefined) return "unknown";
  if (previous.t0Hash === undefined || previous.t1Hash === undefined || previous.t2Hash === undefined) return "unknown";
  if (row.t0Hash !== previous.t0Hash) return "t0";
  if (row.t1Hash !== previous.t1Hash) return "t1";
  // History only grows. A history that no longer extends the previous call's is a rewrite; this
  // check cannot tell the two apart from hashes alone, so a changed t2 means "history moved".
  if (row.t2Hash !== previous.t2Hash) return "t2";
  return "tail";
}

/**
 * Per-role cache report for one project (or all receipts when `project` is omitted).
 * Built only from persisted receipts, so it survives a restart.
 */
export function buildCacheDiagnostics(
  rows: readonly UsageReceiptRow[],
  price: PromptPricer,
  project?: string,
): CacheDiagnostics {
  const scoped = rows
    .filter((row) => row.currency === "micro_usd" && (project === undefined || row.project === project))
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp);

  const ledgerRows: TokenRow[] = rebuildTokenLedger(scoped).byRole();
  const saved = new Map<string, number>();
  const misses = new Map<string, Record<MissReason, number>>();
  const lastByLineage = new Map<string, UsageReceiptRow>();
  const totalMisses = emptyMisses();
  let totalSaved = 0;
  const warm = new Map<string, { promptTokens: number; cacheReadTokens: number }>();
  const totalWarm = { promptTokens: 0, cacheReadTokens: 0 };

  for (const row of scoped) {
    const usage = usageOf(row);
    const withCache = price(row.provider, row.model, usage, row.timestamp, row.cacheTtl);
    const withoutCache = price(
      row.provider,
      row.model,
      { ...usage, inputTokens: promptTokensOf(row.provider, usage), cacheReadInputTokens: 0, cacheCreationInputTokens: 0 },
      row.timestamp,
      undefined,
    );
    const delta = withoutCache - withCache;
    saved.set(row.role, (saved.get(row.role) ?? 0) + delta);
    totalSaved += delta;

    const lineage = row.lineageKey === undefined ? `${row.project}:${row.role}` : row.lineageKey;
    const previous = lastByLineage.get(lineage);
    const reason = missReasonOf(row, previous);
    if (previous !== undefined) {
      const prompt = promptTokensOf(row.provider, usage);
      const perRole = warm.get(row.role) ?? { promptTokens: 0, cacheReadTokens: 0 };
      perRole.promptTokens += prompt;
      perRole.cacheReadTokens += row.cachedTokens;
      warm.set(row.role, perRole);
      totalWarm.promptTokens += prompt;
      totalWarm.cacheReadTokens += row.cachedTokens;
    }
    lastByLineage.set(lineage, row);
    if (reason !== null) {
      const perRole = misses.get(row.role) ?? emptyMisses();
      perRole[reason] += 1;
      misses.set(row.role, perRole);
      totalMisses[reason] += 1;
    }
  }

  const warmRatio = (hit: number, prompt: number): number =>
    Number(cacheHitRatio(hit, Math.max(0, prompt - hit)).toFixed(4));
  const toRoleRow = (ledgerRow: TokenRow): CacheRoleRow => ({
    role: ledgerRow.stage,
    calls: ledgerRow.calls,
    promptTokens: ledgerRow.inputTokens,
    cacheReadTokens: ledgerRow.cacheHitTokens,
    cacheWriteTokens: ledgerRow.cacheWriteTokens,
    hitRatio: Number(ledgerRow.cacheHitRatio.toFixed(4)),
    warmHitRatio: warmRatio(warm.get(ledgerRow.stage)?.cacheReadTokens ?? 0, warm.get(ledgerRow.stage)?.promptTokens ?? 0),
    savedMicroUsd: saved.get(ledgerRow.stage) ?? 0,
    misses: misses.get(ledgerRow.stage) ?? emptyMisses(),
  });
  const roles = ledgerRows.map(toRoleRow);
  const sum = roles.reduce(
    (acc, row) => ({
      calls: acc.calls + row.calls,
      promptTokens: acc.promptTokens + row.promptTokens,
      cacheReadTokens: acc.cacheReadTokens + row.cacheReadTokens,
      cacheWriteTokens: acc.cacheWriteTokens + row.cacheWriteTokens,
    }),
    { calls: 0, promptTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
  );
  return {
    project: project ?? null,
    total: {
      ...sum,
      hitRatio: Number(cacheHitRatio(sum.cacheReadTokens, Math.max(0, sum.promptTokens - sum.cacheReadTokens)).toFixed(4)),
      warmHitRatio: warmRatio(totalWarm.cacheReadTokens, totalWarm.promptTokens),
      savedMicroUsd: totalSaved,
      misses: totalMisses,
    },
    roles,
  };
}
