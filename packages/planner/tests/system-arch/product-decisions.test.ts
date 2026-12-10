// covers: AREA-PLAN — overview states the product purpose and audience, not a privacy decision
import { describe, expect, it } from "vitest";
import {
  findAudienceDecision,
  findPurposeDecision,
  productDecisions,
} from "../../src/system-arch/product-decisions.js";

const privacy = { id: "D-corpus-privacy-class", title: "What privacy, compliance, or personal-data class applies?" };

describe("product purpose and audience decisions", () => {
  it("never reads the privacy decision as purpose or audience", () => {
    expect(findAudienceDecision([privacy])).toBeUndefined();
    expect(findPurposeDecision([privacy])).toBeUndefined();
    expect(productDecisions([privacy])).toEqual([]);
  });

  it("takes the exact ids over any title match", () => {
    const decisions = [
      { id: "D-proj-pilot", title: "Target users for the pilot", text: "Pilot testers" },
      privacy,
      { id: "D-product-audience", title: "First users", text: "Shoppers with a set budget" },
      { id: "D-product-purpose", title: "product.purpose", text: "Sell matched products to shoppers" },
    ];
    expect(findAudienceDecision(decisions)?.id).toBe("D-product-audience");
    expect(findPurposeDecision(decisions)?.id).toBe("D-product-purpose");
    expect(productDecisions(decisions).map((decision) => decision.id)).toEqual(["D-product-purpose", "D-product-audience"]);
  });

  it("falls back to a whole-word title match only when the exact id is missing", () => {
    const decisions = [privacy, { id: "D-proj-pilot", title: "Target users for the pilot", text: "Pilot testers" }];
    expect(findAudienceDecision(decisions)?.id).toBe("D-proj-pilot");
    expect(findPurposeDecision([{ id: "D-proj-goal", title: "The product purpose", text: "Run the shop" }])?.id).toBe("D-proj-goal");
  });
});
