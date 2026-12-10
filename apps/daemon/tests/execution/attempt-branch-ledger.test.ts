// covers: AREA-EXEC — attempt branch ledger records one branch per attempt
import { describe, expect, it } from "vitest";
import { AttemptBranchLedger } from "../../src/execution/attempt-branch-ledger.js";

describe("AttemptBranchLedger", () => {
  it("keeps accepted attempt branches per feature until that feature is released", () => {
    const ledger = new AttemptBranchLedger();
    ledger.retain("F1", "harness/t/T1/att-1");
    ledger.retain("F1", "harness/t/T2/att-1");
    ledger.retain("F2", "harness/t/T3/att-1");
    ledger.retain("F1", "harness/t/T1/att-1");
    expect(ledger.size).toBe(3);

    expect(ledger.releaseFeature("F1")).toEqual(["harness/t/T1/att-1", "harness/t/T2/att-1"]);
    expect(ledger.size).toBe(1);
    expect(ledger.releaseFeature("F1")).toEqual([]);

    expect(ledger.releaseFeature("F2")).toEqual(["harness/t/T3/att-1"]);
    expect(ledger.size).toBe(0);
  });
});
