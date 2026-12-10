/**
 * Bounded pools for particles (spec §7: bubbles <= 30, glyphs <= 12, confetti <= 40). The invariant is that size never
 * exceeds capacity, whatever is added. Overflow is an explicit policy, not an accident of an array push.
 */

export class PoolError extends Error {
  readonly code = "REEF_POOL" as const;

  constructor(message: string) {
    super(message);
    this.name = "PoolError";
  }
}

export type OverflowPolicy = "reject" | "evictOldest";

export interface AddResult<T> {
  readonly added: boolean;
  readonly evicted: T | null;
}

export class BoundedPool<T> {
  readonly capacity: number;
  private items: T[] = [];

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new PoolError(`pool capacity must be an integer >= 1, got ${String(capacity)}`);
    this.capacity = capacity;
  }

  get size(): number {
    return this.items.length;
  }

  values(): readonly T[] {
    return this.items;
  }

  /** Adds an item. When full, `reject` drops the new item; `evictOldest` drops the oldest and reports it. */
  add(item: T, overflow: OverflowPolicy = "evictOldest"): AddResult<T> {
    if (this.items.length < this.capacity) {
      this.items.push(item);
      return { added: true, evicted: null };
    }
    if (overflow === "reject") return { added: false, evicted: null };
    const evicted = this.items.shift() ?? null;
    this.items.push(item);
    return { added: true, evicted };
  }

  /** Removes every item matching the predicate. Returns how many were removed. */
  removeWhere(predicate: (item: T) => boolean): number {
    const before = this.items.length;
    this.items = this.items.filter((item) => !predicate(item));
    return before - this.items.length;
  }

  clear(): void {
    this.items = [];
  }
}
