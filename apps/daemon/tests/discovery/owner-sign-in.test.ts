// covers: AREA-DISCOVERY — "only you sign in" reaches the product plan in words and protects the managing pages alone
import type { DecisionRecord } from "@ef-harness/discovery";
import { protectManagers, type ProductPlan } from "@ef-harness/planner";
import { describe, expect, it } from "vitest";
import { buildCatalogPack } from "../../src/discovery/discovery-catalog.js";
import { saidWhole } from "../../src/pipeline/product-plan-stage.js";
import { settledAccess } from "../../src/pipeline/settled-access.js";
import { hasSignIn } from "../../src/pipeline/spec-expansion-reachable.js";

const PLAN = {
  actors: [
    { name: "owner", signs_in: false, wants: "see the orders" },
    { name: "customer", signs_in: false, wants: "order" },
  ],
  permissions: [
    { actor: "owner", action: "mark", object: "an order", allowed: true, reaches: "others", basis: [] },
    { actor: "customer", action: "place", object: "an order", allowed: true, reaches: "own", basis: [] },
  ],
  capabilities: [],
  lifecycles: [],
  rules: [],
  assumptions: [],
  settled_conflicts: [],
  patterns: [],
  managed_by: ["owner"],
} as unknown as ProductPlan;

describe("only the owner signs in", () => {
  it("is an option of the sign-in question, said in words", () => {
    const asked = { fields: { criterion: "auth.needed" } } as unknown as DecisionRecord;
    const options = buildCatalogPack([asked]).questions.flatMap((question) => question.options);
    expect(options.find((option) => option.id === "owner_only")?.label).toBe("Only you sign in; the people who order or book need no account");
  });

  it("gives the managing pages a password and customers no account", () => {
    const plan = protectManagers(PLAN, [], ["owner_only"]);
    expect(plan.actors.map((actor) => [actor.name, actor.signs_in])).toEqual([["owner", true], ["customer", false]]);
    expect(settledAccess([{ value: "owner_only" }], plan)).toMatchObject({ noSignIn: false, featureSignIn: true });
    expect(hasSignIn("owner_only")).toBe(true);
    expect(saidWhole("owner_only")).toContain("need no account");
  });
});
