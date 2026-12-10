// covers: AREA-RUNTIME — watchturnidle (fake clock)
import { describe, expect, it } from "vitest";
import { OpenCodeAdapterError } from "../../src/opencode/errors.js";
import { idleTimeoutForEffort, watchTurnIdle } from "../../src/opencode/idle-watchdog.js";

function harness(options: { idleTimeoutMs: number; pingGraceMs: number; pingAnswers: boolean }) {
  let clock = 0;
  let last = 0;
  let done = false;
  const log: string[] = [];
  const sleeps: Array<{ ms: number; resolve: () => void; at: number }> = [];
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      sleeps.push({ ms, resolve, at: clock + ms });
    });
  const deps = {
    now: () => clock,
    sleep,
    pollMs: 500,
    idleTimeoutMs: options.idleTimeoutMs,
    pingGraceMs: options.pingGraceMs,
    lastActivityAt: () => last,
    markActive: (at: number) => {
      last = at;
      log.push(`active@${String(at)}`);
    },
    ping: () => {
      log.push(`ping@${String(clock)}`);
      return options.pingAnswers ? Promise.resolve() : new Promise<void>(() => undefined);
    },
    done: () => done,
    onIdle: (idleMs: number) => log.push(`idle:${String(idleMs)}`),
  };
  /** Advances the fake clock to the next timer and fires it. */
  const tick = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    sleeps.sort((a, b) => a.at - b.at);
    const next = sleeps.shift();
    if (!next) return;
    clock = Math.max(clock, next.at);
    next.resolve();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };
  return {
    deps,
    log,
    tick,
    progress: () => {
      last = clock;
    },
    finish: () => {
      done = true;
    },
    now: () => clock,
  };
}

describe("watchTurnIdle (fake clock)", () => {
  it("maps effort to the idle budget", () => {
    expect(idleTimeoutForEffort("off")).toBe(120_000);
    expect(idleTimeoutForEffort("low")).toBe(120_000);
    expect(idleTimeoutForEffort(undefined)).toBe(120_000);
    expect(idleTimeoutForEffort("high")).toBe(240_000);
    expect(idleTimeoutForEffort("max")).toBe(480_000);
  });

  it("does not fail while progress events keep arriving", async () => {
    const h = harness({ idleTimeoutMs: 2_000, pingGraceMs: 1_000, pingAnswers: false });
    let settled = false;
    const run = watchTurnIdle(h.deps).then(
      () => (settled = true),
      () => (settled = true),
    );
    for (let i = 0; i < 20; i += 1) {
      h.progress();
      await h.tick();
    }
    expect(settled).toBe(false);
    expect(h.log.some((entry) => entry.startsWith("ping"))).toBe(false);
    h.finish();
    await h.tick();
    await run;
    expect(settled).toBe(true);
  });

  it("pings before failing and fails with turn_idle when nothing answers", async () => {
    const h = harness({ idleTimeoutMs: 2_000, pingGraceMs: 1_000, pingAnswers: false });
    const result = watchTurnIdle(h.deps).then(
      () => null,
      (error: unknown) => error,
    );
    for (let i = 0; i < 20; i += 1) await h.tick();
    const error = await result;
    expect(error).toBeInstanceOf(OpenCodeAdapterError);
    expect((error as OpenCodeAdapterError).code).toBe("turn_idle");
    const pingIndex = h.log.findIndex((entry) => entry.startsWith("ping"));
    const idleIndex = h.log.findIndex((entry) => entry.startsWith("idle:"));
    expect(pingIndex).toBeGreaterThanOrEqual(0);
    expect(idleIndex).toBeGreaterThan(pingIndex);
  });

  it("an answered ping buys one more window, then the next silence fails", async () => {
    const h = harness({ idleTimeoutMs: 2_000, pingGraceMs: 1_000, pingAnswers: true });
    const result = watchTurnIdle(h.deps).then(
      () => null,
      (error: unknown) => error,
    );
    for (let i = 0; i < 40; i += 1) await h.tick();
    const error = await result;
    expect((error as OpenCodeAdapterError).code).toBe("turn_idle");
    expect(h.log.filter((entry) => entry.startsWith("ping"))).toHaveLength(1);
    expect(h.log.filter((entry) => entry.startsWith("active"))).toHaveLength(1);
  });
});
