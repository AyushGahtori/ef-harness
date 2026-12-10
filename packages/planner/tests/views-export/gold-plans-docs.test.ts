// covers: AREA-PLAN — writes real feature specs, a master plan with a waves table, and diagrams with edges
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";
import type { MasterPlan } from "../../src/master-plan/types.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const features = ["F-Platform", "F-Auth", "F-Deck", "F-Checkout"];
const node = (id: string, kind: string, title: string, text: string, fields: Record<string, unknown> = {}) => ({
  id,
  kind,
  title,
  text,
  status: "active",
  fields,
});

function check(id: string, input: string) {
  return { id, kind: "api", entryPoint: "tests/x.spec.ts", exportName: "", example: { input, expected: "200", assertion: "expect(res.status).toBe(200)" } };
}

function build(): GoldPlanInput {
  const contracts = [
    node("contract:session", "contract", "session", "", { owner: "F-Auth", consumers: ["F-Deck", "F-Checkout"], route: "GET /api/session", schema_text: "type Session = { id: string }" }),
    node("contract:deck-cards", "contract", "deck cards", "", { owner: "F-Deck", consumers: ["F-Checkout"], route: "GET /api/deck", schema_text: "type DeckCard = { id: string }" }),
    node("contract:store", "contract", "store", "", { owner: "F-Platform", consumers: ["F-Auth", "F-Deck", "F-Checkout"], schema_text: "interface Store {}" }),
    node("contract:checkout", "contract", "checkout", "", { owner: "F-Checkout", consumers: [], route: "POST /api/checkout", schema_text: "type Checkout = {}" }),
  ];
  const entities = features.map((f) =>
    node(`entity:${f}`, "entity", `${f.slice(2).toLowerCase()}s`, "", {
      arch_role: "entity",
      table: `${f.slice(2).toLowerCase()}s`,
      owner: f,
      columns: [{ name: "id", type: "TEXT", nullable: false }, { name: "name", type: "TEXT", nullable: false }],
    }),
  );
  const decisions = [
    node("product.purpose", "decision", "Product purpose", "SwipeMatch helps shoppers swipe through products and buy the ones they match with."),
    node("product.audience", "decision", "Audience", "Casual online shoppers on phones."),
  ];
  const plans = features.map((f, index) => ({
    featureId: f,
    tasks: [0, 1, 2].map((n) => ({
      id: `${f}-leaf-${String(n)}`,
      goal: `${f} leaf ${String(n)}`,
      level: n === 0 ? "Junior" : "Mid",
      writeScope: [`src/features/${f}/${String(n)}/**`],
      dependsOn: index > 0 && n === 0 ? [`${features[index - 1]}-int`] : [],
      taskType: "leaf",
      checks: [check(`CHK-${f}-${String(n)}`, "GET works")],
    })),
    integration: {
      id: `${f}-int`,
      goal: `Integrate ${f}`,
      level: "Senior",
      writeScope: [`src/features/${f}/index.ts`],
      dependsOn: [0, 1, 2].map((n) => `${f}-leaf-${String(n)}`),
      taskType: "feature_integration",
      checks: [],
    },
    journeyCheck: check(`J-${f}`, `${f} journey happy path`),
  }));
  const master = {
    schema: "master-planner@1",
    features: features.map((f, i) => ({ id: f, title: `${f.slice(2)} feature`, dependsOn: i === 0 ? [] : [features[i - 1]] })),
    waves: features.map((f, i) => ({ index: i + 1, kind: "feature", featureIds: [f], dependsOn: [] })),
    completionWave: { id: "completion", kind: "completion", index: 5, dependsOn: [] },
    phase0: [{ id: "P0.1", title: "Scaffold", stage: "serial", dependsOn: [], level: "Junior", writeScope: ["package.json"], steps: ["a", "b"], expectedOutputs: ["package.json"], refs: [] }],
    allocation: { currency: "usd", totalUnits: 1000n, paperworkUnits: 200n, buildUnits: 800n, envelopes: {}, buckets: [] },
  } as unknown as MasterPlan;
  return { nodes: [...contracts, ...entities, ...decisions], draft: {}, featurePlans: plans, tasks: [], masterPlan: master };
}

