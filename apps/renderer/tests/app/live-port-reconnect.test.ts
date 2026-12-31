// covers: AREA-UI — a dropped line to harnessd recovers without a reload and never replays a command
import { describe, expect, it } from "vitest";
import { LivePreloadPort, type FramePort } from "../../src/app/live-port.js";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { connectingText, connectionFailure, CONNECT_DEADLINE_MS } from "../../src/shell/link-state.js";
import type { ShellPortMessage } from "../../src/shell/ports.js";
import { createConnectedShell } from "../../src/shell/shell.js";

class Frame implements FramePort {
  readonly posted: unknown[] = [];
  private listener: ((event: { data?: unknown }) => void) | null = null;
  start(): void {}
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  addEventListener(_type: "message", listener: (event: { data?: unknown }) => void): void {
    this.listener = listener;
  }
  status(status: "connected" | "reconnecting"): void {
    this.listener?.({ data: { type: "status", status } });
  }
}

const command = (id: number, method: string): ShellPortMessage =>
  ({ jsonrpc: "2.0", id, method, params: {} }) as unknown as ShellPortMessage;

function connected() {
  const frame = new Frame();
  const port = new LivePreloadPort();
  port.attach(frame);
  const results: { method: string; body: unknown; id?: number }[] = [];
  const downlinks: string[] = [];
  port.onRpcResult = (method, body, id) => results.push({ method, body, ...(id === undefined ? {} : { id }) });
  port.onMessage((message) => {
    if ("method" in message) downlinks.push(message.method);
  });
  frame.status("connected");
  return { frame, port, results, downlinks };
}

describe("live port reconnect", () => {
  it("reports a drop while idle and a return, and the first connection is not a return", () => {
    const { frame, downlinks, results } = connected();
    expect(downlinks).toEqual([]);
    frame.status("reconnecting");
    frame.status("reconnecting");
    frame.status("connected");
    expect(downlinks).toEqual(["disconnected", "reconnected"]);
    expect(results).toEqual([]);
  });

  it("fails a waiting request at once and does not send it again", async () => {
    const { frame, port, results } = connected();
    port.postMessage(command(7, "build.start"));
    expect(frame.posted).toHaveLength(1);
    frame.status("reconnecting");
    expect(results).toEqual([{ method: "build.start", body: { code: -32000, message: "Connection lost" }, id: 7 }]);
    frame.status("connected");
    await Promise.resolve();
    expect(frame.posted).toHaveLength(1);
    expect(results).toHaveLength(1);
  });

  it("refuses a command pressed while offline instead of queueing it", async () => {
    const { frame, port, results } = connected();
    frame.status("reconnecting");
    port.postMessage(command(8, "build.stop"));
    await Promise.resolve();
    expect(results).toEqual([{ method: "build.stop", body: { code: -32000, message: "Connection lost" }, id: 8 }]);
    frame.status("connected");
    expect(frame.posted).toHaveLength(0);
  });
});

describe("shell reconnect", () => {
  const sentMethods = (sent: readonly ShellPortMessage[]) => sent.map((m) => ("method" in m ? m.method : ""));

  it("marks the view offline, then subscribes and reads a fresh snapshot", () => {
    const { shell, client } = createConnectedShell({ snapshot: createDaemonSnapshot({ run: "running" }) });
    client.sent.length = 0;
    client.deliver({ jsonrpc: "2.0", method: "disconnected" });
    expect(shell.daemon.store.view().link?.offline).toBe(true);
    client.deliver({ jsonrpc: "2.0", method: "reconnected" });
    expect(sentMethods(client.sent)).toEqual(["events.subscribe", "snapshot.get"]);
    client.deliver({ jsonrpc: "2.0", method: "snapshot", params: { snapshot: createDaemonSnapshot({ asOfSeq: 3 }) } });
    expect(shell.daemon.store.view().link?.offline).toBe(false);
    expect(shell.daemon.store.view().run).toBe("idle");
  });

  it("subscribes again from the new history when the backend restarted", () => {
    const { client } = createConnectedShell({ snapshot: createDaemonSnapshot({ asOfSeq: 40 }) });
    client.deliver({ jsonrpc: "2.0", method: "disconnected" });
    client.deliver({ jsonrpc: "2.0", method: "reconnected" });
    client.deliver({ jsonrpc: "2.0", method: "resync_required", params: { stream_epoch: "epoch-2", latest_seq: 2 } });
    client.sent.length = 0;
    client.deliver({
      jsonrpc: "2.0",
      method: "snapshot",
      params: { snapshot: createDaemonSnapshot({ asOfSeq: 2, streamEpoch: "epoch-2" }) },
    });
    const again = client.sent.find((m) => "method" in m && m.method === "events.subscribe") as
      | { params: { since_seq: number } }
      | undefined;
    expect(again?.params.since_seq).toBe(2);
  });

  it("says how old the screen is", () => {
    // A first connection says the step the backend is on; only a lost one says "Reconnecting".
    expect(connectingText({ offline: true, lastUpdateAtMs: 1_000 })).toBe("Reconnecting");
    expect(connectingText({ offline: true, lastUpdateAtMs: null })).toBe("Connecting…");
    expect(connectingText({ offline: true, lastUpdateAtMs: null, backend: { state: "starting", step: "Opening database…" } })).toBe("Opening database…");
    // The failure words appear only when the backend failed or the deadline passed.
    expect(connectionFailure({ offline: true, lastUpdateAtMs: null }, CONNECT_DEADLINE_MS - 1)).toBeNull();
    expect(connectionFailure({ offline: true, lastUpdateAtMs: null }, CONNECT_DEADLINE_MS)?.title).toBe("EF could not start.");
    expect(connectionFailure({ offline: true, lastUpdateAtMs: 1, backend: { state: "failed", reason: "port busy" } }, 0)).toEqual({ title: "The connection to EF was lost.", detail: "port busy" });
    expect(connectionFailure({ offline: false, lastUpdateAtMs: 1 }, CONNECT_DEADLINE_MS)).toBeNull();
    // A first start the plugin still calls starting is never a failure, however long; ready-but-unread says so.
    expect(connectionFailure({ offline: true, lastUpdateAtMs: null, backend: { state: "starting" } }, CONNECT_DEADLINE_MS)).toBeNull();
    expect(connectingText({ offline: true, lastUpdateAtMs: null, backend: { state: "ready" } })).toBe("Loading your project…");
  });
});
