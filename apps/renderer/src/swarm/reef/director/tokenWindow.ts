/**
 * Model activity for the Context Bottle's arc (spec §3.4). The store has no model-call events, so the load comes from
 * the token count on `budget.updated`: tokens used in a sliding window, mapped to a small integer. Idle (no new tokens
 * in the window) is load 0, and load 0 means no arc. Pure: the director feeds it the cumulative count each frame.
 */
import { ARC_CALL_CAP } from "../render/motion.js";

/** The sliding window the arc reacts to. Tokens older than this no longer count. */
export const TOKEN_WINDOW_MS = 10_000;
/** Tokens per load step. The first step lights the arc; each further step shortens its period, up to the cap. */
export const TOKENS_PER_LOAD_STEP = 2_000;

interface Sample {
  readonly at: number;
  readonly tokens: number;
}

export class TokenWindow {
  private samples: Sample[] = [];
  private last: number | null = null;

  /**
   * Records the cumulative token count as of `nowMs`. Only changes are kept. A count that goes down (a new session or
   * a rebuilt store) restarts the window, so it never reads as negative use.
   */
  record(nowMs: number, tokens: number): void {
    if (!Number.isFinite(tokens)) return;
    if (this.last !== null && tokens < this.last) this.samples = [];
    if (this.last === null || tokens !== this.last) {
      this.samples.push({ at: nowMs, tokens });
      this.last = tokens;
    }
    this.prune(nowMs);
  }

  /** Tokens used inside the window ending at `nowMs`. Zero when nothing changed in the last TOKEN_WINDOW_MS. */
  deltaTokens(nowMs: number): number {
    this.prune(nowMs);
    const first = this.samples[0];
    const latest = this.samples[this.samples.length - 1];
    if (first === undefined || latest === undefined || this.samples.length < 2) return 0;
    if (nowMs - latest.at >= TOKEN_WINDOW_MS) return 0;
    return Math.max(0, latest.tokens - first.tokens);
  }

  /** Keeps one sample at or before the window start as the baseline, and drops the rest. */
  private prune(nowMs: number): void {
    const cutoff = nowMs - TOKEN_WINDOW_MS;
    while (this.samples.length >= 2 && (this.samples[1]?.at ?? Infinity) <= cutoff) this.samples.shift();
  }
}

/** Arc load for a token delta: 0 for no use, then one step per TOKENS_PER_LOAD_STEP, capped at ARC_CALL_CAP. */
export function tokenLoad(deltaTokens: number): number {
  if (!Number.isFinite(deltaTokens) || deltaTokens <= 0) return 0;
  return Math.min(ARC_CALL_CAP, Math.ceil(deltaTokens / TOKENS_PER_LOAD_STEP));
}
