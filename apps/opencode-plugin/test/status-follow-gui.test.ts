/**
 * After a restart the window can answer "not connected yet" and then miss the one push that follows: the header must not
 * depend on it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { askStatusUntilAnswered, createStatusFollow, STATUS_ASK_MS, STATUS_FOLLOW_MS, STATUS_OPENING_MS } from "../src/gui/status-retry.js";

const starting = { connected: false, backend: { state: "starting" } };
const ready = { connected: true, backend: { state: "ready" } };

function setup() {
  const queued: (() => void)[] = [];
  const asked: string[] = [];
  const delays: number[] = [];
  const follow = createStatusFollow(
    (directory) => asked.push(directory),
    (run, delayMs) => {
      delays.push(delayMs);
      queued.push(run);
    },
  );
  return { queued, asked, delays, follow };
}

describe("following up a status", () => {
  afterEach(() => vi.useRealTimers());

  it("asks again, once per folder, while the backend is not connected", () => {
    const { queued, asked, follow } = setup();
    follow("a", starting);
    follow("a", starting);
    expect(queued).toHaveLength(1);
    queued.shift()!();
    expect(asked).toEqual(["a"]);
    follow("a", starting);
    expect(queued).toHaveLength(1);
  });

  it("asks again while the backend is too busy to answer in full", () => {
    const { queued, delays, follow } = setup();
    follow("a", { ...ready, busy: true });
    expect(queued).toHaveLength(1);
    expect(delays).toEqual([STATUS_FOLLOW_MS]);
  });

  it("asks sooner while the backend is still starting", () => {
    const { delays, follow } = setup();
    follow("a", starting);
    follow("b", { connected: false, backend: { state: "retrying" } });
    expect(delays).toEqual([STATUS_OPENING_MS, STATUS_OPENING_MS]);
  });

  it("stops once the status is whole, and leaves a failed start to the Retry button", () => {
    const { queued, follow } = setup();
    follow("a", ready);
    follow("b", { connected: false, backend: { state: "failed" } });
    expect(queued).toHaveLength(0);
  });

  it("asks on while no AI is connected, so the line that says so goes when one is", () => {
    const { queued, follow } = setup();
    follow("a", { ...ready, models: { known: true, roleModels: 0, connections: 0 } });
    expect(queued).toHaveLength(1);
    follow("b", { ...ready, models: { known: true, roleModels: 0, connections: 1 } });
    expect(queued).toHaveLength(1);
  });

  it("counts an ask that never answers as failed, and asks again", async () => {
    vi.useFakeTimers();
    const retries: number[] = [];
    let booted = 0;
    const done = askStatusUntilAnswered({
      ask: () => new Promise<never>(() => undefined),
      put: () => undefined,
      boot: () => (booted += 1),
      schedule: (_, delayMs) => retries.push(delayMs),
    });
    await vi.advanceTimersByTimeAsync(STATUS_ASK_MS);
    await done;
    expect(booted).toBe(1);
    expect(retries).toEqual([250]);
  });
});
