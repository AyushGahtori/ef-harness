// covers: scorecard check 10 (D7) — narrative prose carries no ids; the ids are listed in code spans on the Sources line
import { describe, expect, it } from "vitest";
import type { NarrativeSectionDoc } from "../../src/system-arch/narrative-writer.js";
import { narrativeLines } from "../../src/views-export/gold-plans/render-topic-docs.js";

describe("narrative prose has no ids (D7)", () => {
  it("cleans the paragraph text and keeps the cited ids in code spans", () => {
    const section = {
      kind: "api",
      title: "API",
      paragraphs: [
        { text: "Shoppers pay through contract:checkout-create on entity:Order.", cites: ["contract:checkout-create", "entity:Order"] },
      ],
    } as unknown as NarrativeSectionDoc;
    const lines = narrativeLines(section);
    expect(lines[0]).not.toMatch(/contract:|entity:/);
    expect(lines[2]).toBe("Sources: `contract:checkout-create`, `entity:Order`");
  });
});
