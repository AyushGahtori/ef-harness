import { describe, expect, it } from "vitest";
import {
  postProviderStream,
  type AdapterCallOptions,
  type PreparedHttpRequest,
  type SseTranslator,
} from "../../src/protocols/index.js";
import { HEADER_TIMEOUT_MS } from "../../src/protocols/transport.js";
import { emptyTokenUsage } from "../../src/protocols/usage.js";

/** A scheduler the test drives by hand: it records every timer and runs one only when the test fires it. */
function manualScheduler() {
  const timers = new Map<number, { callback: () => void; ms: number }>();
  let next = 1;
  return {
    timers,
    schedule(callback: () => void, ms: number): number {
      const handle = next;
      next += 1;
      timers.set(handle, { callback, ms });
      return handle;
    },
    clear(handle: number): void {
      timers.delete(handle);
    },
  };
}

const prepared: PreparedHttpRequest = {
  url: "https://provider.invalid/v1/responses",
  headers: {},
  body: { model: "m", input: "ping" },
  opaque: new Set(),
  outputBudget: null,
  clientRequestId: "client-header-1",
  idempotencyKey: "idem-header-1",
  protocol: "openai_responses",
  model: "m",
  route: "api_key",
};

const silentTranslator = (): SseTranslator => ({
  push: () => [],
  finish: () => [],
  usage: () => emptyTokenUsage(),
  stopReason: () => "end_turn",
});

function optionsWith(
  scheduler: ReturnType<typeof manualScheduler>,
  fetchImpl: typeof fetch,
): AdapterCallOptions {
  return {
    baseUrl: "https://provider.invalid",
    apiKey: "test-key-not-real",
    fetchImpl,
    scheduleTimeout: (callback, ms) => scheduler.schedule(callback, ms),
    clearScheduledTimeout: (handle) => scheduler.clear(handle),
  };
}

describe("postProviderStream header deadline", () => {
  it("arms a header deadline before the request and ends a provider that never answers", async () => {
    const scheduler = manualScheduler();
    // A fetch that ignores its abort signal: only the header deadline can end the call.
    const hangingFetch = (() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;

    const iterator = postProviderStream(
      prepared,
      optionsWith(scheduler, hangingFetch),
      silentTranslator,
    )[Symbol.asyncIterator]();
    const pending = iterator.next();
    // Let the call reach its fetch before the test looks at the timers.
    await new Promise((resolve) => setImmediate(resolve));

    const deadlines = [...scheduler.timers.values()].filter(
      (timer) => timer.ms === HEADER_TIMEOUT_MS,
    );
    expect(deadlines).toHaveLength(1);

    deadlines[0]!.callback();
    await expect(pending).rejects.toMatchObject({ kind: "unknown_timeout" });
  });

  it("clears the header deadline once headers arrive, so a healthy stream is not cut short", async () => {
    const scheduler = manualScheduler();
    const answeringFetch = (async () =>
      new Response(new ReadableStream<Uint8Array>({ start: (controller) => controller.close() }), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as unknown as typeof fetch;

    const events: string[] = [];
    for await (const event of postProviderStream(
      prepared,
      optionsWith(scheduler, answeringFetch),
      silentTranslator,
    )) {
      events.push(event.type);
    }

    expect(events).toContain("stop");
    expect([...scheduler.timers.values()].some((timer) => timer.ms === HEADER_TIMEOUT_MS)).toBe(
      false,
    );
  });
});
