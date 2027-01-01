// covers: AREA-PLAN — WP14: old drafts load, new keys persist and render, missing keys are repaired then fall back
import { afterEach, describe, expect, it } from "vitest";
import {
  FakeModelAdapter,
  SystemArchitectureSynthesizer,
  openArchitectureStore,
  type ArchitectureStore,
} from "../../src/system-arch/index.js";
import { skeletonKeyViolations } from "../../src/system-arch/skeleton-keys.js";
import { parseArchitectOutput } from "../../src/system-arch/architect-schema.js";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { renderArchitectureMd } from "../../src/views-export/gold-plans/render-architecture-md.js";
import { kitchenInput, kitchenJson } from "./kitchen-fixture.js";

/** The architect's raw answer, as the tests reshape it before it is read. */
interface RawList extends Record<string, unknown> {
  id?: string;
}
interface Raw {
  entities: RawList[];
  contracts: RawList[];
  feature_map: RawList[];
  env_manifest: RawList[];
  screens: RawList[];
  routes: RawList[];
  rules: unknown[];
  conventions: unknown[];
  auth: { session: string; model: string };
  [key: string]: unknown;
}

const NOW = 1_700_000_000_000;
const NOT_DECIDED = "Not decided yet — see open questions.";
const WP14_CODES = ["missing_product", "missing_quality_targets", "missing_screens", "missing_operations", "missing_open_questions"];

describe("architect WP14 keys", () => {
  let store: ArchitectureStore | undefined;

  afterEach(() => {
    store?.close();
    store = undefined;
  });

  function renderFrom(architect: ArchitectureStore): string {
    const nodes = architect.listNodes().map((node) => ({
      id: node.id,
      kind: node.kind,
      title: node.title,
      text: node.text,
      status: node.status,
      fields: { ...node.fields },
    }));
    return renderArchitectureMd(assembleGoldPlan({ nodes, draft: {}, featurePlans: [], tasks: [] }));
  }

  function synthesizer(model: FakeModelAdapter, architect: ArchitectureStore): SystemArchitectureSynthesizer {
    return new SystemArchitectureSynthesizer({ model, store: architect, now: () => NOW });
  }

  it("parses an old draft that has none of the WP14 keys", () => {
    const parsed = parseArchitectOutput(kitchenJson({ omitWp14: true }));
    expect(parsed.kind).toBe("skeleton");
    if (parsed.kind !== "skeleton") return;
    expect(parsed.skeleton.product).toBeUndefined();
    expect(parsed.skeleton.screens).toBeUndefined();
  });

  // Changed for EF_BACKEND_PLAN N2: an unknown key is removed and counted, it no longer rejects the draft.
  it("removes an unknown top-level key, and accepts a draft with the WP14 keys", () => {
    const withExtra = JSON.parse(kitchenJson()) as Record<string, unknown>;
    withExtra.unknown_key = "x";
    const cleaned = parseArchitectOutput(JSON.stringify(withExtra));
    expect(cleaned).toMatchObject({ kind: "skeleton", cleanups: { removed_unknown_key: 1 } });
    expect(cleaned.kind === "skeleton" && "unknown_key" in cleaned.skeleton).toBe(false);
    expect(parseArchitectOutput(kitchenJson()).kind).toBe("skeleton");
  });

  it("persists the WP14 keys and renders their sections", async () => {
    store = openArchitectureStore();
    const model = new FakeModelAdapter([kitchenJson()]);
    const result = await synthesizer(model, store).synthesize(kitchenInput());

    expect(result.accepted).toBe(true);
    expect(result.repairPasses).toBe(0);
    expect(store.getNode("arch:product")?.fields.arch_role).toBe("product");
    expect(store.getNode("quality:order-placement-latency")?.fields.proved_by).toBe("load test in CI");
    expect(store.getNode("screen:menu")?.fields.calls).toEqual(["contract:menu-read"]);
    expect(store.getNode("arch:operations")?.fields.rollback).toBe("Redeploy the previous tag.");

    const md = renderFrom(store);
    expect(md).toContain("Problem: Guests order from a table tablet without waiting for staff.");
    expect(md).toContain("## Not in scope\n\n- Payments and tipping");
    expect(md).toContain("| Order placement latency | 300 ms p95 | load test in CI |");
    expect(md).toContain("| /menu | Browse the menu and add items. | loading, empty, error, ready | contract:menu-read | F-Menu |");
    expect(md).toContain("- Rollback: Redeploy the previous tag.");
    expect(md).toContain("- Which card processor handles tips later? Default: Out of scope for this release.");
    expect(md).not.toContain("Not decided yet");
  });

  it("repairs a draft that left the WP14 keys out, then accepts the run", async () => {
    store = openArchitectureStore();
    const model = new FakeModelAdapter([kitchenJson({ omitWp14: true }), kitchenJson()]);
    const result = await synthesizer(model, store).synthesize(kitchenInput());

    expect(result.accepted).toBe(true);
    expect(result.repairPasses).toBe(1);
    expect(result.violations).toEqual([]);
    expect(model.calls[1]?.violations.map((item) => item.code)).toEqual(expect.arrayContaining(WP14_CODES));
    expect(renderFrom(store)).not.toContain("Not decided yet");
  });

  it("accepts a run whose WP14 keys stay missing, prints Not decided yet and adds the open questions", async () => {
    store = openArchitectureStore();
    const broken = kitchenJson({ omitWp14: true });
    const model = new FakeModelAdapter([broken, broken, broken]);
    const result = await synthesizer(model, store).synthesize(kitchenInput());

    expect(result.accepted).toBe(true);
    expect(result.repairPasses).toBe(2);
    expect(result.diagnostic).toBeNull();
    const md = renderFrom(store);
    expect(md).toContain("## Not in scope\n\nNot in scope: not decided yet — see open questions.");
    expect(md).toContain(`## Quality targets\n\n${NOT_DECIDED}`);
    expect(md).toContain(`## Screens\n\n${NOT_DECIDED}`);
    expect(md).toContain(`## Operations\n\n${NOT_DECIDED}`);
    expect(md).toContain("- Which measurable quality targets apply, and how is each one proved? Default: Not decided yet");
  });

  it("repairs a screen whose calls name no contract", async () => {
    store = openArchitectureStore();
    const bad = JSON.parse(kitchenJson()) as { screens: { calls: string[] }[] };
    bad.screens[0]!.calls = ["contract:no-such"];
    const model = new FakeModelAdapter([JSON.stringify(bad), kitchenJson()]);
    const result = await synthesizer(model, store).synthesize(kitchenInput());

    expect(result.accepted).toBe(true);
    expect(result.repairPasses).toBe(1);
    expect(model.calls[1]?.violations.map((item) => item.code)).toContain("screen_call_unresolved");
  });

  it("does not accept a screen call that stays unresolved after repair", async () => {
    store = openArchitectureStore();
    const bad = JSON.parse(kitchenJson()) as { screens: { calls: string[] }[] };
    bad.screens[0]!.calls = ["contract:no-such"];
    const broken = JSON.stringify(bad);
    const model = new FakeModelAdapter([broken, broken, broken]);
    const result = await synthesizer(model, store).synthesize(kitchenInput());

    expect(result.accepted).toBe(false);
    expect(result.diagnostic?.violations.map((item) => item.code)).toContain("screen_call_unresolved");
  });
});

