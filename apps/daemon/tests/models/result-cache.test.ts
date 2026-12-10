// covers: AREA-CONN — result cache returns a stored reply for an identical prompt
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CasBlobStore } from "@ef-harness/db/cas/store.js";
import { GlobalBrokerDb } from "@ef-harness/db/auxiliary-dbs/global-broker-db.js";
import {
  DeterministicResultCache,
  RESULT_CACHE_TTL_MS,
  isDeterministicCacheable,
  type ResultCacheKeyInput,
} from "../../src/models/result-cache.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createStore(nowMs: () => number) {
  const dir = tempDir("ef-result-cache");
  dirs.push(dir);
  const globalConn = GlobalBrokerDb.open(path.join(dir, "global.db"));
  const cas = new CasBlobStore({
    globalDb: globalConn.writer as never,
    rootDir: path.join(dir, "cas"),
    now: nowMs,
  });
  const cache = new DeterministicResultCache({
    cas,
    now: nowMs,
  });
  return { globalConn, cas, cache };
}

function baseInput(overrides: Partial<ResultCacheKeyInput> = {}): ResultCacheKeyInput {
  return {
    provider: "deepseek",
    model: "deepseek-chat",
    promptVersion: "architect@1",
    systemPrompt: "sys",
    zone2: "snap",
    messages: [{ role: "user", text: "build a feature" }],
    temperature: 0,
    ...overrides,
  };
}

describe("DeterministicResultCache (CAS-backed K3)", () => {
  it("caches temp-0 and seeded calls in real CasBlobStore and skips non-deterministic calls", async () => {
    let clock = 1_000_000;
    const { globalConn, cache } = createStore(() => clock);
    try {
      expect(isDeterministicCacheable({ temperature: 0 })).toBe(true);
      expect(isDeterministicCacheable({ seed: 42 })).toBe(true);
      expect(isDeterministicCacheable({ temperature: 0.7 })).toBe(false);

      const nonDet = baseInput({ temperature: 0.7 });
      expect(await cache.set(nonDet, { text: "skip" })).toBeNull();
      expect(await cache.get(nonDet)).toBeNull();

      const det = baseInput({ temperature: 0 });
      const stored = await cache.set(det, { text: "cached-answer", tokens: 42 });
      expect(stored).not.toBeNull();
      const hit = await cache.get<{ text: string; tokens: number }>(det);
      expect(hit).toMatchObject({
        hit: true,
        cacheKey: stored!.cacheKey,
        digest: stored!.digest,
        value: { text: "cached-answer", tokens: 42 },
      });

      const seeded = baseInput({ temperature: 0.5, seed: 99 });
      await cache.set(seeded, { text: "seeded-answer" });
      expect((await cache.get<{ text: string }>(seeded))?.value.text).toBe("seeded-answer");
    } finally {
      globalConn.close();
    }
  });

  it("invalidates on promptVersion change and expires after 7-day TTL", async () => {
    let clock = 1_000_000;
    const { globalConn, cache } = createStore(() => clock);
    try {
      const v1 = baseInput({ promptVersion: "architect@1", temperature: 0 });
      await cache.set(v1, { text: "v1-result" });
      expect((await cache.get<{ text: string }>(v1))?.value.text).toBe("v1-result");

      // Changing promptVersion misses immediately.
      const v2 = baseInput({ promptVersion: "architect@2", temperature: 0 });
      expect(await cache.get(v2)).toBeNull();

      // Explicit promptVersion invalidation removes all entries for that version.
      expect(cache.invalidatePromptVersion("architect@1")).toBe(1);
      expect(await cache.get(v1)).toBeNull();

      // 7-day TTL expiry.
      await cache.set(v1, { text: "v1-fresh" });
      clock += RESULT_CACHE_TTL_MS - 1;
      expect((await cache.get<{ text: string }>(v1))?.value.text).toBe("v1-fresh");
      clock += 1;
      expect(await cache.get(v1)).toBeNull();
    } finally {
      globalConn.close();
    }
  });
});
