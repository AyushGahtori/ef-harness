import type { ActivityItem } from "@ef-harness/shared-contracts";

export interface ModelCallStats {
  /** Model calls that have ended; calls still running are not counted. */
  readonly finished: number;
  readonly failed: number;
  /** Replies that arrived and were then turned down. */
  readonly rejected: number;
  readonly successPercent: number | null;
}

export function modelCallStats(items: readonly ActivityItem[]): ModelCallStats {
  const calls = items.filter((item) => item.kind === "model" && (item.status === "done" || item.status === "failed"));
  const failed = calls.filter((item) => item.status === "failed").length;
  const rejected = Math.min(calls.length - failed, items.filter((item) => item.kind === "check" && item.status === "rejected").length);
  return {
    finished: calls.length,
    failed,
    rejected,
    successPercent: calls.length === 0 ? null : Math.floor(((calls.length - failed - rejected) / calls.length) * 100),
  };
}
