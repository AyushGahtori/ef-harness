// covers: AREA-UI — plan checks read as not run, passed or problems, never passed by default
import { describe, expect, it } from "vitest";
import { planChecks } from "../../src/dashboard/plan-checks.js";

describe("plan checks", () => {
  it("is not run until the backend counted checks", () => {
    expect(planChecks(null, null)).toMatchObject({ state: "not-run", label: "Not run" });
    expect(planChecks({}, null).state).toBe("not-run");
    expect(planChecks({ checkCount: 0 }, true).state).toBe("not-run");
  });

  it("passes with a count and lists problems with a count", () => {
    expect(planChecks({ checkCount: 12 }, true)).toMatchObject({ state: "passed", label: "Passed (12)" });
    const bad = { checkCount: 3, invalidChecks: [{ checkId: "C1", reason: "entry_point is empty" }] };
    expect(planChecks(bad, true)).toMatchObject({ state: "problems", label: "Problems (1)" });
    expect(planChecks(bad, false)).toMatchObject({ state: "problems", label: "Problems (2)" });
  });
});
