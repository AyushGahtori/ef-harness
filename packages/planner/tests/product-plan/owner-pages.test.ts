// covers: AREA-PLAN — strangers and a manager in one app: the manager's pages are not left open
import { describe, expect, it } from "vitest";
import { architectProductLines, renderProductMd, workerQualityLines, parseProductPlan, protectManagers, usedByOthers, validateProductPlan, type ProductPlanFacts } from "../../src/product-plan/index.js";
import { bakeryPlan } from "./bakery.js";

const facts: ProductPlanFacts = { decisions: [{ id: "D1", title: "Accounts", value: "Customers do not need an account", basis: "explicit" }], exclusions: ["no_payments"] };

const open = () => {
  const raw = bakeryPlan();
  raw.actors[1]!.signs_in = false;
  raw.assumptions.push({ text: "The owner's pages need no sign-in", why: "One shop", if_wrong: "A sign-in would be needed" });
  return parseProductPlan(raw)!;
};

describe("owner pages in an app strangers use", () => {
  it("sends back a plan that leaves them open, and accepts one that protects them", () => {
    expect(validateProductPlan(open(), facts).join(" ")).toContain('Set "signs_in": true for the owner');
    expect(validateProductPlan(parseProductPlan(bakeryPlan())!, facts)).toEqual([]);
  });

  it("protects them itself when the model will not, and says so as an assumption", () => {
    const plan = protectManagers(open(), ["An app for my bakery."]);
    expect(plan.actors.find((item) => item.name === "owner")?.signs_in).toBe(true);
    expect(plan.rules.map((item) => item.id)).toContain("RULE-owner-password");
    expect(plan.assumptions.map((item) => item.text)).toContain("The pages of the owner are protected by a password.");
    expect(plan.assumptions.map((item) => item.text)).not.toContain("The owner's pages need no sign-in");
    expect(validateProductPlan(plan, facts)).toEqual([]);
    expect(protectManagers(plan, [])).toEqual(plan);
  });

  it("lets only the computer the app runs on choose the first password", () => {
    const at = protectManagers(open(), ["Runs on the owner's own computer."]);
    expect(at.rules.find((item) => item.id === "RULE-owner-first-password")?.text).toContain("from the computer the app runs on and from nowhere else");
    expect(protectManagers(open(), ["managed_host"]).rules.map((item) => item.id)).not.toContain("RULE-owner-first-password");
  });

  it("leaves an app one person uses alone", () => {
    const raw = bakeryPlan();
    raw.actors = [{ name: "owner", wants: "to keep a list", signs_in: false }];
    raw.permissions = [{ actor: "owner", capability: "CAP-mark-ready", action: "add and change", object: "tasks", allowed: true, basis: ["D1"] }];
    const plan = parseProductPlan(raw)!;
    expect(protectManagers(plan, [])).toEqual(plan);
    expect(usedByOthers(plan)).toBe(false);
    expect(usedByOthers(open())).toBe(true);
  });
});

describe("an app others use on the owner's computer", () => {
  const plan = () => parseProductPlan(bakeryPlan())!;
  const home = ["Runs on the owner's own computer, for now."];

  it("is told to listen on the network, and PRODUCT.md says who can reach it", () => {
    expect(architectProductLines(plan(), { screens: true, answers: home }).join("\n")).toContain("A development server stays on 127.0.0.1");
    expect(workerQualityLines(plan(), { screens: true, answers: home }).join("\n")).toContain("QUAL-reachable");
    expect(renderProductMd({ plan: plan(), problems: [], sources: { D1: home[0]! } })).toContain("same Wi-Fi");
    expect(renderProductMd({ plan: plan(), problems: [], sources: { D1: home[0]! } })).toContain("npm run start");
  });

  it("is not kept to one computer by the plan's own words", () => {
    const raw = bakeryPlan();
    raw.rules.push({ id: "RULE-local", text: "The app is only reachable on this computer.", basis: ["D1"] });
    expect(validateProductPlan(parseProductPlan(raw)!, facts).join(" ")).toContain("RULE-local");
  });

});

