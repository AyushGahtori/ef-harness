// covers: AREA-CHAT — redactChatText redacts real API keys without corrupting task-/ask-/disk- identifiers
import { describe, expect, it } from "vitest";
import { redactChatText } from "../../src/chat/send-chat.js";

describe("redactChatText", () => {
  it("redacts real sk-, AIza, and Bearer secrets", () => {
    expect(redactChatText("key sk-test-123456 failed")).toBe("key [redacted-key] failed");
    expect(redactChatText('{"apiKey":"sk-ant-api03-abcdef123"}')).toBe('{"apiKey":"[redacted-key]"}');
    expect(redactChatText("token=AIzaSyB1234567890")).toBe("token=[redacted-key]");
    expect(redactChatText("Authorization: Bearer secret-token-value")).toBe("Authorization: Bearer [redacted]");
  });

  it("never corrupts identifiers containing task-, ask-, disk-, desk-, or risk-", () => {
    const sample = JSON.stringify({
      decision: "D-proj-task-date-semantics",
      seam: "seam:task-list-persistence",
      responder: "ask-owner-responder@1",
      check: "disk-headroom",
      note: "desk-layout and risk-mitigation",
    });
    expect(redactChatText(sample)).toBe(sample);
  });

  // P7: a hyphen before `sk-` is part of a name, not the start of a key.
  it("never corrupts longer hyphenated names that hold sk- inside them", () => {
    for (const name of ["task-manager-screen", "desk-sk-listing-page", "ask_sk-overview_panel", "my-AIzaLike-component"]) {
      expect(redactChatText(name)).toBe(name);
    }
    expect(redactChatText("key=sk-test-123456")).toBe("key=[redacted-key]");
  });
});
