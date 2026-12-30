import { describe, expect, it } from "vitest";
import { decideRetryRecovery, normalizeFailureFingerprint } from "../../src/execution/retry-recovery.js";

describe("V2 P0.4 failure-classified retry recovery", () => {
  it("carries files forward whenever the failure stage or fingerprint changes", () => {
    const first = decideRetryRecovery({
      previous: undefined,
      stage: "completeness_gate",
      fingerprintKey: "swallowed-error:src/api.ts:12",
      summary: "swallowed-error src/api.ts:12",
      changedFiles: ["src/api.ts", "tests/api.test.ts"],
    });
    expect(first.action).toBe("carry");
    expect(first.memory.count).toBe(1);

    // Worker fixed static audit, now hit a different failure at clean_verify -> MUST carry files (never silent wipe!)
    const second = decideRetryRecovery({
      previous: first.memory,
      stage: "clean_verify",
      fingerprintKey: "chk-1:fail:expected=200 observed=400",
      summary: "chk-1 failed: expected=200 observed=400",
      changedFiles: ["src/api.ts", "tests/api.test.ts"],
    });
    expect(second.action).toBe("carry");
    expect(second.memory.count).toBe(1);
  });

  it("triggers a clean reset WITH a structured post-mortem on identical repeated failure", () => {
    const first = decideRetryRecovery({
      previous: undefined,
      stage: "clean_verify",
      fingerprintKey: "chk-2:fail:expected=true observed=false",
      summary: "chk-2 failed: expected=true observed=false",
      changedFiles: ["src/tasks/service.ts"],
    });
    expect(first.action).toBe("carry");

    const second = decideRetryRecovery({
      previous: first.memory,
      stage: "clean_verify",
      fingerprintKey: "chk-2:fail:expected=true observed=false",
      summary: "chk-2 failed: expected=true observed=false",
      changedFiles: ["src/tasks/service.ts"],
    });
    expect(second.action).toBe("clean_reset_with_postmortem");
    expect(second.memory.count).toBe(2);
    expect(second.feedback).toContain("Structured Post-Mortem");
    expect(second.feedback).toContain("src/tasks/service.ts");
    expect(second.feedback).toContain("chk-2 failed: expected=true observed=false");
    expect(second.feedback).toContain("alternative");
  });

  it("normalizes transient attempt ids and commit SHAs when comparing fingerprints", () => {
    const a = normalizeFailureFingerprint("own_test_fails", "att-task-1-abc123 failed at deadbeef1234");
    const b = normalizeFailureFingerprint("own_test_fails", "att-task-2-fff999 failed at 0123456789ab");
    expect(a).toBe(b);
  });
});
