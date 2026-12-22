// covers: AREA-CHAT — chat.send with no usable provider key answers with a visible error, not an accepted empty reply
import { describe, expect, it } from "vitest";
import { ChatNoReplyError, chatNoReplyError, isNoReplyCause } from "../../src/discovery/discovery-controller-support.js";
import { SavedProviderKeyUnavailableError } from "../../src/connections/usage-and-keys.js";

describe("chatNoReplyError", () => {
  it("asks for a provider key when no key is saved", () => {
    expect(chatNoReplyError(null).message).toBe("Add a provider key in Settings under EF Harness to get a reply.");
  });

  it("asks for a provider key when the model gateway reports no_provider_key", () => {
    const cause = Object.assign(new Error("No enabled provider key is configured in Settings under EF Harness."), {
      code: "no_provider_key",
    });
    expect(chatNoReplyError(cause).message).toBe("Add a provider key in Settings under EF Harness to get a reply.");
  });

  it("names an unreadable saved key and its reason, instead of saying no key is saved", () => {
    const cause = new SavedProviderKeyUnavailableError("win32=8 Not enough memory resources");
    const message = chatNoReplyError(cause).message;
    expect(message).toContain("Could not read your saved provider key: win32=8 Not enough memory resources");
    expect(message).toContain("Re-enter the key in Settings under EF Harness");
    expect(message).not.toContain("Add a provider key");
  });

  it("reports any other failure with its message, flattened and short", () => {
    const message = chatNoReplyError(new Error(`model\n   gateway\t${"x".repeat(400)}`)).message;
    expect(message.startsWith("Could not get a reply: model gateway ")).toBe(true);
    expect(message.endsWith("Check the provider key in Settings under EF Harness.")).toBe(true);
    expect(message.length).toBeLessThanOrEqual(290);
  });
});

describe("no-reply causes", () => {
  it("marks missing and unreadable keys as no-reply causes, and other failures as not", () => {
    expect(isNoReplyCause(chatNoReplyError(null))).toBe(true);
    expect(isNoReplyCause(new SavedProviderKeyUnavailableError("x"))).toBe(true);
    expect(isNoReplyCause(Object.assign(new Error("no key"), { code: "no_provider_key" }))).toBe(true);
    expect(isNoReplyCause(new Error("network down"))).toBe(false);
  });

  it("keeps the saved notice for a missing key and the reason for an unreadable one", () => {
    const missing = chatNoReplyError(null);
    expect(missing).toBeInstanceOf(ChatNoReplyError);
    expect(missing.code).toBe("no_provider_key");
    expect(missing.transcriptText).toBe("The message is saved. Add a provider key in Settings under EF Harness for a reply.");
    const unreadable = chatNoReplyError(new SavedProviderKeyUnavailableError("win32=8 Not enough memory"));
    expect(unreadable.code).toBe("provider_key_unreadable");
    expect(unreadable.transcriptText).toContain("win32=8 Not enough memory");
  });
});
