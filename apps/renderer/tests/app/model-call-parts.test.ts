// covers: EF Center plan C3, C5, A11 — which part and attempt a model call is, where a check's output is, and streamed
// words that stay out of the view
import { describeActivity } from "@ef-harness/shared-contracts";
import { describe, expect, it } from "vitest";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type { DaemonEvent } from "../../src/shell/types.js";

describe("activity lines", () => {
  it("say which part and which attempt a model call is", () => {
    const item = describeActivity("model.thinking.started", { stage: "planning", label: "F-Core · feature-planner@1", partIndex: 2, partTotal: 5, attempt: 2 });
    expect(item?.text).toBe("Asking the model: F-Core · feature-planner@1 (part 2 of 5, attempt 2)");
    expect(item?.step).toEqual({ index: 2, total: 5 });
    expect(item?.attempt).toBe(2);
  });

  it("do not mention a first attempt or unknown parts", () => {
    const item = describeActivity("model.thinking.started", { stage: "architecture", label: "Architecture", attempt: 1 });
    expect(item?.text).toBe("Asking the model: Architecture");
    expect(item?.step).toBeUndefined();
  });

  it("keep where a check's output is", () => {
    const item = describeActivity("build.check_executed", { taskId: "t1", checkId: "c1", status: "fail", artifactId: "sha256:abc" });
    expect(item?.artifactId).toBe("sha256:abc");
  });
});

describe("streamed model words", () => {
  it("stay out of the view until the call ends", () => {
    const shell = createConnectedShell({ snapshot: createDaemonSnapshot() });
    shell.shell.daemon.store.quietStream = true;
    let seq = 0;
    const deliver = (type: string, payload: Record<string, unknown>) => {
      seq += 1;
      const event: DaemonEvent = { seq, streamEpoch: "epoch-1", topic: "run", type, payload, ephemeral: true };
      shell.client.deliver({ jsonrpc: "2.0", method: "events.batch", params: { stream_epoch: "epoch-1", events: [event] } });
      shell.clock.flush(15);
    };
    const view = () => shell.shell.daemon.store.view();
    deliver("model.thinking.started", { callId: "c1", stage: "planning", label: "Plan", model: "m" });
    const blocks = view().liveActivity.thinkingBlocks;
    const before = view();
    let rebuilds = 0;
    const stop = shell.shell.daemon.store.subscribe(() => (rebuilds += 1));
    deliver("model.thinking.delta", { callId: "c1", textDelta: "Hello " });
    deliver("model.thinking.delta", { callId: "c1", textDelta: "world" });
    expect(view().liveActivity.thinkingBlocks).toBe(blocks);
    // A11: a text delta rebuilds no panel at all.
    expect(view()).toBe(before);
    expect(rebuilds).toBe(0);
    stop();
    expect(shell.shell.daemon.store.streamedText("c1")).toBe("Hello world");
    deliver("model.thinking.completed", { callId: "c1", status: "completed" });
    expect(view().liveActivity.thinkingBlocks[0]?.reasoningText).toBe("Hello world");
    expect(shell.shell.daemon.store.streamedText("c1")).toBe("");
  });
});
