// covers: AREA-PLAN — plans an overview, one section per flow, and payments only when a payment flow exists
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  deriveNarrative,
  narrativeSections,
  validateNarrative,
  writeNarrative,
  knownIdsOf,
  type NarrativeFacts,
  type NarrativeNode,
  type NarrativePort,
} from "../../src/system-arch/narrative-writer.js";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
import { narrativeFactsOf } from "../../src/views-export/gold-plans/narrative.js";

const facts = (payments: boolean): NarrativeFacts => ({
  features: [{ id: "F-Auth", title: "Auth" }, { id: "F-Deck", title: "Deck" }],
  stack: [{ name: "Node", version: "22", boundary: "server" }],
  conventions: ["Errors use one envelope"],
  decisions: [{ id: "D-purpose", title: "product.purpose", text: "A swipe app for horse buyers." }],
  adrs: [{ id: "ADR-1", title: "Session cookies", choice: "Auth uses an httpOnly session cookie." }],
  flows: [
    { id: "FLOW-signup", title: "Sign up", steps: [{ actor: "visitor", action: "submits the form", contract: "C-signup", entity: "E-users" }], failureModes: ["email already used"] },
    { id: "FLOW-browse", title: "Browse deck", steps: [{ actor: "buyer", action: "opens the deck", contract: "C-deck" }], failureModes: [] },
    ...(payments ? [{ id: "FLOW-checkout", title: "Checkout", steps: [{ actor: "buyer", action: "pays for a boost", contract: "C-pay", entity: "E-orders" }], failureModes: ["card declined"] }] : []),
  ],
  entities: [
    { id: "E-users", table: "users", owner: "F-Auth", columns: [{ name: "id", type: "uuid" }, { name: "email", type: "text" }] },
    ...(payments ? [{ id: "E-orders", table: "orders", owner: "F-Deck", columns: [{ name: "id", type: "uuid" }], stateMachine: { column: "status", states: ["new", "paid"] } }] : []),
  ],
  contracts: [
    { id: "C-signup", producer: "F-Auth", route: "/api/auth/signup", method: "POST", responseType: "User", statuses: [{ code: 201, when: "created" }, { code: 409, when: "email taken" }] },
    { id: "C-deck", producer: "F-Deck", route: "/api/deck", method: "GET" },
    ...(payments ? [{ id: "C-pay", producer: "F-Deck", route: "/api/checkout", method: "POST" }] : []),
  ],
  rules: [{ id: "X-02", text: "Every query binds its values." }],
  extraIds: ["arch:conventions", "arch:topology"],
});

/** A port that answers each section from a recorded table, keyed by the section slug in the last message. */
function recordedPort(answers: Record<string, unknown[]>, calls: string[] = []): NarrativePort {
  const node = (): NarrativeNode => ({
    fork: () => node(),
    ask: async (_instruction, meta) => {
      calls.push(`ask:${meta.sectionSlug}`);
      return (answers[meta.sectionSlug]?.[0] ?? null) as Record<string, unknown> | null;
    },
    repair: async (_violations, meta) => {
      calls.push(`repair:${meta.sectionSlug}`);
      return (answers[meta.sectionSlug]?.[1] ?? null) as Record<string, unknown> | null;
    },
  });
  return { open: () => node() };
}

