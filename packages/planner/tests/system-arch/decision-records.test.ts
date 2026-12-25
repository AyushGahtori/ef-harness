// covers: AREA-PLAN — a decision says what else was possible, what it costs and when to think again
import { describe, expect, it } from "vitest";
import { unweighedDecisions } from "../../src/system-arch/decision-records.js";
import { parseArchitectOutput } from "../../src/system-arch/architect-schema.js";
import { kitchenJson } from "./kitchen-fixture.js";

const adr = { id: "adr:one-file", title: "One data file", choice: "All data is in one SQLite file on the owner's computer.", justified_by: ["D1"] };
const weighed = {
  ...adr,
  other_options: [{ option: "A database server", why_not: "Somebody would have to install it and keep it running." }],
  worse: "Losing the computer loses everything that was not copied.",
  rethink_when: "A second shop needs the same orders.",
};

describe("the decision record", () => {
  it("is quiet for a weighed choice", () => {
    expect(unweighedDecisions([weighed])).toEqual([]);
  });

  it("names what is missing", () => {
    expect(unweighedDecisions([adr])[0]!.message).toMatch(/adr:one-file: other_options.*worse.*rethink_when/);
  });

  it("does not take the choice said again as an answer", () => {
    const again = { ...weighed, other_options: [{ option: "All data in one SQLite file", why_not: "one SQLite file on the computer" }], worse: adr.choice };
    expect(unweighedDecisions([again])[0]!.message).toMatch(/other_options.*, worse/);
  });

  it("keeps the record through the parser", () => {
    const draft = JSON.parse(kitchenJson()) as { adrs: unknown[] };
    draft.adrs = [{ ...weighed, justified_by: ["D-1"] }];
    const parsed = parseArchitectOutput(JSON.stringify(draft));
    expect(parsed.kind === "skeleton" && parsed.skeleton.adrs[0]).toMatchObject({ worse: weighed.worse, other_options: weighed.other_options });
  });

  it("still opens a draft saved without it", () => {
    const parsed = parseArchitectOutput(kitchenJson());
    expect(parsed.kind).toBe("skeleton");
  });
});