describe("a password page needs a way to make the first account", () => {
  const codes = (purpose: string, extra: object[] = []): string[] => {
    const raw = JSON.parse(kitchenJson()) as { screens: object[]; auth: object };
    const screen = { route: "/login", purpose, states: ["ready"], calls: [], owner: "F-Menu" };
    raw.screens = [...raw.screens, screen, ...extra];
    const parsed = parseArchitectOutput(JSON.stringify(raw));
    if (parsed.kind !== "skeleton") throw new Error("the draft did not parse");
    return skeletonKeyViolations(parsed.skeleton).map((item) => item.code);
  };

  it("asks for one when nothing creates it", () => {
    expect(codes("Owner signs in with email and password")).toContain("account_never_created");
  });

  it("is satisfied by a set-up screen, and is silent for a sign-in without a password", () => {
    const setup = { route: "/setup", purpose: "Owner sets the password on the first visit", states: ["ready"], calls: [], owner: "F-Menu" };
    expect(codes("Owner signs in with email and password", [setup])).not.toContain("account_never_created");
    expect(codes("Owner signs in with Google")).not.toContain("account_never_created");
  });
});

describe("a sign-in needs a place for its sessions, and routes that refuse strangers", () => {
  const skeletonWith = (change: (raw: Raw) => void): string[] => {
    const raw = JSON.parse(kitchenJson());
    change(raw);
    const parsed = parseArchitectOutput(JSON.stringify(raw));
    if (parsed.kind !== "skeleton") throw new Error("the draft did not parse");
    return skeletonKeyViolations(parsed.skeleton).map((item) => item.code);
  };
  const signIn = (raw: Raw): void => {
    raw.contracts.push({ ...raw.contracts[0], id: "contract:sign-in", method: "POST", route: "/api/login", statuses: [] });
    raw.auth.session = "A cookie.";
    raw.rules = [];
    raw.conventions = [];
    for (const contract of raw.contracts) contract.statuses = [];
    raw.contracts.push({ ...raw.contracts[0], id: "contract:add-tool", method: "POST", route: "/api/tools", statuses: [] });
  };

  it("says both when neither is there", () => {
    expect(skeletonWith(signIn)).toEqual(expect.arrayContaining(["session_not_kept", "protected_routes_unchecked"]));
  });

  it("is satisfied by a signed cookie and a 401", () => {
    const codes = skeletonWith((raw) => {
      signIn(raw);
      raw.auth.session = "A signed cookie; nothing is stored.";
      raw.contracts.at(-1).statuses = [{ code: 401, when: "no session" }];
    });
    expect(codes).not.toContain("session_not_kept");
    expect(codes).not.toContain("protected_routes_unchecked");
  });

  it("names a route written with two methods", () => {
    const codes = skeletonWith((raw) => {
      raw.contracts.push({ ...raw.contracts[0], id: "contract:return", method: "POST", route: "/api/loans/{id}/return" });
      raw.conventions.push("The desk calls PATCH /api/loans/:loanId/return.");
    });
    expect(codes).toContain("route_method_disagrees");
  });
  it("names a route promised two different statuses", () => {
    const codes = skeletonWith((raw) => {
      raw.contracts.push({ ...raw.contracts[0], id: "contract:return", method: "POST", route: "/api/loans/{id}/return", statuses: [{ code: 200, when: "returned" }] });
      raw.conventions.push("POST /api/loans/{id}/return answers 204 when the tool is back.");
    });
    expect(codes).toContain("route_status_disagrees");
  });
});
