// covers: AREA-SHELL — a connected page with no project says so; it never reads as "not connected"
import { describe, expect, it } from "vitest";
import { headline } from "../../src/dashboard/now.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";
import { EventStreamSubscriber, MemoryPreloadPort, type ShellPortMessage } from "../../src/shell/ports.js";
import { LivePreloadPort } from "../../src/app/live-port.js";
import { projectStatus } from "../../src/shell/run-status.js";
import type { DaemonSnapshot } from "../../src/shell/types.js";

function view(overrides: Partial<DaemonSnapshot>) {
  return new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot(overrides) }).view();
}

const event = (seq: number) => ({ seq, streamEpoch: "1", type: "x", payload: {} }) as never;

describe("a page with no project to show", () => {
  it("applies events again after harnessd refused a snapshot during a resync", () => {
    const port = new MemoryPreloadPort();
    const seen: number[] = [];
    const refused: string[] = [];
    const stream = new EventStreamSubscriber(
      port,
      "p1",
      {
        onEvent: (item) => seen.push(item.seq),
        onDisconnect: () => undefined,
        onResyncRequired: () => undefined,
        onSnapshot: () => undefined,
        onSnapshotRefused: (message) => refused.push(message),
      },
      { seq: 0, epoch: "1" },
    );
    stream.start();
    const batch = (seq: number) => port.deliver({ jsonrpc: "2.0", method: "events.batch", params: { stream_epoch: "1", events: [event(seq)] } });
    batch(5);
    port.deliver({ jsonrpc: "2.0", method: "snapshot_refused", params: { message: "No project is open. Open a folder to start one." } });
    batch(1);
    expect(refused).toHaveLength(1);
    expect(seen).toEqual([1]);
  });

  it("turns a snapshot.get error into snapshot_refused", () => {
    const sent: unknown[] = [];
    let receive: (event: { data?: unknown }) => void = () => undefined;
    const client = new LivePreloadPort();
    const heard: ShellPortMessage[] = [];
    client.onMessage((message) => heard.push(message));
    client.attach({ start: () => undefined, postMessage: (message) => sent.push(message), addEventListener: (_type, listener) => (receive = listener) });
    receive({ data: { type: "status", status: "connected" } });
    client.postMessage({ jsonrpc: "2.0", id: 7, method: "snapshot.get", params: {} } as never);
    const json = new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id: 7, error: { code: -32603, message: "No project is open." } }));
    const frame = new Uint8Array(5 + json.length);
    new DataView(frame.buffer).setUint32(0, json.length, false);
    frame.set(json, 5);
    receive({ data: { type: "bytes", encoding: "base64", payload: Buffer.from(frame).toString("base64") } });
    expect(heard).toContainEqual({ jsonrpc: "2.0", method: "snapshot_refused", params: { message: "No project is open." } });
  });

  it("says why a project could not be read, and where a missing folder was", () => {
    expect(headline(view({ link: { offline: false, lastUpdateAtMs: null, problem: "The database is damaged." } }))).toBe(
      "EF could not read this project. The database is damaged.",
    );
    const info = { projectId: "p1", workItemId: "w1", workspaceDir: "C:/work/todo", title: "todo", phase: "discovering", folderMissing: true };
    expect(headline(view({ projectInfo: info }))).toContain("The project folder is missing: C:/work/todo");
    expect(projectStatus({ known: true, phase: "discovering", planning: false, building: false, lastBuild: null, paused: false, needsYou: 0, folderMissing: true }).label).toBe("Folder missing");
  });
});