describe("Q08 narrative writer", () => {
  it("plans an overview, one section per flow, and payments only when a payment flow exists", () => {
    const without = narrativeSections(facts(false)).map((section) => section.slug);
    expect(without).toEqual(["overview", "flow-sign-up", "flow-browse-deck", "auth-security", "data-model", "api"]);
    const withPayments = narrativeSections(facts(true)).map((section) => section.slug);
    expect(withPayments).toContain("flow-checkout");
    expect(withPayments.at(-1)).toBe("payments");
    // A product plan without the topic: the words alone write no document.
    const planned = (on: boolean) => narrativeSections({ ...facts(true), topics: { payments: on, signIn: on } }).map((section) => section.slug);
    expect(planned(true)).toEqual(withPayments);
    expect(planned(false)).toEqual(withPayments.filter((slug) => slug !== "payments" && slug !== "auth-security"));
    // An order is not a payment.
    const orders = facts(false);
    const flow = { id: "FLOW-order", title: "Order bread", steps: [{ actor: "customer", action: "places the order" }], failureModes: [] };
    expect(narrativeSections({ ...orders, flows: [flow] }).map((section) => section.slug)).not.toContain("payments");
  });

  it("rejects a paragraph that cites nothing or cites an unknown id", () => {
    const known = knownIdsOf(facts(false));
    expect(validateNarrative({ paragraphs: [{ text: "A claim.", cites: [] }] }, known)).toMatchObject({ problems: [expect.stringContaining("cites nothing")] });
    expect(validateNarrative({ paragraphs: [{ text: "A claim.", cites: ["C-nope"] }] }, known)).toMatchObject({ problems: [expect.stringContaining("C-nope")] });
    expect(validateNarrative({ paragraphs: [{ text: "A claim.", cites: ["C-deck"] }] }, known)).toEqual({ paragraphs: [{ text: "A claim.", cites: ["C-deck"] }] });
  });

  it("uses recorded model answers, repairs an uncited paragraph by patch, and derives when it cannot", async () => {
    const good = { paragraphs: [{ text: "Visitors sign up with the form.", cites: ["FLOW-signup", "C-signup"] }] };
    const answers: Record<string, unknown[]> = {
      overview: [good],
      "flow-sign-up": [good],
      "flow-browse-deck": [{ paragraphs: [{ text: "The deck opens.", cites: [] }] }, { patch: [{ op: "replace", path: "/paragraphs/0/cites", value: ["FLOW-browse"] }] }],
      "auth-security": [{ paragraphs: [{ text: "No citation.", cites: [] }] }],
      "data-model": [good],
      api: [good],
    };
    const calls: string[] = [];
    const fallbacks: string[] = [];
    const docs = await writeNarrative({ facts: facts(false), port: recordedPort(answers, calls), onFallback: (slug) => fallbacks.push(slug) });
    const bySlug = new Map(docs.map((doc) => [doc.slug, doc]));
    expect(bySlug.get("overview")?.basis).toBe("model");
    expect(bySlug.get("flow-browse-deck")?.basis).toBe("model");
    expect(bySlug.get("flow-browse-deck")?.paragraphs[0]?.cites).toEqual(["FLOW-browse"]);
    expect(calls.filter((call) => call === "repair:flow-browse-deck")).toHaveLength(1);
    expect(bySlug.get("auth-security")?.basis).toBe("derived");
    expect(fallbacks).toEqual(["auth-security"]);
    for (const doc of docs) for (const paragraph of doc.paragraphs) expect(paragraph.cites.length).toBeGreaterThan(0);
  });

  it("takes a whole section sent again in reply to a patch request", async () => {
    const good = { paragraphs: [{ text: "The deck opens.", cites: ["FLOW-browse"] }] };
    const answers = { "flow-browse-deck": [{ paragraphs: [{ text: "The deck opens.", cites: [] }] }, good] };
    const docs = await writeNarrative({ facts: facts(false), port: recordedPort(answers) });
    expect(docs.find((doc) => doc.slug === "flow-browse-deck")?.basis).toBe("model");
  });

  it("derives a fully cited narrative offline", () => {
    const docs = deriveNarrative(facts(true));
    const known = knownIdsOf(facts(true));
    expect(docs.map((doc) => doc.slug)).toContain("payments");
    for (const doc of docs) {
      expect(doc.basis).toBe("derived");
      for (const paragraph of doc.paragraphs) {
        expect(paragraph.cites.length).toBeGreaterThan(0);
        for (const cite of paragraph.cites) expect(known.has(cite)).toBe(true);
      }
    }
  });
});

