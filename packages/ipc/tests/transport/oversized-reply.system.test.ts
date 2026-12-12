// covers: AREA-IPC — a reply above the 4 MiB channel 0 frame ceiling fails only its own request ("reply too large"); the socket and the next request survive. Only a frame above the 64 MiB hard ceiling, or an oversized frame that is not JSON, destroys the socket
import { afterEach, describe, expect, it, vi } from "vitest";
import { JSON_RPC_CHANNEL } from "../../src/transport/constants.js";
import { NamedPipeClient } from "../../src/transport/named-pipe-client.js";
import { repoRoot } from "@ef-harness/test-kit";

interface Waiter {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface Internals {
  socket: { destroy: () => void } | undefined;
  authed: boolean;
  writer: { write: (frame: Buffer) => Promise<void> } | undefined;
  pending: Map<number, Waiter>;
  onData: (chunk: Buffer) => void;
}

const timers: NodeJS.Timeout[] = [];

function makeClient(): { internal: Internals; destroy: ReturnType<typeof vi.fn> } {
  const client = new NamedPipeClient({
    pipePath: "oversized-reply-test",
    token: "t".repeat(64),
    heartbeatMs: 60_000,
    requestTimeoutMs: 60_000,
  });
  const internal = client as unknown as Internals;
  const destroy = vi.fn();
  internal.socket = { destroy };
  internal.authed = true;
  internal.writer = { write: async () => undefined };
  return { internal, destroy };
}

/** Registers a request the way the client does, so a reply with this id has a waiter to settle. */
function awaitingReply(internal: Internals, id: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => undefined, 60_000);
    timers.push(timer);
    internal.pending.set(id, { resolve, reject, timer });
  });
}

/** A channel 0 frame built by hand, since FrameCodec.encode refuses anything over 4 MiB. */
function rawFrame(payload: Buffer): Buffer {
  const header = Buffer.alloc(5);
  header.writeUInt32BE(payload.byteLength, 0);
  header.writeUInt8(JSON_RPC_CHANNEL, 4);
  return Buffer.concat([header, payload]);
}

/** Delivers bytes the way a pipe does: in 64 KiB data events, not one big chunk. */
function deliver(internal: Internals, bytes: Buffer): void {
  for (let offset = 0; offset < bytes.byteLength; offset += 65_536) {
    internal.onData(bytes.subarray(offset, Math.min(offset + 65_536, bytes.byteLength)));
  }
}

afterEach(() => {
  for (const timer of timers.splice(0)) clearTimeout(timer);
});

describe("oversized channel 0 replies", () => {
  it("a 5.8 MB reply rejects only its own request, and the next request on the same socket succeeds", async () => {
    const { internal, destroy } = makeClient();
    const big = awaitingReply(internal, 7);
    const small = awaitingReply(internal, 8);

    const hugeText = "x".repeat(5_800_000);
    const hugePayload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 7, result: hugeText }), "utf8");
    expect(hugePayload.byteLength).toBeGreaterThan(4_194_304);

    deliver(internal, rawFrame(hugePayload));
    deliver(internal, rawFrame(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 8, result: "ok" }), "utf8")));

    await expect(big).rejects.toThrow(`reply too large (${hugePayload.byteLength} bytes)`);
    await expect(small).resolves.toBe("ok");
    expect(destroy).not.toHaveBeenCalled();
    expect(internal.pending.size).toBe(0);
  });

  it("an oversized reply that arrives before the rest of its bytes still settles once, when complete", async () => {
    const { internal, destroy } = makeClient();
    const big = awaitingReply(internal, 3);
    const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 3, result: "y".repeat(4_500_000) }), "utf8");
    const frame = rawFrame(payload);
    internal.onData(frame.subarray(0, 1_000_000));
    expect(internal.pending.has(3)).toBe(true);
    internal.onData(frame.subarray(1_000_000));
    await expect(big).rejects.toThrow(`reply too large (${payload.byteLength} bytes)`);
    expect(destroy).not.toHaveBeenCalled();
  });

  it("a frame above the 64 MiB hard ceiling destroys the socket", () => {
    const { internal, destroy } = makeClient();
    const header = Buffer.alloc(5);
    header.writeUInt32BE(67_108_864 + 1, 0);
    header.writeUInt8(JSON_RPC_CHANNEL, 4);
    internal.onData(header);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("an oversized frame that is not JSON destroys the socket and settles nothing", () => {
    const { internal, destroy } = makeClient();
    const waiter = awaitingReply(internal, 5);
    waiter.catch(() => undefined);
    deliver(internal, rawFrame(Buffer.alloc(5_000_000, 0x78)));
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(internal.pending.has(5)).toBe(true);
  });

  it("an oversized frame whose id has no waiter is dropped and the socket stays up", () => {
    const { internal, destroy } = makeClient();
    deliver(internal, rawFrame(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 99, result: "z".repeat(4_300_000) }), "utf8")));
    expect(destroy).not.toHaveBeenCalled();
  });
});
