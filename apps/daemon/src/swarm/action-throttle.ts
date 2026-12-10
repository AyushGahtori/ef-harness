import type { ActionVerb } from "@ef-harness/shared-contracts";

export interface PendingAction {
  readonly verb: ActionVerb;
  readonly object: string;
  readonly at: number;
}

export interface ActionThrottleTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ActionThrottleOptions {
  readonly onFire: (workerId: string, action: PendingAction) => void;
  readonly now: () => number;
  /** Minimum gap between two emitted actions for one worker. 250 ms gives at most 4 per second. */
  readonly minIntervalMs?: number;
  readonly timers?: ActionThrottleTimers;
}

interface Slot {
  lastFiredAt: number;
  pending: PendingAction | null;
  timer: unknown | null;
}

export const DEFAULT_ACTION_INTERVAL_MS = 250;

const realTimers: ActionThrottleTimers = {
  setTimeout: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Per-worker rate limit for `worker.action`, with a trailing flush.
 *
 * The first action in a quiet period goes out at once. Later actions inside the interval replace the
 * pending one (only the latest is worth showing), and a timer emits that latest one when the interval
 * ends. `flush(workerId)` emits any pending action immediately, and the emitter calls it before any
 * worker status change, so the last action of a burst is never lost behind a final state.
 */
export class ActionThrottle {
  private readonly slots = new Map<string, Slot>();
  private readonly minIntervalMs: number;
  private readonly timers: ActionThrottleTimers;

  constructor(private readonly options: ActionThrottleOptions) {
    this.minIntervalMs = options.minIntervalMs ?? DEFAULT_ACTION_INTERVAL_MS;
    this.timers = options.timers ?? realTimers;
  }

  submit(workerId: string, action: PendingAction): void {
    const slot = this.slotFor(workerId);
    const now = this.options.now();
    if (slot.timer === null && now - slot.lastFiredAt >= this.minIntervalMs) {
      this.fire(workerId, slot, action);
      return;
    }
    slot.pending = action;
    if (slot.timer === null) {
      // Clamped to one interval so a backwards wall clock cannot delay an action by more than that.
      const delay = Math.min(this.minIntervalMs, Math.max(0, slot.lastFiredAt + this.minIntervalMs - now));
      slot.timer = this.timers.setTimeout(() => {
        slot.timer = null;
        this.firePending(workerId, slot);
      }, delay);
    }
  }

  /** Emits the pending action for one worker now, if there is one. */
  flush(workerId: string): void {
    const slot = this.slots.get(workerId);
    if (!slot) return;
    if (slot.timer !== null) {
      this.timers.clearTimeout(slot.timer);
      slot.timer = null;
    }
    this.firePending(workerId, slot);
  }

  flushAll(): void {
    for (const workerId of [...this.slots.keys()]) this.flush(workerId);
  }

  /** Number of workers with an action still waiting for the trailing flush. */
  pendingCount(): number {
    let count = 0;
    for (const slot of this.slots.values()) if (slot.pending !== null) count += 1;
    return count;
  }

  dispose(): void {
    for (const slot of this.slots.values()) {
      if (slot.timer !== null) this.timers.clearTimeout(slot.timer);
      slot.timer = null;
      slot.pending = null;
    }
    this.slots.clear();
  }

  private slotFor(workerId: string): Slot {
    let slot = this.slots.get(workerId);
    if (!slot) {
      slot = { lastFiredAt: Number.NEGATIVE_INFINITY, pending: null, timer: null };
      this.slots.set(workerId, slot);
    }
    return slot;
  }

  private firePending(workerId: string, slot: Slot): void {
    const action = slot.pending;
    if (action === null) return;
    slot.pending = null;
    this.fire(workerId, slot, action);
  }

  private fire(workerId: string, slot: Slot, action: PendingAction): void {
    slot.lastFiredAt = this.options.now();
    this.options.onFire(workerId, action);
  }
}
