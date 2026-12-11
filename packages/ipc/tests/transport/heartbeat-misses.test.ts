// covers: AREA-IPC — a single missed heartbeat ping does not tear the pipe down or fail other requests; the socket is destroyed only after N consecutive misses
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NamedPipeClient } from "../../src/transport/named-pipe-client.js";
import { repoRoot } from "@ef-harness/test-kit";

interface PendingEntry {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/** The parts of the client these tests drive. The socket and writer are stand-ins, so no real pipe is opened. */
interface Internals {
  socket: { destroy: () => void } | undefined;
  authed: boolean;
  writer: { write: (frame: Buffer) => Promise<void> } | undefined;
  nextId: number;
  pending: Map<number, PendingEntry>;
  startHeartbeat: () => void;
  stopHeartbeat: () => void;
}

const INTERVAL_MS = 1_000;
const TIMEOUT_MS = 200;

function makeClient(): { client: NamedPipeClient; internal: Internals; destroy: ReturnType<typeof vi.fn> } {
  const client = new NamedPipeClient({
    pipePath: "heartbeat-test",
    token: "t".repeat(64),
    heartbeatMs: INTERVAL_MS,
    heartbeatMisses: 3,
    heartbeatTimeoutMs: TIMEOUT_MS,
    requestTimeoutMs: 60_000,
  });
  const internal = client as unknown as Internals;
  const destroy = vi.fn();
  internal.socket = { destroy };
  internal.authed = true;
  internal.writer = { write: async () => undefined };
  return { client, internal, destroy };
}

/** Pings are held open by the test, which decides when each one answers or times out. Other requests run for real. */
function holdPings(client: NamedPipeClient): Array<{ resolve: () => void; reject: () => void }> {
  const held: Array<{ resolve: () => void; reject: () => void }> = [];
  const real = client.request.bind(client);
  vi.spyOn(client, "request").mockImplementation((method: string, params?: unknown, opId?: string, timeoutMs?: number) => {
    if (method !== "session.ping") return real(method, params, opId, timeoutMs);
    return new Promise((resolve, reject) => {
      held.push({ resolve: () => resolve(null), reject: () => reject(new Error("request session.ping timed out")) });
    });
  });
  return held;
}

/** Lets the promise callbacks of the last ping settle (the miss count and the in-flight flag update there). */
const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("heartbeat misses", () => {
  it("keeps the socket after one or two missed pings", async () => {
    const { client, internal, destroy } = makeClient();
    const held = holdPings(client);
    internal.startHeartbeat();

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    held[0]?.reject();
    await settle();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    held[1]?.reject();
    await settle();

    expect(held).toHaveLength(2);
    expect(destroy).not.toHaveBeenCalled();
    internal.stopHeartbeat();
  });

  it("destroys the socket after the third consecutive miss", async () => {
    const { client, internal, destroy } = makeClient();
    const held = holdPings(client);
    internal.startHeartbeat();

    for (let i = 0; i < 3; i += 1) {
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      held[i]?.reject();
      await settle();
    }

    expect(destroy).toHaveBeenCalledTimes(1);
    internal.stopHeartbeat();
  });

  it("a successful ping resets the miss count", async () => {
    const { client, internal, destroy } = makeClient();
    const held = holdPings(client);
    internal.startHeartbeat();

    const outcomes: Array<"miss" | "ok"> = ["miss", "miss", "ok", "miss", "miss"];
    for (const [index, outcome] of outcomes.entries()) {
      await vi.advanceTimersByTimeAsync(INTERVAL_MS);
      if (outcome === "miss") held[index]?.reject();
      else held[index]?.resolve();
      await settle();
    }
    expect(destroy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    held[outcomes.length]?.reject();
    await settle();
    expect(destroy).toHaveBeenCalledTimes(1);
    internal.stopHeartbeat();
  });

  it("never starts a ping while the previous one is still pending", async () => {
    const { client, internal } = makeClient();
    const held = holdPings(client);
    internal.startHeartbeat();

    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 4);
    expect(held).toHaveLength(1);

    held[0]?.reject();
    await settle();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(held).toHaveLength(2);
    internal.stopHeartbeat();
  });

  it("a ping timeout leaves an in-flight request pending and resolving normally", async () => {
    const { client, internal, destroy } = makeClient();
    internal.startHeartbeat();

    // Real request path: the ping gets its own short timer (heartbeatTimeoutMs), the work request keeps requestTimeoutMs.
    const workId = internal.nextId;
    const work = client.request("work.item", {});
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await settle();

    expect(destroy).not.toHaveBeenCalled();
    const entry = internal.pending.get(workId);
    expect(entry).toBeDefined();
    entry?.resolve("done");
    await expect(work).resolves.toBe("done");
    internal.stopHeartbeat();
  });

  it("clears the interval when the heartbeat is stopped or the client closes", async () => {
    const { client, internal, destroy } = makeClient();
    const held = holdPings(client);
    internal.startHeartbeat();
    await vi.advanceTimersByTimeAsync(INTERVAL_MS);
    expect(held).toHaveLength(1);
    held[0]?.resolve();
    await settle();

    await client.close();
    destroy.mockClear();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(INTERVAL_MS * 10);
    expect(held).toHaveLength(1);
    expect(destroy).not.toHaveBeenCalled();
  });
});
