import { afterEach, describe, expect, it, vi } from "vitest";
import { createRpcHandlers } from "../src/server/rpc-handlers.js";

// B6: a connected daemon that never answers must not hang the header. Every status sub-call is bounded at 3 s and falls
// back to the base status. The test measures how long the header takes with a daemon that never answers.

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

type LogLine = { kind: string; data: Record<string, unknown> };

function ports(logs: LogLine[], projectId: string | null) {
  const client = {
    connected: true,
    sequence: 7,
    call: () => never<unknown>(),
    on: () => undefined,
    off: () => undefined,
  };
  return {
    client,
    projects: {
      projectId,
      project: null,
      lookup: () => never<void>(),
      hasSession: () => false,
    },
    directory: "/repo",
    log: (kind: string, data: Record<string, unknown> = {}) => {
      logs.push({ kind, data });
    },
    backend: () => ({ state: "ready", attempt: 1, maxAutoAttempts: 8, reason: null, code: null, nextRetryAt: null, autoRetry: true }),
    retryBackend: async () => ({ state: "ready" }),
    discovery: { controls: () => never<unknown>() },
    chatTarget: undefined,
    ensureProject: async () => undefined,
    onSessionOpen: async () => undefined,
    onChanged: () => undefined,
    planningStopped: () => false,
    emitOpenPanel: async () => undefined,
    showPlan: async () => undefined,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

/** The status on a fake clock: the same waits, measured in the same time, none of it slept. */
async function timedStatus<T>(status: () => Promise<T>): Promise<{ value: T; elapsed: number }> {
  vi.useFakeTimers();
  const started = Date.now();
  const pending = status().then((value) => ({ value, elapsed: Date.now() - started }));
  await vi.advanceTimersByTimeAsync(60_000);
  return pending;
}

describe("status with a daemon that never answers (B6)", () => {
  it("answers the header in bounded time, with each sub-call's fallback, and logs each one", async () => {
    const logs: LogLine[] = [];
    const handlers = createRpcHandlers(ports(logs, "p1") as never);

    const { value, elapsed } = await timedStatus(() => handlers.status());

    // Worst case, measured: models and budget (3 s), stopped run and discovery (3 s), project summary (3 s), then the saved-plan
    // read (3 s, a null phase counts as discovery). Each step answers its fallback; the header is at most ~12 s.
    expect(elapsed).toBeLessThan(15_000);
    expect(value.connected).toBe(true);
    expect(value.projectId).toBe("p1");
    expect(value.discovery).toBeNull();
    expect(value.stopped).toBeNull();
    expect(value.models.known).toBe(false);
    const steps = logs.filter((line) => line.kind === "rpc.status_step_failed").map((line) => line.data.step);
    expect(steps).toEqual(expect.arrayContaining(["models", "budget", "summary"]));
  });

  it("does not hang on a project lookup that never answers", async () => {
    const logs: LogLine[] = [];
    const handlers = createRpcHandlers(ports(logs, null) as never);

    const { value, elapsed } = await timedStatus(() => handlers.status());

    // The lookup (3 s), models and budget (3 s, in parallel), then the saved-plan read (3 s, null phase): about 9 s at most.
    expect(elapsed).toBeLessThan(12_000);
    expect(value.projectId).toBeNull();
    expect(logs.some((line) => line.kind === "rpc.status_step_failed" && line.data.step === "lookup")).toBe(true);
  });
});
