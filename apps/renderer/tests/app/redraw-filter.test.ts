import { describe, expect, it } from "vitest";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type { DaemonEvent } from "../../src/shell/types.js";
import { HEARTBEAT_KEYS, sameViewExcept } from "../../src/shell/view-state.js";

// The check Board, Ship and Connections hand to React.memo: true means "do not redraw".
const same = sameViewExcept(HEARTBEAT_KEYS);
const onCommand = () => undefined;

function connected() {
  const shell = createConnectedShell({
    snapshot: createDaemonSnapshot({
      projectInfo: {
        projectId: "p1",
        workItemId: "w1",
        workspaceDir: "C:/work/demo",
        title: "Demo",
        phase: "building",
        stateDbPath: "C:/profile/p1.db",
        turnCount: 1,
        hasActiveCard: false,
      },
    }),
  });
  let seq = 0;
  const deliver = (type: string, payload: Record<string, unknown>) => {
    seq += 1;
    const event: DaemonEvent = { seq, streamEpoch: "epoch-1", topic: "run", type, payload, ephemeral: true };
    shell.client.deliver({ jsonrpc: "2.0", method: "events.batch", params: { stream_epoch: "epoch-1", events: [event] } });
    shell.clock.flush(15);
  };
  const view = () => shell.shell.daemon.store.view();
  return { deliver, view };
}

describe("tab redraws", () => {
  it("hands out the same screen state until something changes, and refuses changes to it", () => {
    const { view } = connected();
    expect(view()).toBe(view());
    expect(() => {
      (view().workers as unknown[]).push({});
    }).toThrow();
  });

  it("does not redraw Board, Ship or Connections for heartbeats and streamed words", () => {
    const { deliver, view } = connected();
    // The first word starts the stage, which does change what the tabs show.
    deliver("pipeline.activity", { projectId: "p1", stage: "architecture", text: "starting" });
    const before = view();
    for (let beat = 0; beat < 100; beat += 1) {
      deliver("pipeline.activity", { projectId: "p1", stage: "architecture", text: `word ${beat}` });
    }
    expect(view()).not.toBe(before);
    expect(same({ view: before, onCommand }, { view: view(), onCommand })).toBe(true);
  });

  it("redraws when a section those tabs show really changes", () => {
    const { deliver, view } = connected();
    const before = view();
    deliver("state.patch", { projectId: "p1", section: "board", rev: 1, value: { revision: 1, tasks: [], capacity: {} } });
    expect(same({ view: before, onCommand }, { view: view(), onCommand })).toBe(false);
  });

  it("redraws when the button handler changes", () => {
    const { view } = connected();
    expect(same({ view: view(), onCommand }, { view: view(), onCommand: () => undefined })).toBe(false);
  });
});
