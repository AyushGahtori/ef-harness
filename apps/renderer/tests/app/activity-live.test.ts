import { describe, expect, it } from "vitest";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type { DaemonEvent } from "../../src/shell/types.js";

const projectInfo = {
  projectId: "p1",
  workItemId: "w1",
  workspaceDir: "C:/work/demo",
  title: "Demo",
  phase: "planning",
  stateDbPath: "C:/profile/p1.db",
  turnCount: 1,
  hasActiveCard: false,
};

function connected() {
  const shell = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo }) });
  let seq = 0;
  const deliver = (type: string, payload: Record<string, unknown>) => {
    seq += 1;
    const event: DaemonEvent = { seq, streamEpoch: "epoch-1", topic: "run", type, payload, ephemeral: true };
    shell.client.deliver({ jsonrpc: "2.0", method: "events.batch", params: { stream_epoch: "epoch-1", events: [event] } });
    shell.clock.flush(15);
  };
  return { deliver, store: shell.shell.daemon.store };
}

const item = (id: number, text: string) => ({ id, at: id, stage: "coding", kind: "step", status: "info", text });

describe("live activity", () => {
  it("shows what the run is doing from the event's text, and clears it when the step ends", () => {
    const { deliver, store } = connected();
    deliver("pipeline.activity", { stage: "planning", text: "Writing task 3 of 9", index: 3, total: 9 });
    expect(store.view().currentStep).toEqual({ text: "Writing task 3 of 9", stage: "planning", step: { index: 3, total: 9 } });
    deliver("pipeline.stage", { stage: "planning", status: "complete" });
    expect(store.view().currentStep).toBeNull();
  });

  it("builds the feed of the project on screen, in order and without doubles", () => {
    const { deliver, store } = connected();
    deliver("activity.item", { projectId: "p1", item: item(3, "third") });
    store.activity.add("p1", [item(1, "first"), item(2, "second"), item(3, "third")]);
    deliver("activity.item", { projectId: "p2", item: item(4, "other project") });
    expect(store.activity.snapshot().map((entry) => entry.text)).toEqual(["first", "second", "third"]);
  });
});
