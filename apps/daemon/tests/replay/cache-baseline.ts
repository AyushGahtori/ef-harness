import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The committed prompt-cache baseline for the offline replay. CI fails when a role's simulated
 * cache hit ratio drops more than `tolerancePoints` below the number recorded here.
 *
 * To accept a deliberate change (a better ratio, or a prompt re-layout that costs some cache hits
 * on purpose), run the replay with `EF_UPDATE_CACHE_BASELINE=1` and commit the new file.
 */
export interface CacheBaseline {
  readonly schema: "cache-replay-baseline@1";
  readonly fixture: string;
  /** Allowed drop, in percentage points, before the gate fails. */
  readonly tolerancePoints: number;
  /** Simulated hit ratio (0..1) per gateway role. */
  readonly hitRatio: Readonly<Record<string, number>>;
}

export const CACHE_BASELINE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "cache-baseline.json");
/** The discovery replay keeps its own baseline: it replays different roles than the planning replay. */
export const DISCOVERY_CACHE_BASELINE_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "cache-baseline-discovery.json");

export function readCacheBaseline(file = CACHE_BASELINE_PATH): CacheBaseline {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as CacheBaseline;
  if (parsed.schema !== "cache-replay-baseline@1") throw new Error(`unexpected cache baseline schema in ${file}`);
  return parsed;
}

export function writeCacheBaseline(
  hitRatio: Readonly<Record<string, number>>,
  options: { readonly fixture: string; readonly tolerancePoints?: number; readonly file?: string },
): CacheBaseline {
  const baseline: CacheBaseline = {
    schema: "cache-replay-baseline@1",
    fixture: options.fixture,
    tolerancePoints: options.tolerancePoints ?? 5,
    hitRatio: Object.fromEntries(
      Object.entries(hitRatio)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([role, ratio]) => [role, Number(ratio.toFixed(4))]),
    ),
  };
  fs.writeFileSync(options.file ?? CACHE_BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
  return baseline;
}

/** One line per role that fell too far, or that vanished from the replay. Empty means the gate passes. */
export function cacheRegressions(baseline: CacheBaseline, measured: Readonly<Record<string, number>>): string[] {
  const problems: string[] = [];
  for (const [role, expected] of Object.entries(baseline.hitRatio)) {
    const actual = measured[role];
    if (actual === undefined) {
      problems.push(`${role}: no longer appears in the replay (baseline ${percent(expected)})`);
      continue;
    }
    const dropPoints = (expected - actual) * 100;
    // The baseline is rounded to four decimals, so allow that much slack before comparing.
    if (dropPoints > baseline.tolerancePoints + 0.01) {
      problems.push(
        `${role}: simulated cache hit ratio fell to ${percent(actual)} from the ${percent(expected)} baseline ` +
          `(${dropPoints.toFixed(1)} points, limit ${String(baseline.tolerancePoints)})`,
      );
    }
  }
  return problems;
}

function percent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}
