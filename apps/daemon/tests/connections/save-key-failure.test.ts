// covers: AREA-CONNECTIONS — a failed connections.saveKey says why, readably, and never echoes the key (BUG-043)
import { describe, expect, it } from "vitest";
import { ConnectionsSaveKeyParamsSchema } from "@ef-harness/shared-contracts";
import { saveKeyFailure } from "../../src/connections/save-key-failure.js";

describe("saveKeyFailure", () => {
  it("turns a request that does not match the schema into a readable message that names the field", () => {
    const parsed = ConnectionsSaveKeyParamsSchema.safeParse({ provider: "openai", rawKey: "sk-test-123", label: "k" });
    expect(parsed.success).toBe(false);
    const failure = saveKeyFailure(parsed.success ? null : parsed.error, "sk-test-123");

    expect(failure.outcome).toBe("failed");
    expect(failure.message.startsWith("Not saved: the request is not valid (projectId:")).toBe(true);
    expect(failure.message).not.toContain("[object Object]");
    expect(failure.message).not.toContain("sk-test-123");
  });

  it("uses the text of an ordinary error", () => {
    expect(saveKeyFailure(new Error("the vault is locked")).message).toBe("Not saved: the vault is locked");
  });

  it("removes the key from an error that echoes it", () => {
    const failure = saveKeyFailure(new Error("rejected value sk-live-999 for provider"), "  sk-live-999  ");
    expect(failure.message).toBe("Not saved: rejected value [key] for provider");
  });

  it("falls back to a plain sentence when the error has no text, and caps the length", () => {
    expect(saveKeyFailure(undefined).message).toBe("Not saved: the daemon could not save the key. Try again.");
    expect(saveKeyFailure(new Error("x".repeat(1_000))).message.length).toBeLessThanOrEqual(240);
  });
});

describe("saving a key while the Windows service is stopped", () => {
  it("names the service and what to do", () => {
    const failure = saveKeyFailure(new Error("CredWrite failed: A specified logon session does not exist."));
    expect(failure.message).toContain("Windows Credential Manager is not running");
    expect(failure.message).toContain("save again");
  });
});
