// covers: AREA-PLAN — P3: account failures are not retried
import { describe, expect, it } from "vitest";
import { isAutoRetryableFailure } from "../../src/pipeline/pipeline-orchestrator.js";

describe("a wrong key or no credit", () => {
  it("is not retried, and a dropped connection still is", () => {
    for (const message of ["401 Unauthorized", "Incorrect API key provided", "insufficient_quota", "Your credit balance is too low"]) {
      expect(isAutoRetryableFailure("architecture", message), message).toBe(false);
    }
    expect(isAutoRetryableFailure("architecture", "fetch failed: ECONNRESET")).toBe(true);
    expect(isAutoRetryableFailure("architecture", "node reference F-401x does not resolve")).toBe(true);
  });
});
