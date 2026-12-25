// covers: AREA-PLAN — what stops a case of version 1 is repaired, never listed as an idea for later
import { describe, expect, it } from "vitest";
import { sharedRuleLines } from "../../src/pipeline/pipeline-planning-inputs.js";
import { putOff, type WalkFinding } from "../../src/pipeline/plan-walk.js";

const finding = (over: Partial<WalkFinding>): WalkFinding => ({
  case: "CAP-staff-sign-in", step: "", section: "staff-store", problem: "No task creates a staff account, so nobody can sign in.", change: "Add one.", severity: "blocks", needsNewFeature: true, ...over,
});
const versionOne = new Set(["CAP-staff-sign-in"]);

describe("a finding that waits for a later version", () => {
  it("is never one that stops a case of version 1", () => {
    expect(putOff(finding({}), versionOne)).toBe(false);
  });

  it("is a nice thing more, or something outside version 1", () => {
    expect(putOff(finding({ severity: "weak" }), versionOne)).toBe(true);
    expect(putOff(finding({ case: "CAP-reminders" }), versionOne)).toBe(true);
    expect(putOff(finding({ needsNewFeature: false, case: "CAP-reminders" }), versionOne)).toBe(false);
  });
});

describe("rows the first start saves", () => {
  it("reach everyone who plans or builds, and only when the design has some", () => {
    expect(sharedRuleLines([{ table: "staff_accounts", firstRow: "start: one account for the salon owner, without a password" }, { table: "bookings", firstRow: "contract:create-booking" }], [])).toEqual([
      "Saved at the app's first start, by the code that owns the table and only while the table is empty: staff_accounts: one account for the salon owner, without a password.",
    ]);
  });
});
