// covers: AREA-SANDBOX — a long pasted word does not freeze the secret scan
import { describe, expect, it } from "vitest";
import { findBuiltinSecretSpans } from "../src/proxy/secret-scan.js";

describe("scanning a very long word", () => {
  it("takes no time and still finds a password in a link", () => {
    const started = performance.now();
    findBuiltinSecretSpans("x".repeat(200_000));
    expect(performance.now() - started).toBeLessThan(2_000);
    expect(findBuiltinSecretSpans("postgres://admin:hunter2hunter2@db/x").length).toBeGreaterThan(0);
  });
});
