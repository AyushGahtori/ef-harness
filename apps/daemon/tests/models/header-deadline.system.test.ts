// covers: AREA-MODELS — a provider that never sends response headers fails the call (timeout, retried) instead of hanging the stage
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createModelGateway } from "../../src/models/model-gateway.js";

beforeAll(() => {
  // The idle budget for a test call; the header deadline uses the same budget.
  process.env.EF_HARNESS_TEST_MAX_IDLE_MS = "40";
});
afterAll(() => {
  delete process.env.EF_HARNESS_TEST_MAX_IDLE_MS;
});

describe("model gateway header deadline", () => {
  it("fails a call whose provider never answers, and retries it, instead of waiting forever", async () => {
    let aborts = 0;
    let attempts = 0;
    const silentProvider: typeof fetch = (_input, init) => {
      attempts += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            aborts += 1;
            reject(new DOMException("The operation was aborted.", "AbortError"));
          },
          { once: true },
        );
      });
    };
    const gateway = createModelGateway({
      providerOverride: { provider: "deepseek", apiKey: ["gateway", "test", "header", "key", "9903"].join("-") },
      fetchImpl: silentProvider,
    });

    const started = Date.now();
    await expect(
      gateway.adapterForRole("discoveryStrongerReviewer").completeJson({
        messages: [{ role: "user", text: "Review" }],
      }),
    ).rejects.toThrow(/Timeout/);

    expect(aborts).toBeGreaterThan(0);
    expect(attempts).toBeGreaterThan(1);
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);
});
