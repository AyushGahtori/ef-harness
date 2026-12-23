// covers: AREA-CHAT — a long pasted word (a data link, minified code) does not freeze the backend
import { describe, expect, it } from "vitest";
import { createLocalSecretRedactor } from "../../src/protocols/telemetry-port.js";

describe("redacting a very long word", () => {
  it("takes no time, and still hides a password in a link", () => {
    const redactor = createLocalSecretRedactor();
    const started = performance.now();
    redactor.redact("x".repeat(300_000));
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(redactor.redact("see postgres://admin:hunter2hunter2@db/x")).not.toContain("hunter2hunter2");
  });
});
