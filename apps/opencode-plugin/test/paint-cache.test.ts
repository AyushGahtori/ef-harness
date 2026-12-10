import { describe, expect, it } from "vitest";
import type { EfStatus } from "../src/rpc.js";
import {
  createPaintCache,
  PAINT_CACHE_MAX_AGE_MS,
  PAINT_CACHE_VERSION,
  PAINT_CLOCK_SKEW_MS,
  paintCacheKey,
  readPaintCache,
} from "../src/gui/paint-cache.js";

/** The restored-paint cache (P0.3.2): versioned, per folder, and never trusted blindly. */

const DIR = "/work/kitchen";
const NOW = new Date(2026, 11, 7, 12, 0).getTime();

const live = (overrides: Partial<EfStatus> = {}): EfStatus => ({
  connected: true,
  directory: DIR,
  projectId: "p-kitchen",
  title: "kitchen-app",
  phase: "building",
  workers: 4,
  needsYou: 0,
  spentMicroUsd: 1_820_000,
  building: true,
  sequence: 12,
  backend: { state: "ready", attempt: 1, maxAutoAttempts: 4, reason: null, code: null, nextRetryAt: null, autoRetry: true },
  models: { known: true, roleModels: 2, connections: 0 },
  budget: { usdSpent: 1.82, usdLimit: null, allowancePct: null, parked: false, parkedReason: null },
  ...overrides,
});

const validRecord = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: PAINT_CACHE_VERSION,
  directory: DIR,
  savedAt: NOW - 60_000,
  status: live(),
  roles: { worker: "flash" },
  ...overrides,
});

describe("paint cache", () => {
  it("reads a valid record for its own folder", () => {
    const restored = readPaintCache(validRecord(), DIR, NOW);
    expect(restored?.status.title).toBe("kitchen-app");
    expect(restored?.savedAt).toBe(NOW - 60_000);
    expect(restored?.roles).toEqual({ worker: "flash" });
  });

  it("reads a missing, corrupt or wrong-shaped value as absent, without throwing", () => {
    expect(readPaintCache(undefined, DIR, NOW)).toBeUndefined();
    expect(readPaintCache(null, DIR, NOW)).toBeUndefined();
    expect(readPaintCache("{not json", DIR, NOW)).toBeUndefined();
    expect(readPaintCache([], DIR, NOW)).toBeUndefined();
    expect(readPaintCache({ version: PAINT_CACHE_VERSION }, DIR, NOW)).toBeUndefined();
    expect(readPaintCache(validRecord({ status: { connected: "yes" } }), DIR, NOW)).toBeUndefined();
  });

  it("reads a cache written by another version as absent (old schema falls back silently)", () => {
    expect(readPaintCache(validRecord({ version: PAINT_CACHE_VERSION - 1 }), DIR, NOW)).toBeUndefined();
    expect(readPaintCache(validRecord({ version: 99 }), DIR, NOW)).toBeUndefined();
  });

  it("never restores another project's cache", () => {
    expect(readPaintCache(validRecord({ directory: "/work/other" }), DIR, NOW)).toBeUndefined();
    expect(readPaintCache(validRecord({ status: live({ directory: "/work/other" }) }), DIR, NOW)).toBeUndefined();
  });

  it("treats a stamp far ahead of this clock as corrupt, but tolerates small skew", () => {
    expect(readPaintCache(validRecord({ savedAt: NOW + PAINT_CLOCK_SKEW_MS + 60_000 }), DIR, NOW)).toBeUndefined();
    expect(readPaintCache(validRecord({ savedAt: NOW + PAINT_CLOCK_SKEW_MS - 1_000 }), DIR, NOW)).toBeDefined();
    expect(readPaintCache(validRecord({ savedAt: "yesterday" }), DIR, NOW)).toBeUndefined();
  });

  it("drops a cache older than the maximum age", () => {
    expect(readPaintCache(validRecord({ savedAt: NOW - PAINT_CACHE_MAX_AGE_MS - 1 }), DIR, NOW)).toBeUndefined();
    expect(readPaintCache(validRecord({ savedAt: NOW - PAINT_CACHE_MAX_AGE_MS + 1 }), DIR, NOW)).toBeDefined();
  });

  it("writes only a connected, ready status, versioned and keyed to its folder", () => {
    expect(createPaintCache(live(), { worker: "flash" }, NOW)).toEqual({
      version: PAINT_CACHE_VERSION,
      directory: DIR,
      savedAt: NOW,
      status: live(),
      roles: { worker: "flash" },
    });
    expect(createPaintCache(live({ connected: false }), {}, NOW)).toBeUndefined();
    expect(
      createPaintCache(live({ backend: { state: "retrying", attempt: 2, maxAutoAttempts: 4, reason: "x", code: "timeout", nextRetryAt: null, autoRetry: true } }), {}, NOW),
    ).toBeUndefined();
  });

  it("derives a stable, folder-specific storage key", () => {
    expect(paintCacheKey(DIR)).toBe(paintCacheKey(DIR));
    expect(paintCacheKey(DIR)).not.toBe(paintCacheKey("/work/other"));
    expect(paintCacheKey(DIR)).toMatch(/^paint\.[0-9a-z]+$/);
  });
});
