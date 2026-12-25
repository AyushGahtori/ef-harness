// covers: AREA-DAEMON-FEAT — a small app's endpoints are asked only for the HTTP statuses that can happen there
import { MatrixGeneratorRegistry, readyReadiness, type SettledProjectGraph } from "@ef-harness/spec-expansion";
import { describe, expect, it } from "vitest";
import { buildArchitectureRequirements, universalRuleLines, workerRuleLines } from "../../src/pipeline/pipeline-planning-inputs.js";
import { parseProductPlan } from "@ef-harness/planner";
import { bakeryPlan } from "../../../../packages/planner/tests/product-plan/bakery.js";
import { pruneUnreachableStatuses } from "../../src/pipeline/spec-expansion-reachable.js";

const node = (nodeId: string, kind: string, attrs: Record<string, unknown> = {}) =>
  ({ nodeId, kind, title: nodeId, touches: kind === "endpoint" ? ["route"] : [], featureId: "feature.project", attrs }) as never;

const GRAPH = {
  projectId: "p",
  profile: "web_saas",
  touches: ["route"],
  nodes: [
    node("feature.project", "feature"),
    node("role.visitor", "role", { unauthenticated: true }),
    node("role.owner", "role"),
    node("endpoint.list_orders", "endpoint", { method: "GET", path: "/api/orders" }),
    node("endpoint.create_order", "endpoint", { method: "POST", path: "/api/orders" }),
    node("endpoint.update_order", "endpoint", { method: "PUT", path: "/api/orders/:id" }),
  ],
  transitions: [],
  readiness: readyReadiness(),
} as unknown as SettledProjectGraph;

function live(said: string): string[] {
  const run = pruneUnreachableStatuses(new MatrixGeneratorRegistry().generate(GRAPH), GRAPH, said);
  return run.rawCells.filter((cell) => cell.matrixId === "M04" && !cell.notApplicable).map((cell) => `${cell.axisA} ${cell.axisB}`);
}

describe("M04 for a small app", () => {
  it("keeps what can happen: no sign-in means no 401 or 403, and a list has nothing to reject or miss", () => {
    const kept = live("A cake order form and my order list. single_role");
    expect(kept.filter((cell) => /\/(401|403|422|429)$/.test(cell))).toEqual([]);
    expect(kept.filter((cell) => cell.startsWith("role.visitor"))).toEqual([]);
    const of = (id: string) => kept.filter((cell) => cell.includes(`${id}/`)).map((cell) => cell.split(`${id}/`)[1]).sort();
    expect(of("list_orders")).toEqual(["200/201", "500"]);
    expect(of("create_order")).toEqual(["200/201", "400", "500"]);
    expect(of("update_order")).toEqual(["200/201", "400", "404", "409", "500"]);
  });

  it("keeps sign-in and rate limit statuses when the app has them, and everything for a larger app", () => {
    const signedIn = live("Staff sign in with a password, and limit too many tries with a rate limit.");
    for (const status of ["/401", "/403", "/429"]) expect(signedIn.some((cell) => cell.endsWith(status)), status).toBe(true);
    const all = new MatrixGeneratorRegistry().generate(GRAPH).rawCells.filter((cell) => cell.matrixId === "M04" && !cell.notApplicable);
    expect(live("A B2B SaaS for many shops")).toHaveLength(all.length);
  });
});

describe("the rules that reach the planner and the workers", () => {
  const rules = [
    { id: "rule:M04:200", text: "ALL http|200 => success" },
    { id: "rule:M04:401", text: "ALL http|401 => not_applicable" },
  ];

  it("name each rule once and none that says a case does not happen", () => {
    expect(universalRuleLines(rules, rules)).toEqual(["rule:M04:200: ALL http|200 => success"]);
    const spec = {
      requirements: rules.map((rule) => ({ id: rule.id, text: rule.text, earsText: rule.text, basis: "derived" })),
      cells: [],
      workItemId: "w",
    };
    expect(buildArchitectureRequirements(spec as never).map((requirement) => requirement.text)).toEqual(["ALL http|200 => success"]);
  });

  it("with a product plan, takes who may do what and the requirements from the plan, not from the matrices", () => {
    const matrix = [...rules, { id: "rule:M01:ea|admin|normal|read:allow|", text: "ALL ea|admin|normal|read => allow" }];
    const spec = { requirements: [], cells: [], decisions: [], profile: "web_saas", workItemId: "w", rules: matrix, productPlan: parseProductPlan(bakeryPlan())! };
    const lines = workerRuleLines(spec as never, matrix);
    expect(lines.join("\n")).not.toMatch(/ALL |rule:M\d/);
    expect(lines.join("\n")).toContain("QUAL-error-envelope:");
    expect(lines.join("\n")).toContain("QUAL-signed-in:");
    expect(lines.join("\n")).toContain("QUAL-moves:");
    expect(lines).toContain("PERMISSION-2: The customer may place an order.");
    expect(lines.join("\n")).not.toContain("ALL ea|");
    const list = buildArchitectureRequirements(spec as never, ["no_payments"]);
    expect(list.map((item) => item.id)).not.toContain("RULE-pay-in-shop");
    expect(lines.join("\n")).toContain("RULE-pay-in-shop: ");
    expect(list.map((item) => item.text).join("\n")).not.toContain("ALL ");
  });
});
