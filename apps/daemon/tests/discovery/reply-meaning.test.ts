// covers: AREA-DISCOVERY — a "no" to the first guess settles nothing, and a change that mentions a plan is not "plan only"
import { describe, expect, it } from "vitest";
import { asksPlanOnly, saysOnlyPlanOnly } from "../../src/discovery/plan-only.js";
import { rejectsGuess } from "../../src/discovery/vague-idea.js";

describe("the meaning of a short reply", () => {
  it.each(["no", "None of these.", "not sure", "I don't know", "something else"])("reads %s as no answer to the guess", (text) => {
    expect(rejectsGuess(text)).toBe(true);
  });
  it.each(["no, a booking site for my salon", "yes", "2", "None of my staff use computers, so keep it on paper"])("keeps %s as an answer", (text) => {
    expect(rejectsGuess(text)).toBe(false);
  });
  it.each(["just the plan please", "Plan only.", "I only want the plan, no code yet", "don't build it yet"])("takes %s as plan only", (text) => {
    expect(saysOnlyPlanOnly(text)).toBe(true);
  });
  it.each(["just make the plan page simpler", "only the plan names should be bold", "Plan only shows meals for one week, make it two"])("takes %s as a change", (text) => {
    expect(saysOnlyPlanOnly(text)).toBe(false);
  });
  it("still sees the wish inside a first description", () => {
    expect(asksPlanOnly("An app for my gym. Just the plan for now, please.")).toBe(true);
  });
});
