import { describe, expect, it } from "vitest";
import { JSON_RPC_CHANNEL } from "@ef-harness/ipc/transport/constants.js";
import { LivePreloadPort, type FramePort } from "../../src/app/live-port.js";
import { createLiveSwarmTransport } from "../../src/swarm/liveSwarmTransport.js";
import { PROJECT } from "./fixtures.js";

/**
 * A named test double for the frame transport under LivePreloadPort (the Electron MessagePort). It records what the
 * port posts and delivers what the test sends back. Everything above it is the real LivePreloadPort: framing,
 * request-id tracking, the forwarding allow-list, and the rpc taps.
 */
class FramePortDouble implements FramePort {
  readonly sent: string[] = [];
  private readonly listeners: ((event: { data?: unknown }) => void)[] = [];

  start(): void {
    // The real port starts delivering messages here; the double delivers on demand.
  }

  postMessage(message: unknown): void {
    this.sent.push(String(message));
  }

  addEventListener(_type: "message", listener: (event: { data?: unknown }) => void): void {
    this.listeners.push(listener);
  }

  deliver(data: unknown): void {
    for (const listener of [...this.listeners]) listener({ data });
  }
}

/** Encodes a JSON-RPC document as the desktop side does: a 4-byte big-endian length, the JSON channel, then the payload. */
function frameOf(document: unknown): string {
  const payload = Buffer.from(JSON.stringify(document), "utf8");
  const header = Buffer.alloc(5);
  header.writeUInt32BE(payload.length, 0);
  header[4] = JSON_RPC_CHANNEL;
  return `bytes:${Buffer.concat([header, payload]).toString("base64")}`;
}

/** The JSON-RPC documents the port posted, decoded from the same framing. */
function documentsSent(frame: FramePortDouble): { id: number; method: string; params: unknown }[] {
  return frame.sent.map((data) => {
    const bytes = Buffer.from(data.slice("bytes:".length), "base64");
    return JSON.parse(bytes.subarray(5).toString("utf8")) as { id: number; method: string; params: unknown };
  });
}

function connectedPort(): { port: LivePreloadPort; frame: FramePortDouble } {
  const frame = new FramePortDouble();
  const port = new LivePreloadPort({ projectId: null });
  port.attach(frame);
  frame.deliver({ type: "status", status: "connected" });
  return { port, frame };
}

const PAGE = { projectId: PROJECT, events: [], skipped: [], nextAfterSeq: 4, latestSeq: 4, hasMore: false };

describe("live port: swarm.events.since over the real port", () => {
  it("the port forwards the reply, so the Reef backfill resolves through the real port path", async () => {
    const { port, frame } = connectedPort();
    const transport = createLiveSwarmTransport(port, { timeoutMs: 2_000 });

    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    const [request] = documentsSent(frame);
    expect(request?.method).toBe("swarm.events.since");
    expect(request?.params).toEqual({ projectId: PROJECT, afterSeq: 0, limit: 10 });

    frame.deliver(frameOf({ jsonrpc: "2.0", id: request?.id, result: PAGE }));
    await expect(pending).resolves.toEqual(PAGE);
  });

  it("a daemon error reply for swarm.events.since reaches the transport as rpc_error, not as a page", async () => {
    const { port, frame } = connectedPort();
    const transport = createLiveSwarmTransport(port, { timeoutMs: 2_000 });

    const pending = transport.eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    const [request] = documentsSent(frame);
    frame.deliver(frameOf({ jsonrpc: "2.0", id: request?.id, error: { code: -32000, message: "unknown project" } }));
    await expect(pending).rejects.toMatchObject({ code: "rpc_error", message: "unknown project" });
  });

  it("each tap receives the request id of the reply it is handed, and a two-argument tap still works", () => {
    const { port, frame } = connectedPort();
    const seen: { method: string; id: unknown }[] = [];
    const legacy: string[] = [];
    port.rpcTaps.add((method, _body, id) => {
      seen.push({ method, id });
    });
    port.rpcTaps.add((method) => {
      legacy.push(method);
    });

    void createLiveSwarmTransport(port, { timeoutMs: 2_000 }).eventsSince({ projectId: PROJECT, afterSeq: 0, limit: 10 });
    const [request] = documentsSent(frame);
    frame.deliver(frameOf({ jsonrpc: "2.0", id: request?.id, result: PAGE }));

    expect(seen).toEqual([{ method: "swarm.events.since", id: request?.id }]);
    expect(legacy).toEqual(["swarm.events.since"]);
  });
});
