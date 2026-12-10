// covers: AREA-DAEMON-FEAT — diagnostics snapshot stays within its size budget
import { describe, expect, it } from "vitest";
import { JSON_IPC_MAX_BYTES as daemonMax } from "../../src/bootstrap/constants.js";
import { LiveActivityBuffer, SNAPSHOT_THINKING_TOTAL_CHAR_BUDGET } from "../../src/diagnostics/live-activity.js";
import { JSON_IPC_MAX_BYTES as streamMax } from "@ef-harness/ipc/transport/constants.js";
import { JSON_IPC_MAX_BYTES as contractMax } from "@ef-harness/shared-contracts/packets/bounds.js";

describe("snapshot frame budget", () => {
  it("keeps a large thinking history under 200 KB in the snapshot", () => {
    const buffer = new LiveActivityBuffer();
    for (let index = 0; index < 30; index += 1) {
      const callId = `call-${index}`;
      buffer.applyEvent({
        type: "model.thinking.started",
        payload: {
          callId,
          projectId: "proj",
          stage: "planning",
          role: "oracle-author@1",
          feature: "F-Deck",
          label: "F-Deck · oracle-author@1",
          model: "deepseek-flash",
          reasoningEffort: "max",
          startedAt: index,
        },
      });
      buffer.applyEvent({
        type: "model.thinking.delta",
        payload: { callId, projectId: "proj", stage: "planning", textDelta: "x".repeat(50_000), elapsedMs: 1 },
      });
      buffer.applyEvent({
        type: "model.thinking.completed",
        payload: {
          callId,
          projectId: "proj",
          stage: "planning",
          role: "oracle-author@1",
          feature: "F-Deck",
          model: "deepseek-flash",
          reasoningEffort: "max",
          elapsedMs: 2,
          reasoningTokens: 1,
          outputTokens: 1,
          status: "completed",
        },
      });
    }
    const snapshot = buffer.snapshot("proj");
    const serialized = JSON.stringify(snapshot.thinkingBlocks);
    expect(serialized.length).toBeLessThan(200_000);
    expect(serialized.length).toBeLessThanOrEqual(SNAPSHOT_THINKING_TOTAL_CHAR_BUDGET + 30_000);
  });

  it("uses the same 4 MB JSON frame ceiling in every package", () => {
    expect(daemonMax).toBe(4_194_304);
    expect(streamMax).toBe(4_194_304);
    expect(contractMax).toBe(4_194_304);
  });
});
