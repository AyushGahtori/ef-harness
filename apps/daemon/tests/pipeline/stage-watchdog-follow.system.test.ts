// covers: AREA-PLAN — a stage that keeps making model calls is never judged stalled; a real stall stops the abandoned work
import { describe, expect, it } from "vitest";
import { StageStalledError, StageWatchdog } from "../../src/pipeline/stage-watchdog.js";
import { ModelGateway } from "../../src/models/model-gateway.js";
import { repoRoot } from "@ef-harness/test-kit";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A stand-in for the gateway's call events: `emit()` is one model call finishing. */
function callSource(): {
  readonly subscribe: (listener: () => void) => () => void;
  readonly emit: () => void;
  readonly listeners: () => number;
} {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: () => listeners.forEach((listener) => listener()),
    listeners: () => listeners.size,
  };
}

describe("StageWatchdog follows model calls", () => {
  it("is not stalled while model calls finish, even when the stage's own hooks stay silent (the task-author pass)", async () => {
    const calls = callSource();
    const watch = new StageWatchdog({ stage: "planning", stallMs: 80 });
    watch.follow(calls.subscribe);
    // 240 ms of work, three stall windows, with no touch() at all: only model calls report progress.
    const ticker = setInterval(() => calls.emit(), 20);
    try {
      await expect(watch.guard(sleep(240).then(() => "planned"))).resolves.toBe("planned");
    } finally {
      clearInterval(ticker);
    }
    expect(calls.listeners()).toBe(0);
  });

  it("still fails a stage that is really silent, stops its own work once, and stops listening", async () => {
    const calls = callSource();
    let stopped = 0;
    const watch = new StageWatchdog({ stage: "planning", stallMs: 60, onStall: () => (stopped += 1) });
    watch.follow(calls.subscribe);
    const error = await watch.guard(new Promise<never>(() => undefined)).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(StageStalledError);
    expect(stopped).toBe(1);
    expect(calls.listeners()).toBe(0);
  });

  it("does not call onStall when the stage finishes", async () => {
    let stopped = 0;
    const watch = new StageWatchdog({ stage: "planning", stallMs: 200, onStall: () => (stopped += 1) });
    await watch.guard(sleep(10));
    expect(stopped).toBe(0);
  });
});

describe("ModelGateway.onCallProgress", () => {
  it("lets a listener subscribe and unsubscribe", () => {
    const gateway = Object.create(ModelGateway.prototype) as ModelGateway & {
      callProgressListeners: Set<() => void>;
      notifyCallProgress(): void;
    };
    gateway.callProgressListeners = new Set();
    let seen = 0;
    const stop = gateway.onCallProgress(() => (seen += 1));
    gateway.notifyCallProgress();
    stop();
    gateway.notifyCallProgress();
    expect(seen).toBe(1);
  });

  it("never lets a throwing listener break the call", () => {
    const gateway = Object.create(ModelGateway.prototype) as ModelGateway & {
      callProgressListeners: Set<() => void>;
      notifyCallProgress(): void;
    };
    gateway.callProgressListeners = new Set();
    let reached = false;
    gateway.onCallProgress(() => {
      throw new Error("listener bug");
    });
    gateway.onCallProgress(() => {
      reached = true;
    });
    expect(() => gateway.notifyCallProgress()).not.toThrow();
    expect(reached).toBe(true);
  });
});
