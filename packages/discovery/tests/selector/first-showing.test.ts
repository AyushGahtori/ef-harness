// covers: AREA-DISCOVERY — a question shown for the first time keeps its own wording when no model can reword it
import { describe, expect, it } from "vitest";
import { AntiNagGuard, DeterministicClarifyRephraser, type CatalogQuestion } from "../../src/index.js";

const QUESTION: CatalogQuestion = {
  id: "Q-CORE-PURPOSE",
  text: "What is the main outcome a user should accomplish in the first version?",
  options: [{ id: "manage_entries", label: "Create, view, and update their own items", recommended: true }],
  targetCriteria: ["product.purpose"],
  requiresSettled: [],
  touches: [],
  catalogPriority: 1,
  complex: false,
  conflictResolution: false,
  mustAsk: true,
  bundleGroup: null,
  whyAsking: null,
  projectLocal: false,
};

describe("rewording with no model", () => {
  const guard = new AntiNagGuard(new DeterministicClarifyRephraser());

  it("keeps the question's own words the first time it is shown", async () => {
    const shown = await guard.adjustAsync(QUESTION, [], ["product.purpose"], { forceRephrase: true, keepOriginalOnFailure: true });
    expect(shown.text).toBe(QUESTION.text);
    expect(shown.rephrased).toBe(false);
  });

  it("still changes the words when the person asks for it to be put differently", async () => {
    const reworded = await guard.adjustAsync(QUESTION, [], ["product.purpose"], { forceRephrase: true });
    expect(reworded.text).not.toBe(QUESTION.text);
    expect(reworded.rephrased).toBe(true);
  });
});
