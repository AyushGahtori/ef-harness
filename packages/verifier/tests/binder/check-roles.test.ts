// covers: AREA-VERIFY — check roles on a partially built feature (F-SB-10): a preservation check passes on a baseline that already works, with no flag set
import { describe, expect, it } from "vitest";
import { RedBeforeGreenGate, kernelRun } from "../../src/binder/red-before-green.js";
import {
  checkRoleOf,
  isPreservationCheck,
  validateModificationTaskChecks,
} from "../../src/binder/check-roles.js";
import { PRINT_MODULE, acceptanceCheck, implementedPrint } from "./fixtures.js";

const gate = new RedBeforeGreenGate();
const expected = [{ label: "Soup", quantity: 2 }];

describe("check roles on a partially built feature (F-SB-10)", () => {
  it("a preservation check passes on a baseline that already works, with no flag set", async () => {
    const check = acceptanceCheck({ checkRole: "preservation", expected });
    const decision = await gate.evaluate({
      check,
      baseFiles: { [PRINT_MODULE]: implementedPrint() },
      run: kernelRun(check),
    });
    expect(decision.locked).toBe(true);
    expect(decision.classification).toBe("preservation_green");
  });

  it("a delta check that is already green is still a false green", async () => {
    const check = acceptanceCheck({ checkRole: "delta", expected });
    const decision = await gate.evaluate({
      check,
      baseFiles: { [PRINT_MODULE]: implementedPrint() },
      run: kernelRun(check),
    });
    expect(decision.locked).toBe(false);
    expect(decision.classification).toBe("false_green");
  });

  it("a delta check that is red on the baseline locks", async () => {
    const check = acceptanceCheck({ checkRole: "delta", expected });
    const decision = await gate.evaluate({
      check,
      baseFiles: { [PRINT_MODULE]: implementedPrint("[]") },
      run: kernelRun(check),
    });
    expect(decision.locked).toBe(true);
    expect(decision.classification).toBe("valid_red");
  });

  it("a role that contradicts the preservation flag is an authoring defect, not a worker failure", async () => {
    const check = acceptanceCheck({ checkRole: "delta", isPreservationRegression: true, expected });
    const decision = await gate.evaluate({
      check,
      baseFiles: { [PRINT_MODULE]: implementedPrint() },
      run: kernelRun(check),
    });
    expect(decision.locked).toBe(false);
    expect(decision.defect?.workerPenalized).toBe(false);
    expect(decision.routedTo).toBe("task_author");
  });

  it("checks with no role keep the old meaning", () => {
    expect(checkRoleOf({})).toBe("delta");
    expect(checkRoleOf({ isPreservationRegression: true })).toBe("preservation");
    expect(isPreservationCheck({ checkRole: "preservation" })).toBe(true);
  });

  it("each modification task needs at least one delta check", () => {
    const violations = validateModificationTaskChecks([
      { taskId: "t-fix-dashboard", checks: [{ checkId: "c1", checkRole: "delta" }, { checkId: "c2", checkRole: "preservation" }] },
      { taskId: "t-only-preservation", checks: [{ checkId: "c3", checkRole: "preservation" }] },
      { taskId: "t-none", checks: [] },
      { taskId: "t-conflict", checks: [{ checkId: "c4", checkRole: "delta", isPreservationRegression: true }] },
    ]);
    expect(violations.map((v) => `${v.taskId}:${v.reason}`)).toEqual([
      "t-only-preservation:no_delta_check",
      "t-none:no_delta_check",
      "t-conflict:role_conflict",
    ]);
  });
});
