// covers: AREA-PLAN — feature batch settles once every feature is planned
import { describe, expect, it } from "vitest";
import { collectSettled } from "../../src/pipeline/planning-stage.js";

describe("parallel feature planning", () => {
  it("keeps the features that finished when one feature in the batch throws", async () => {
    const saved: string[] = [];
    const work = ["F-Checkout", "F-Matches", "F-Payments"].map(async (featureId) => {
      await Promise.resolve();
      if (featureId === "F-Payments") throw new Error("oracle failed");
      saved.push(featureId);
      return featureId;
    });
    const settled = await Promise.allSettled(work);
    const { fulfilled, firstFailure } = collectSettled(settled);
    expect(saved).toEqual(["F-Checkout", "F-Matches"]);
    expect(fulfilled).toEqual(["F-Checkout", "F-Matches"]);
    expect(firstFailure).toBeInstanceOf(Error);
    expect((firstFailure as Error).message).toBe("oracle failed");
  });
});