describe("gold plan docs", () => {
  it("writes real feature specs, a master plan with a waves table, and diagrams with edges", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-docs-"));
    dirs.push(dir);
    renderGoldPlanPack(dir, build());
    for (const f of features) {
      const body = fs.readFileSync(path.join(dir, "features", `${f}.md`), "utf8");
      expect(Buffer.byteLength(body), f).toBeGreaterThan(1024);
      expect(body).toContain("## Journey check");
      expect(body).toContain("## Seams");
      expect(body).toMatch(/\| Task \d{3} \(/);
    }
    const master = fs.readFileSync(path.join(dir, "master-plan.md"), "utf8");
    expect(master).toContain("| Wave | Features | Tasks | Task range |");
    expect(master).toContain("## Critical path");
    expect(master).toMatch(/- Budget: \$\d+\.\d{2} \(paperwork \$\d+\.\d{2}, build \$\d+\.\d{2}\)\./);

    const overview = fs.readFileSync(path.join(dir, "diagrams", "architecture-overview.mmd"), "utf8");
    const edges = overview.split("\n").filter((line) => line.includes("-->"));
    expect(edges.length).toBeGreaterThan(10);
    expect(overview.split("\n").length).toBeLessThan(250);

    const graph = fs.readFileSync(path.join(dir, "diagrams", "dependency-graph.mmd"), "utf8");
    expect(graph.match(/subgraph wave/g)?.length).toBeGreaterThanOrEqual(5);
    expect(graph).toContain("TF_Platform_int --> TF_Auth_leaf_0");
  });

  it("prints producer, consumers and route on their own lines, opens with a real overview", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-arch-"));
    dirs.push(dir);
    renderGoldPlanPack(dir, build());
    const md = fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8");
    const api = fs.readFileSync(path.join(dir, "docs", "api.md"), "utf8");
    expect(api).toContain("Producer: F-Auth\n\nConsumers: F-Deck, F-Checkout\n\nRoute: `GET /api/session`");
    expect(api).not.toMatch(/Producer:\s*\n/);
    expect(md).toContain("Purpose: SwipeMatch helps shoppers");
    expect(md).toContain("Audience: Casual online shoppers on phones.");
    expect(md).toContain("| Id | Risk |");
  });
});

describe("gold plan docs: rich architect schema", () => {
  it("renders constraints, the typed contract, a stateDiagram-v2, flows and a risk mitigation column", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gold-rich-"));
    dirs.push(dir);
    const input = build();
    const nodes = input.nodes.map((n) => {
      if (n.id === "entity:F-Checkout") {
        return {
          ...n,
          fields: {
            ...n.fields,
            columns: [
              { name: "id", type: "TEXT", nullable: false, unique: true },
              { name: "status", type: "TEXT", nullable: false, default: "open", enum: ["open", "paid"] },
              { name: "deck_id", type: "TEXT", nullable: false, references: { table: "decks", column: "id", on_delete: "cascade" } },
            ],
            indexes: [{ columns: ["deck_id"] }],
            state_machine: {
              column: "status",
              states: ["open", "paid"],
              transitions: [{ from: "open", to: "paid", trigger: "payment captured", guard: "total > 0" }],
            },
          },
        };
      }
      if (n.id === "contract:checkout") {
        return {
          ...n,
          fields: {
            ...n.fields,
            method: "POST",
            route: "/api/checkout",
            request_type: "type CheckoutReq = { cartId: string }",
            statuses: [{ code: 402, error_code: "PAYMENT_FAILED", when: "card declined" }],
          },
        };
      }
      return n;
    });
    nodes.push(
      node("arch:risks", "arch_node", "risks", "", {
        arch_role: "risk",
        risks: [{ id: "risk:pay", text: "Double charge", impact: "Refunds", mitigation: "Idempotency key", owner_feature: "F-Checkout" }],
      }),
      node("flow:buy", "arch_node", "Buy", "", {
        arch_role: "flow",
        steps: [{ actor: "Shopper", action: "pays", contract: "contract:checkout" }],
        failure_modes: ["Card declined"],
      }),
    );
    renderGoldPlanPack(dir, { ...input, nodes });
    const data = fs.readFileSync(path.join(dir, "docs", "data-model.md"), "utf8");
    const api = fs.readFileSync(path.join(dir, "docs", "api.md"), "utf8");
    const md = fs.readFileSync(path.join(dir, "ARCHITECTURE.md"), "utf8");
    expect(data).toContain("| Column | Type | Nullable | Constraints |");
    expect(data).toContain("references decks(id) on delete cascade");
    expect(data).toContain("one of open, paid");
    expect(data).toContain("stateDiagram-v2");
    expect(data).toContain("open --> paid: payment captured [total > 0]");
    expect(api).toContain("Route: `POST /api/checkout`");
    expect(api).toContain("type CheckoutReq");
    expect(api).toContain("| 402 | PAYMENT_FAILED | card declined |");
    expect(md).toContain("| Id | Risk | Impact | Mitigation | Owner |");
    expect(md).toContain("Idempotency key");
    expect(md).toContain("## Journeys");
  });
});
