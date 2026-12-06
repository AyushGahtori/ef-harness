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
    expect(master).toContain("usd units");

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
    expect(md).toContain("Producer: F-Auth\n\nConsumers: F-Deck, F-Checkout\n\nRoute: `GET /api/session`");
    expect(md).not.toMatch(/Producer:\s*\n/);
    expect(md).toContain("Purpose: SwipeMatch helps shoppers");
    expect(md).toContain("Audience: Casual online shoppers on phones.");
    expect(md).toContain("| Id | Risk |");
  });
});
