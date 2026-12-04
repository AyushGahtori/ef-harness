import { describe, expect, it } from "vitest";
import { EventStreamSubscriber, type PreloadMessagePort } from "../../src/shell/ports.js";
import type { DaemonEvent } from "../../src/shell/types.js";

class FakePort implements PreloadMessagePort {
  readonly sent: unknown[] = [];
  private listener: ((message: unknown) => void) | null = null;

  postMessage(message: unknown): void {
    this.sent.push(message);
  }

  onMessage(listener: (message: unknown) => void): () => void {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  }

  deliver(message: unknown): void {
    this.listener?.(message);
  }
}

function event(seq: number, ephemeral = false): DaemonEvent {
  return {
    seq,
    streamEpoch: "epoch-1",
    topic: "run",
    type: ephemeral ? "model.thinking.delta" : "pipeline.stage",
    payload: { text: "x" },
    ...(ephemeral ? { ephemeral: true } : {}),
  };
}

describe("ephemeral activity events", () => {
  it("does not resync or request a snapshot while thinking deltas stream between outbox events", () => {
    const port = new FakePort();
    const seen: string[] = [];
    const subscriber = new EventStreamSubscriber(
      port,
      "proj",
      {
        onEvent: (item) => seen.push(item.type),
        onDisconnect: () => undefined,
        onResyncRequired: () => undefined,
        onSnapshot: () => undefined,
      },
      { seq: 10, epoch: "epoch-1" },
    );
    subscriber.start();
    const before = port.sent.length;
    const deltas = Array.from({ length: 200 }, () => event(10, true));
    port.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: { stream_epoch: "epoch-1", events: [event(11), ...deltas, event(12)] },
    });
    expect(subscriber.resyncCount).toBe(0);
    expect(port.sent.slice(before).some((message) => JSON.stringify(message).includes("snapshot.get"))).toBe(false);
    expect(seen.filter((type) => type === "model.thinking.delta")).toHaveLength(200);
    expect(seen.filter((type) => type === "pipeline.stage")).toEqual(["pipeline.stage", "pipeline.stage"]);
    subscriber.dispose();
  });
});
