// covers: AREA-PLAN — product-plan@1: tolerant reading, strict checks, and the requirements made from it
import { describe, expect, it } from "vitest";
import {
  architectProductLines,
  permissionWords,
  workerQualityLines,
  withRetentionAssumption,
  featureProductView,
  isUsableProductPlan,
  parseProductPlan,
  permissionLines,
  productRequirements,
  renderProductMd,
  validateProductPlan,
  type ProductPlanFacts,
} from "../../src/product-plan/index.js";
import { bakeryPlan } from "./bakery.js";

const facts: ProductPlanFacts = {
  decisions: [{ id: "D1", title: "Accounts", value: "Customers do not need an account", basis: "explicit" }],
  exclusions: ["no_payments", "no_messaging"],
};

/** The fixture with every part open to being changed into something wrong. */
type Loose = Omit<ReturnType<typeof bakeryPlan>, "capabilities" | "permissions" | "rules"> & {
  capabilities: { actor: string; basis: string[]; acceptance: { given: string }[]; [key: string]: unknown }[];
  permissions: { actor: string; action: string; [key: string]: unknown }[];
  rules: { basis: string[]; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** The problems of the fixture after one change to it. */
function problems(change: (plan: Loose) => void, given: ProductPlanFacts = facts): string[] {
  const raw = bakeryPlan() as unknown as Loose;
  change(raw);
  return validateProductPlan(parseProductPlan(raw)!, given);
}

describe("reading a product plan", () => {
  it("accepts missing parts and extra keys, and never calls general knowledge a source", () => {
    const plan = parseProductPlan({
      extra: 1,
      actors: [{ name: "guest", signs_in: "false" }],
      capabilities: [{ id: "CAP-a", title: "A", story: "s", priority: "MUST", basis: "D1", other: true }],
      patterns: [{ pattern: "p", source: "a-blog-I-remember" }],
    })!;
    expect(plan.actors[0]).toEqual({ name: "guest", wants: "", signs_in: false });
    expect(plan.capabilities[0]).toMatchObject({ priority: "must", basis: ["D1"], acceptance: [], failure_cases: [] });
    expect(plan.patterns[0]!.source).toBe("general_knowledge");
    expect(plan.lifecycles).toEqual([]);
    expect(isUsableProductPlan(plan)).toBe(true);
  });

  it("calls an object without people or a first version unusable", () => {
    expect(parseProductPlan("text")).toBeNull();
    expect(isUsableProductPlan(parseProductPlan({ components: [] }))).toBe(false);
  });

  it("passes the fixture", () => {
    expect(problems(() => undefined)).toEqual([]);
  });
});

describe("the checks", () => {
  const has = (list: string[], part: RegExp): void => expect(list.join("\n")).toMatch(part);

  it("1: every explicit decision is cited, every cited one exists, and an explicit answer wins", () => {
    const more: ProductPlanFacts = { ...facts, decisions: [...facts.decisions, { id: "D2", title: "t", value: "Prices in euros", basis: "explicit" }] };
    has(problems(() => undefined, more), /Decision D2 \("Prices in euros"\).*Add "D2"/);
    expect(problems((plan) => (plan.settled_conflicts = [{ inputs: ["D2"], winner: "D2", reason: "r" }]), more)).toEqual([]);
    has(problems((plan) => (plan.rules[0].basis = ["D9"])), /rule RULE-pay-in-shop: basis "D9" is not a decision id/);
    const mixed: ProductPlanFacts = { ...facts, decisions: [...facts.decisions, { id: "D2", title: "t", value: "v", basis: "delegated" }] };
    has(problems((plan) => (plan.settled_conflicts = [{ inputs: ["D1", "D2"], winner: "D2", reason: "r" }]), mixed), /Make the explicit answer the winner/);
  });

  it("2: a must has two acceptance cases and a failure case that names what is seen", () => {
    has(problems((plan) => plan.capabilities[0].acceptance.pop()), /CAP-see-products: a "must" needs at least two acceptance/);
    has(problems((plan) => (plan.capabilities[0].failure_cases = [])), /needs at least one failure case/);
    has(problems((plan) => (plan.capabilities[0].failure_cases[0].sees = "")), /every failure case needs "goes_wrong" and "sees"/);
  });

  it("3: the actor exists and may do something, and nobody without an account is asked to sign in", () => {
    has(problems((plan) => (plan.capabilities[0].actor = "guest")), /actor "guest" is not in actors/);
    has(problems((plan) => (plan.permissions = plan.permissions.filter((one: { actor: string }) => one.actor !== "owner"))), /no permission lets the owner do it/);
    has(problems((plan) => (plan.permissions[1].action = "sign in and place")), /permissions\[1\]: the customer has no account/);
    has(problems((plan) => (plan.capabilities[1].acceptance[0].given = "the customer is logged in")), /CAP-place-order.*no acceptance case may ask them to sign in/);
    has(problems((plan) => (plan.rules[0].text = "A customer must register before ordering.")), /no rule may ask them to sign in/);
    expect(problems((plan) => (plan.rules[0].text = "A customer never needs to sign in."))).toEqual([]);
  });

  it("4: nothing the owner ruled out is in version 1", () => {
    has(problems((plan) => (plan.capabilities[1].story = "A customer orders and makes an online payment.")), /ruled this out \(no payments\)/);
    has(problems((plan) => (plan.capabilities[1].story = "A customer gets an email confirmation.")), /ruled this out \(no messaging\)/);
    expect(problems((plan) => (plan.capabilities[1].story = "A customer orders without online payment and pays in the shop."))).toEqual([]);
  });

  it("5: lifecycles have no unreachable or unknown state", () => {
    has(problems((plan) => plan.lifecycles[0].states.push("lost")), /state "lost" cannot be reached/);
    has(problems((plan) => plan.lifecycles[0].moves.push({ from: "ready", to: "eaten", actor: "owner" })), /unknown state "eaten"/);
    has(problems((plan) => (plan.lifecycles[0].moves[0].actor = "baker")), /actor "baker"/);
  });

  it("6: something waits with a reason, or it is said why nothing does, and platform work is no capability", () => {
    has(problems((plan) => plan.capabilities.splice(3, 1)), /nothing is "later"/);
    expect(
      problems((plan) => {
        plan.capabilities.splice(3, 1);
        plan.nothing_left_out = "Everything asked for is small.";
      }),
    ).toEqual([]);
    has(problems((plan) => (plan.capabilities[3].reason = "")), /add "reason"/);
    has(problems((plan) => (plan.capabilities[0].title = "Platform and compliance")), /is not something a person does/);
  });

  it("7: ids are unique, texts are there and none is matrix text", () => {
    has(problems((plan) => (plan.capabilities[1].id = "CAP-see-products")), /used twice/);
    has(problems((plan) => (plan.rules[0].id = "R 1")), /must look like RULE-one-week/);
    has(problems((plan) => (plan.problem = "")), /problem is empty/);
    has(problems((plan) => (plan.rules[0].text = "ALL ea|admin|normal => allow")), /rules\.0\.text.*machine text/);
    has(problems((plan) => (plan.capabilities[0].story = "M01 role.customer")), /machine text/);
  });
});

describe("what the first real run showed", () => {
  it("reads a conflict written as text and basis, and never prints an empty line", () => {
    const raw = bakeryPlan() as unknown as Record<string, unknown>;
    raw["settled_conflicts"] = [{ text: "The newer answer wins.", basis: ["D1"] }, {}];
    const parsed = parseProductPlan(raw)!;
    expect(parsed.settled_conflicts[0]).toMatchObject({ reason: "The newer answer wins.", inputs: ["D1"] });
    expect(validateProductPlan(parsed, facts).join("\n")).toContain("settled_conflicts[1].reason is empty");
    expect(architectProductLines(parsed).filter((line) => /^-\s*$/.test(line))).toEqual([]);
  });

  it("asks for later steps even when something was ruled out", () => {
    const raw = bakeryPlan();
    raw.capabilities = raw.capabilities.filter((item) => item.priority !== "later");
    expect(validateProductPlan(parseProductPlan(raw)!, facts).join("\n")).toContain('nothing is "later". Add the two to five most useful next steps');
    raw.permissions = [...raw.permissions];
    expect(validateProductPlan(parseProductPlan({ ...raw, nothing_left_out: "Nothing more is useful yet." })!, facts)).toEqual([]);
  });

  it("names two places with different access apart", () => {
    const raw = bakeryPlan();
    raw.capabilities[0]!.story = "A customer opens the products page and sees every bread.";
    raw.permissions.push({ actor: "customer", action: "see", object: "the orders page or the products page", allowed: false, basis: ["D1"] });
    expect(validateProductPlan(parseProductPlan(raw)!, facts).join("\n")).toContain('may not see "the products page", but capability CAP-see-products');
    raw.capabilities[0]!.story = "A customer opens the shop page and sees every bread, without making an account.";
    raw.permissions.push({ actor: "customer", action: "make", object: "an account", allowed: false, basis: ["D1"] });
    expect(validateProductPlan(parseProductPlan(raw)!, facts)).toEqual([]);
  });
});

describe("a capability and its permission", () => {
  it("are linked by id, not by any allowed one of the same actor", () => {
    const raw = bakeryPlan();
    raw.permissions[1]!.capability = "CAP-see-products";
    expect(validateProductPlan(parseProductPlan(raw)!, facts).join("\n")).toContain('capability CAP-place-order: no permission lets the customer do it. Add "capability": "CAP-place-order"');
    (raw.permissions[1] as { capability: unknown }).capability = ["CAP-place-order", "CAP-nothing"];
    expect(validateProductPlan(parseProductPlan(raw)!, facts)).toEqual([expect.stringContaining('names "CAP-nothing"')]);
  });
});

describe("sample data and how long details are kept", () => {
  const plan = parseProductPlan(bakeryPlan())!;
  const lines = (answers: string[]) => workerQualityLines(plan, { screens: true, answers }).join("\n");

  it("say something only when they apply", () => {
    expect(lines([])).not.toMatch(/QUAL-sample-data|QUAL-kept-how-long/);
    expect(lines(["sample_plus_add"])).toContain("QUAL-sample-data:");
    expect(lines(["basic_contact_data"])).toContain("QUAL-kept-how-long: Personal details are kept until the owner removes them");
    expect(lines(["basic_contact_data", "Orders are deleted after 30 days."])).toContain("QUAL-kept-how-long: Orders are deleted after 30 days.");
  });

  it("tell the owner the assumption when they did not say", () => {
    expect(withRetentionAssumption(plan, [])).toBe(plan);
    expect(withRetentionAssumption(plan, ["basic_contact_data"]).assumptions.at(-1)!.text).toContain("version 1 has no page that removes them");
    const removing = { ...plan, capabilities: plan.capabilities.map((item, index) => (index === 0 ? { ...item, story: "The owner removes a customer." } : item)) };
    expect(withRetentionAssumption(removing, ["basic_contact_data"]).assumptions.at(-1)!.text).toContain("kept until you remove them");
    expect(withRetentionAssumption(plan, ["basic_contact_data", "We delete orders after 30 days."])).toBe(plan);
  });
});

describe("fixed lines and permission sentences", () => {
  const plan = parseProductPlan(bakeryPlan())!;

  it("say nothing against what was settled", () => {
    const usual = workerQualityLines(plan, { screens: true }).join("\n");
    expect(usual).toContain("nothing is overwritten without a word");
    expect(usual).toContain("removed when their record is deleted");
    const settled = workerQualityLines(plan, { screens: true, answers: ["last_save_wins", "owner_soft_delete"] }).join("\n");
    expect(settled).toContain("QUAL-two-at-once: When two people take the same thing at once, it is not given out twice.");
    expect(settled).not.toMatch(/overwritten|removed when/);
    expect(architectProductLines(plan, { screens: true, answers: ["last_save_wins"] }).join("\n")).not.toContain("overwritten");
  });

  it("name the object once", () => {
    expect(permissionWords({ action: "hide and show products", object: "products" })).toBe("hide and show products");
    expect(permissionWords({ action: "open the order board or the product management page", object: "owner pages" })).toBe("open the order board or the product management page");
    expect(permissionWords({ action: "place", object: "an order" })).toBe("place an order");
    expect(permissionWords({ action: "sign in with a password to", object: "the orders page" })).toBe("sign in with a password to the orders page");
  });
});

describe("what planning reads from it", () => {
  const plan = parseProductPlan(bakeryPlan())!;

  it("one requirement per first-version capability, rule, lifecycle and actor, and each quality line once", () => {
    const list = productRequirements(plan, facts.decisions, { screens: true });
    expect(list.map((item) => item.id)).toEqual([
      "CAP-see-products",
      "CAP-place-order",
      "CAP-mark-ready",
      "LIFE-order",
      "ACTOR-customer",
      "ACTOR-owner",
      "QUAL-screen-states",
      "QUAL-keyboard-names",
      "QUAL-double-submit",
      "QUAL-error-envelope",
    ]);
    expect(list[0]!.text).toContain("Customers see breads and cakes with their prices.");
    expect(list.find((item) => item.id === "ACTOR-customer")!.text).toContain("never asked to sign in. May: see products and prices; place an order. May not: change products.");
    expect(list.map((item) => item.text).join("\n")).not.toMatch(/ALL |M01|Pay in the app/);
    expect(productRequirements(plan, [], { screens: false }).map((item) => item.id)).not.toContain("QUAL-keyboard-names");
  });

  it("tells workers, the architect and one feature their part", () => {
    expect(permissionLines(plan)).toContain("PERMISSION-3: The customer may not change products.");
    const architect = architectProductLines(plan).join("\n");
    expect(architect).toContain("- Pay in the app: They pay in the shop");
    // A rule kept by leaving something out is told, not built.
    expect(architect).toContain("(no feature, module, endpoint or task for it):\n- There is no online payment in the app.");
    const view = featureProductView(plan, new Set(["CAP-mark-ready"]), "my words");
    expect(view.capabilities.map((item) => item.id)).toEqual(["CAP-mark-ready"]);
    expect(view.permissions.map((item) => item.actor)).toEqual(["owner"]);
    expect(view.owner_brief).toBe("my words");
  });

  it("writes PRODUCT.md with reasons, honest sources and what is still open", () => {
    const md = renderProductMd({ plan, problems: ["something is open"], sources: { D1: "Customers do not need an account" } });
    for (const part of ["## Still open in this plan", "## Version 1", "## Will not do", "## Who may do what", "If this is wrong: Times need slots", "general knowledge, not checked against a source", "- From your answer: Customers do not need an account"]) {
      expect(md).toContain(part);
    }
  });

  it("writes sources, permissions and assumptions so a person can read them", () => {
    const changed = bakeryPlan() as unknown as Loose;
    changed.capabilities[0].basis = ["D1", "D2", "D3", "D4"];
    changed.rules[0].basis = ["D2"];
    changed.permissions[0] = { ...changed.permissions[0], action: "mark ready or cancelled placed orders", object: "placed or ready orders" };
    const long = "Customers see our breads and cakes with prices, order them for pickup, and tell us a name and a phone number when they do";
    const md = renderProductMd({ plan: parseProductPlan(changed)!, problems: [], sources: { D1: long, D2: "not_applicable", D3: "owner_soft_delete", D4: long } });
    expect(md).not.toMatch(/not_applicable|owner_soft_delete/);
    expect(md.split("\n")).toContain("- From your answer: Customers see our breads and cakes with prices, order them for pickup, and tell us a name...");
    // Two answers in the same words are one line.
    expect(md.split("### ")[1]!.match(/From your answer: Customers see/g)).toHaveLength(1);
    expect(md).toContain("  - From a choice you made");
    expect(md).toMatch(/\| mark ready or cancelled placed orders \|  \| yes \|/);
    expect(md).toMatch(/\n- [^\n]+\n  - Why: [^\n]+\n  - If this is wrong: [^\n]+/);
  });
});

describe("facts from the web in PRODUCT.md", () => {
  const used = "https://example.org/slots";
  const unused = "https://example.org/other";
  const research = [
    { claim: "Pick-up times are chosen in slots.", url: used, quote: "" },
    { claim: "Shops have opening hours.", url: unused, quote: "" },
  ];
  const withSource = () => {
    const raw = bakeryPlan() as unknown as { capabilities: Record<string, unknown>[] };
    raw.capabilities[0]!["source"] = used;
    raw.capabilities[1]!["source"] = "https://invented.example/x";
    return parseProductPlan(raw, new Set([used, unused]))!;
  };

  it("names a fact at the capability it shapes and leaves out one that changed nothing", () => {
    const plan = withSource();
    expect(plan.capabilities[0]!.source).toBe(used);
    expect(plan.capabilities[1]!.source).toBeUndefined();
    const md = renderProductMd({ plan, problems: [], sources: {}, research });
    expect(md).toContain(`(looked up: <${used}>)`);
    expect(md).toContain(`- Pick-up times are chosen in slots. <${used}>`);
    expect(md).not.toContain(unused);
  });

  it("says so when nothing that was found changed the plan", () => {
    const md = renderProductMd({ plan: parseProductPlan(bakeryPlan())!, problems: [], sources: {}, research });
    expect(md).toContain("nothing found there changed this plan");
    expect(md).not.toContain(used);
  });
});
