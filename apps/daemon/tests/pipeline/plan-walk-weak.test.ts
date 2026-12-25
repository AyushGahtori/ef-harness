// covers: AREA-PLAN — every thin part of a plan is one plain sentence on the plan screen
import { describe, expect, it } from "vitest";
import { reviewNotes } from "../../src/pipeline/plan-walk.js";

describe("weaker parts of a plan", () => {
  it("names each with what it means, and says nothing for a sound plan", () => {
    const notes = reviewNotes({ weak: { product: "earlier", fixedTaskTexts: 1, standardFeatures: 0 }, tasks: { ran: false, reason: "the second AI answer could not be read", repaired: 0, open: [], later: [] } });
    expect(notes).toEqual([
      expect.stringContaining("Your latest change is not in the list"),
      expect.stringContaining("1 build step has only a general description"),
      "Nobody checked the build steps for gaps: the second AI answer could not be read. A mistake there may only show while the app is built or when you try it.",
    ]);
    expect(reviewNotes({ weak: { fixedTaskTexts: 0, standardFeatures: 0 } })).toEqual([]);
  });
});
