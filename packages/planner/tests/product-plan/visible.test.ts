// covers: AREA-PLAN — what shows on a screen and nobody was asked about is at the top of PRODUCT.md
import { describe, expect, it } from "vitest";
import { renderProductMd } from "../../src/product-plan/render.js";
import type { ProductPlanRecord } from "../../src/product-plan/types.js";

const record = (assumption: string): ProductPlanRecord => ({
  plan: {
    problem: "People phone to order.", success: "They order online.", actors: [], patterns: [], capabilities: [], permissions: [], lifecycles: [], rules: [],
    assumptions: [{ text: assumption, why: "nobody said", if_wrong: "say so" }], settled_conflicts: [], nothing_left_out: "", managed_by: [], runs_on: "local_machine",
  } as unknown as ProductPlanRecord["plan"],
  problems: [],
  sources: {},
});

describe("decided for you, and you will see it", () => {
  const question = { question: "Which currency are the prices in?", default: "plain numbers with two decimals." };

  it("comes before the rest, with the design's open point", () => {
    const md = renderProductMd(record("One person looks after the shop"), [question]);
    expect(md).toContain("## Decided for you, and you will see it\n\n- Which currency are the prices in? Until you say otherwise: plain numbers");
    expect(md.indexOf("Decided for you")).toBeLessThan(md.indexOf("## The problem"));
  });

  it("says it once when the product plan already assumes it", () => {
    const md = renderProductMd(record("The currency is the euro"), [question]);
    expect(md).toContain("## Decided for you, and you will see it\n\n- The currency is the euro");
    expect(md).not.toContain("Until you say otherwise");
  });

  it("is left out when there is nothing of the kind", () => {
    expect(renderProductMd(record("One person looks after the shop"))).not.toContain("Decided for you");
  });
});
