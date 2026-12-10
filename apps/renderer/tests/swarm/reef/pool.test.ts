import { describe, expect, it } from "vitest";
import { BoundedPool, PoolError } from "../../../src/swarm/reef/fx/pool.js";

describe("BoundedPool", () => {
  it("never exceeds capacity and applies reject vs evictOldest", () => {
    const rejectPool = new BoundedPool<number>(3);
    expect(rejectPool.add(1, "reject")).toEqual({ added: true, evicted: null });
    expect(rejectPool.add(2, "reject")).toEqual({ added: true, evicted: null });
    expect(rejectPool.add(3, "reject")).toEqual({ added: true, evicted: null });
    expect(rejectPool.add(4, "reject")).toEqual({ added: false, evicted: null });
    expect(rejectPool.size).toBe(3);
    expect(rejectPool.values()).toEqual([1, 2, 3]);

    const evictPool = new BoundedPool<number>(3);
    evictPool.add(1);
    evictPool.add(2);
    evictPool.add(3);
    expect(evictPool.add(4, "evictOldest")).toEqual({ added: true, evicted: 1 });
    expect(evictPool.size).toBe(3);
    expect(evictPool.values()).toEqual([2, 3, 4]);
  });

  it("supports removeWhere, clear, and rejects invalid capacities", () => {
    const pool = new BoundedPool<string>(4);
    pool.add("a");
    pool.add("b");
    pool.add("a");
    expect(pool.removeWhere((item) => item === "a")).toBe(2);
    expect(pool.values()).toEqual(["b"]);
    pool.clear();
    expect(pool.size).toBe(0);

    expect(() => new BoundedPool(0)).toThrow(PoolError);
    expect(() => new BoundedPool(-2)).toThrow(PoolError);
    expect(() => new BoundedPool(1.5)).toThrow(PoolError);
  });
});
