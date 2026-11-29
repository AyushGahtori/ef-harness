import { describe, expect, it } from "vitest";
import { snapshotFromDaemonResult } from "../../src/app/live-port.js";

describe("live daemon snapshot", () => {
  it("keeps composer messages from the daemon chat section", () => {
    const snapshot = snapshotFromDaemonResult({
      as_of_seq: 4,
      stream_epoch: "2",
      sections: {
        m1: { state: "LEASED", live: true },
        chat: {
          messages: [
            { id: "user-1", role: "user", text: "hi" },
            { id: "assistant-1", role: "assistant", text: "Hello" },
          ],
        },
      },
    });
    expect(snapshot?.inbox).toEqual([
      { id: "user-1", bucket: "chat", title: "You: hi", unread: false },
      { id: "assistant-1", bucket: "chat", title: "Hello", unread: true },
    ]);
    expect(snapshot?.run).toBe("running");
  });
});