describe("Q08 rendering", () => {
  const node = (id: string, kind: string, title: string, text: string, fields: Record<string, unknown>) => ({ id, kind, title, text, status: "active", fields });
  const input = (): GoldPlanInput => ({
    nodes: [
      node("F-Auth", "feature", "Auth", "", {}),
      node("D-purpose", "decision", "product.purpose", "A swipe app for horse buyers.", { basis: "user" }),
      node("FLOW-signup", "arch_node", "Sign up", "", { arch_role: "flow", steps: [{ actor: "visitor", action: "submits the form" }], failure_modes: ["email taken"] }),
      node("FLOW-browse", "arch_node", "Browse deck", "", { arch_role: "flow", steps: [{ actor: "buyer", action: "opens the deck" }], failure_modes: [] }),
    ],
    draft: null,
    featurePlans: [],
    tasks: [],
  });

  it("writes numbered narrative sections into ARCHITECTURE.md and linked docs/*.md files (derived offline)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-narrative-"));
    dirs.push(dir);
    renderGoldPlanPack(dir, input());
    const md = fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8");
    expect(md).toContain("## Overview");
    expect(md).toContain("## Journeys");
    expect(md).toContain("### Sign up");
    expect(md).toContain("### Browse deck");
    expect(md.indexOf("## Overview")).toBeLessThan(md.indexOf("## Journeys"));
    for (const slug of ["overview", "flow-sign-up", "flow-browse-deck"]) {
      expect(md).toContain(`[docs/${slug}.md](docs/${slug}.md)`);
      expect(fs.existsSync(path.join(dir, "docs", `${slug}.md`))).toBe(true);
    }
    // The body reads clean: no inline citation markers, and every cited id is listed once under Sources.
    expect(md).not.toMatch(/_\[cites:/);
    const sources = md.slice(md.indexOf("## Sources"));
    expect(sources).toContain("`FLOW-signup`");
    expect(sources).toContain("`FLOW-browse`");
    expect(md.match(/^## Sources$/gm)).toHaveLength(1);
  });

  it("prefers stored doc_section nodes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-narrative-"));
    dirs.push(dir);
    const base = input();
    renderGoldPlanPack(dir, {
      ...base,
      nodes: [
        ...base.nodes,
        node("doc:r1:overview", "arch_node", "Overview", "", {
          arch_role: "doc_section",
          section_kind: "overview",
          slug: "overview",
          order: 1,
          narrative_basis: "model",
          paragraphs: [{ text: "STOREDTEXT from the model.", cites: ["F-Auth"] }],
        }),
      ],
    });
    const md = fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8");
    expect(md).toContain("STOREDTEXT from the model.");
    expect(fs.readFileSync(path.join(dir, "docs", "overview.md"), "utf8")).toContain("STOREDTEXT");
    expect(md).not.toContain("Flow: Sign up");
  });

  it("takes the topics from the product plan's items, when there are any", () => {
    const empty = { features: [], stack: [], conventions: [], decisions: [], adrs: [], flows: [], entities: [], contracts: [], world: { rules: [] } } as never;
    const item = (id: string, title: string, text: string) => ({ id, kind: "spec_item", title, text, status: "active", fields: { record_type: "product_plan_item" } });
    const shop = [item("CAP-order", "Order bread", "[Capability of the first version: must] then no payment is taken"), item("ACTOR-owner", "What the owner may do", "Signs in.")];
    expect(narrativeFactsOf(empty, shop).topics).toEqual({ payments: false, signIn: true });
    expect(narrativeFactsOf(empty, [item("CAP-pay", "Pay online", "[Capability of the first version: must]")]).topics).toEqual({ payments: true, signIn: false });
    const ticket = item("CAP-ticket", "Get a ticket", "Get a ticket: a visitor pays by card and gets it. [Capability of the first version: must]");
    const collect = item("CAP-collect", "Mark collected", "Mark collected: the owner marks it once the customer has paid. [Capability of the first version: must]");
    expect(narrativeFactsOf(empty, [ticket]).topics?.payments).toBe(true);
    expect(narrativeFactsOf(empty, [collect]).topics?.payments).toBe(false);
    expect(narrativeFactsOf(empty, []).topics).toBeUndefined();
  });
});
