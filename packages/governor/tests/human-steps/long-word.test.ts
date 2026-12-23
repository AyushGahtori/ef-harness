// covers: AREA-GOV — masking a very long word takes no time
import { describe, expect, it } from "vitest";
import { scrubSecrets } from "../../src/human-steps/redact.js";

describe("masking a very long word", () => {
  it("is quick and still hides a password in a link", () => {
    const started = performance.now();
    scrubSecrets("x".repeat(200_000), []);
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(scrubSecrets("postgres://admin:hunter2@db/x", [])).not.toContain("hunter2");
  });
});
