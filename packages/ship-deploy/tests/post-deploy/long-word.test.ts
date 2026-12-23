// covers: AREA-SHIP — redacting a very long word takes no time
import { describe, expect, it } from "vitest";
import { createFallbackPacketSecurityRedactor } from "../../src/post-deploy/redactor.js";

describe("redacting a very long word", () => {
  it("is quick and still hides a password in a link", () => {
    const redactor = createFallbackPacketSecurityRedactor();
    const started = performance.now();
    redactor.redact("x".repeat(200_000));
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(redactor.redact("postgres://admin:hunter2@db/x")).not.toContain("hunter2");
  });
});
