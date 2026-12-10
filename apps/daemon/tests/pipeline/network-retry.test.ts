import { describe, expect, it } from "vitest";
import { isTransientNetworkError, withNetworkRetry } from "../../src/pipeline/network-retry.js";

const instant = async (): Promise<void> => undefined;

describe("withNetworkRetry", () => {
  it("retries a 'fetch failed' call and returns the real answer instead of failing over to the template author", async () => {
    let calls = 0;
    const waits: number[] = [];
    const result = await withNetworkRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw new TypeError("fetch failed");
        return "model answer";
      },
      { sleep: async (ms) => void waits.push(ms) },
    );
    expect(result).toBe("model answer");
    expect(calls).toBe(3);
    expect(waits).toEqual([2_000, 6_000]);
  });

  it("gives up after the last delay and rethrows, so the caller can still fall back", async () => {
    let calls = 0;
    await expect(
      withNetworkRetry(
        async () => {
          calls += 1;
          throw new Error("fetch failed");
        },
        { sleep: instant, delaysMs: [1, 1] },
      ),
    ).rejects.toThrow("fetch failed");
    expect(calls).toBe(3);
  });

  it("does not retry a real model or schema error", async () => {
    let calls = 0;
    await expect(
      withNetworkRetry(
        async () => {
          calls += 1;
          throw new Error("response is not valid JSON");
        },
        { sleep: instant },
      ),
    ).rejects.toThrow("not valid JSON");
    expect(calls).toBe(1);
  });

  it("stops retrying once the run is cancelled", async () => {
    const controller = new AbortController();
    let calls = 0;
    await expect(
      withNetworkRetry(
        async () => {
          calls += 1;
          controller.abort();
          throw new Error("fetch failed");
        },
        { sleep: instant, signal: controller.signal },
      ),
    ).rejects.toThrow("fetch failed");
    expect(calls).toBe(1);
  });

  it("reports each retry so the log shows it", async () => {
    const seen: number[] = [];
    let calls = 0;
    await withNetworkRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error("socket hang up");
        return 1;
      },
      { sleep: instant, onRetry: (attempt) => seen.push(attempt) },
    );
    expect(seen).toEqual([1]);
  });
});

describe("isTransientNetworkError", () => {
  it("sees a network cause under a generic wrapper", () => {
    expect(isTransientNetworkError(new Error("request failed", { cause: Object.assign(new Error("x"), { code: "ECONNRESET" }) }))).toBe(true);
    expect(isTransientNetworkError(new Error("HTTP 503 overloaded"))).toBe(true);
    expect(isTransientNetworkError(new Error("scope_steps[0] is outside the write scope"))).toBe(false);
  });
});

describe("isTransientNetworkError stream drops", () => {
  it.each([
    'model gateway call failed: "terminated"',
    "other side closed",
    "read ECONNRESET",
    "fetch failed",
  ])("treats %s as retryable", (message) => {
    expect(isTransientNetworkError(new Error(message))).toBe(true);
  });
  it("finds the drop in the cause (undici UND_ERR_SOCKET)", () => {
    const cause = Object.assign(new Error("x"), { code: "UND_ERR_SOCKET" });
    expect(isTransientNetworkError(new TypeError("boom", { cause }))).toBe(true);
  });
  it("does not retry a plain validation error", () => {
    expect(isTransientNetworkError(new Error("schema invalid"))).toBe(false);
  });
});
