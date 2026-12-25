// covers: AREA-PLAN — an app is not made to have what it does not need: no sign-in parts where nobody signs in
import { afterEach, describe, expect, it } from "vitest";
import { FakeModelAdapter, SystemArchitectureSynthesizer, openArchitectureStore, type ArchitectureStore } from "../../src/system-arch/index.js";
import { parseArchitectOutput } from "../../src/system-arch/architect-schema.js";
import { buildSynthesisInput } from "../../src/system-arch/synthesizer.js";
import { withoutEmptyFeatures } from "../../src/system-arch/not-needed.js";
import { kitchenInput, kitchenJson, kitchenSkeleton } from "./kitchen-fixture.js";

let store: ArchitectureStore | undefined;
afterEach(() => {
  store?.close();
  store = undefined;
});

const base = kitchenInput();
const input = {
  ...base,
  noSignIn: true,
  product: ["owner (no account): keeps the menu"],
  requirements: [...base.requirements, ...["CAP-order", "RULE-saved"].map((id) => ({ ...base.requirements[0]!, id, title: id, text: `${id} holds.` }))],
};

/** The kitchen design, plus a feature that serves no capability: it only owns the sign-in the schema asked for. */
function draft(): string {
  const value = JSON.parse(kitchenJson()) as { feature_map: { id: string; title: string; depends_on: string[]; requirements: string[]; owns: string[] }[]; contracts: { id: string; producer: string }[] };
  value.feature_map[0]!.requirements.push("CAP-order");
  value.feature_map.push({ id: "F-Foundation", title: "Foundation", depends_on: [], requirements: ["RULE-saved"], owns: [] });
  value.feature_map[0]!.depends_on.push("F-Foundation");
  for (const contract of value.contracts) if (contract.id === "contract:auth-session") contract.producer = "F-Foundation";
  const signIn = (value.contracts as { id: string; route?: string }[]).find((contract) => contract.id === "contract:auth-session")!;
  signIn.route = "/api/session";
  // Weighed decisions and covered risks, so that no repair is asked for them here.
  const more = value as unknown as { adrs: Record<string, unknown>[]; risks: Record<string, unknown>[]; contracts: { id: string }[]; entities: { id: string }[] };
  for (const adr of more.adrs) Object.assign(adr, { other_options: [{ option: "A hosted database", why_not: "Somebody would pay and run it" }], worse: "One machine holds all of it", rethink_when: "A second kitchen joins" });
  more.risks.push({ id: "risk:open", text: "Strangers send made-up data", mitigation: "Accepted: nothing stops it", covers: [...more.contracts, ...more.entities].map((one) => one.id).filter((id) => id !== "contract:auth-session") });
  (value as unknown as { routes: unknown[] }).routes.push({ kind: "http_route", value: "/api/session", owner: "F-Foundation" });
  return JSON.stringify(value);
}

describe("an app without a sign-in", () => {
  it("is told what the starter already has, before it designs", () => {
    expect(buildSynthesisInput(input)).toContain("Design no component, contract, rule or feature whose work is only to provide one of these.");
    expect(buildSynthesisInput(input)).toContain("db/app.sqlite");
  });

  it("is asked for none", () => {
    expect(buildSynthesisInput(input)).toContain('"auth": { "model": "none", "reason"');
    expect(buildSynthesisInput(kitchenInput())).not.toContain('"model": "none"');
    const value = JSON.parse(kitchenJson()) as Record<string, unknown>;
    value["auth"] = { model: "none", reason: "One person, on their own computer." };
    value["contracts"] = (value["contracts"] as { id: string }[]).filter((contract) => contract.id !== "contract:auth-session");
    const parsed = parseArchitectOutput(JSON.stringify(value));
    expect(parsed.kind === "invalid" ? parsed.violations.map((item) => item.message) : parsed.kind).toBe("skeleton");
  });

  it("has no sign-in contract, node or feature, whatever the model writes", async () => {
    store = openArchitectureStore();
    const result = await new SystemArchitectureSynthesizer({ model: new FakeModelAdapter([draft(), "{}", "{}", "{}"]), store, now: () => 1 }).synthesize(input);
    expect(result.violations).toEqual([]);
    const ids = store.listNodes().filter((node) => node.status === "active").map((node) => node.id);
    expect(ids).not.toContain("contract:auth-session");
    expect(ids).not.toContain("arch:auth");
    expect(ids).not.toContain("F-Foundation");
    expect(JSON.stringify(store.listNodes().map((node) => node.fields))).not.toContain("auth-session");
    expect(store.listEdges().filter((edge) => edge.dst === "RULE-saved" || edge.src === "RULE-saved").length).toBeGreaterThan(0);
  });

  it("stays as it was where someone signs in", async () => {
    store = openArchitectureStore();
    await new SystemArchitectureSynthesizer({ model: new FakeModelAdapter([kitchenJson()]), store, now: () => 1 }).synthesize(kitchenInput());
    expect(store.getNode("arch:auth")).toBeDefined();
    expect(store.getNode("contract:auth-session")).toBeDefined();
  });
});

describe("a feature that goes", () => {
  it("hands on what it depended on", () => {
    const feature = (id: string, depends_on: string[], requirements: string[] = []) => ({ id, title: id, depends_on, requirements, owns: [] });
    const made = withoutEmptyFeatures({
      ...kitchenSkeleton(),
      entities: [],
      contracts: [],
      screens: [],
      routes: [],
      events: [],
      feature_map: [feature("F-Store", [], ["CAP-a"]), feature("F-Gone", ["F-Store"]), feature("F-Also", ["F-Gone"]), feature("F-Page", ["F-Also"], ["CAP-b"])],
    });
    expect(made.feature_map.map((item) => [item.id, item.depends_on])).toEqual([["F-Store", []], ["F-Page", ["F-Store"]]]);
  });
});
