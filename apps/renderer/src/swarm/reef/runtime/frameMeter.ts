/**
 * Frame-time instrumentation (spec §7). A fixed ring buffer of recent frame durations: cheap to record every frame, and
 * the stats (average, p95, fps, share of frames over budget) are read only when someone asks. Pure, so it is tested
 * in Node.
 */
export const DEFAULT_FRAME_BUDGET_MS = 1000 / 60;

export class FrameMeter {
  private readonly samples: Float64Array;
  private next = 0;
  private count = 0;
  private drawCount = 0;

  constructor(capacity: number = 240) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError(`frame meter capacity must be a positive integer, got ${String(capacity)}`);
    this.samples = new Float64Array(capacity);
  }

  /** Records one frame's duration in ms. Negative and non-finite values are dropped, never stored. */
  record(frameMs: number): void {
    if (!Number.isFinite(frameMs) || frameMs < 0) return;
    this.samples[this.next] = frameMs;
    this.next = (this.next + 1) % this.samples.length;
    if (this.count < this.samples.length) this.count += 1;
  }

  get size(): number {
    return this.count;
  }

  averageMs(): number {
    if (this.count === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.count; i += 1) sum += this.samples[i] ?? 0;
    return sum / this.count;
  }

  /** The p-th percentile (p in (0, 1]) of the recorded frames, nearest-rank. 0 when empty. */
  percentileMs(p: number): number {
    if (!(p > 0 && p <= 1)) throw new RangeError(`percentile must be in (0, 1], got ${String(p)}`);
    if (this.count === 0) return 0;
    const sorted = Array.from(this.samples.subarray(0, this.count)).sort((a, b) => a - b);
    const rank = Math.ceil(p * sorted.length) - 1;
    return sorted[Math.max(0, rank)] ?? 0;
  }

  /** Frames per second implied by the average frame time. 0 when empty or when the average is zero. */
  fps(): number {
    const avg = this.averageMs();
    return avg > 0 ? 1000 / avg : 0;
  }

  /** Share of recorded frames longer than the budget, 0..1. */
  overBudgetRatio(budgetMs: number = DEFAULT_FRAME_BUDGET_MS): number {
    if (this.count === 0) return 0;
    let over = 0;
    for (let i = 0; i < this.count; i += 1) if ((this.samples[i] ?? 0) > budgetMs) over += 1;
    return over / this.count;
  }

  /** Counts one draw of the scene. Draws are what the idle measurement reads: a ticker frame is not always a draw. */
  recordDraw(): void {
    this.drawCount += 1;
  }

  /** Draws since the meter was created. Difference two reads for a rate. reset() does not clear it. */
  get draws(): number {
    return this.drawCount;
  }

  reset(): void {
    this.next = 0;
    this.count = 0;
  }
}
