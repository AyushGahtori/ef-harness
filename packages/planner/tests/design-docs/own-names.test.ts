// covers: AREA-PLAN — the architecture document is told where the design is and sent back when it does not know it
import { describe, expect, it } from "vitest";
import { designDocumentInstruction, validateDesignDocument, buildDesignDocumentBundle } from "../../src/design-docs/index.js";
import type { GoldPlanInput } from "../../src/views-export/gold-plans/types.js";

const node = (id: string, fields: Record<string, unknown>) => ({ id, kind: id.startsWith("contract:") ? "contract" : "arch_node", title: id, text: "", status: "active", fields });
const input = {
  nodes: [
    node("screen:shop", { arch_role: "screen", route: "/", name: "Shop", purpose: "Order bread", calls: [], states: [], owner: "F-Shop" }),
    node("screen:orders", { arch_role: "screen", route: "/owner/orders", name: "Orders", purpose: "See the orders", calls: [], states: [], owner: "F-Shop" }),
    node("contract:place", { method: "POST", route: "/api/orders", producer: "F-Shop", consumers: ["F-Shop"] }),
    node("contract:products", { method: "GET", route: "/api/products", producer: "F-Shop", consumers: ["F-Shop"] }),
    node("entity:Product", { arch_role: "entity", table: "products", fields: [] }),
    node("entity:Order", { arch_role: "entity", table: "orders", fields: [] }),
  ],
  draft: undefined,
  tasks: [],
  featurePlans: [{ featureId: "F-Shop", tasks: [], integration: { id: "shop-integration", goal: "Join the shop", level: "Mid", writeScope: ["src/shop/index.ts"], dependsOn: [], taskType: "feature_integration", checks: [] } }],
} as unknown as GoldPlanInput;

const architecture = () => buildDesignDocumentBundle(input, { projectTitle: "My Bakery" }).documents[0]!;
const problems = (body: string) => validateDesignDocument("architecture", `# My Bakery\n\n${body}\n`, { names: architecture().names }).problems.join(" ");

describe("the architecture document's facts", () => {
  it("names the block the design is in, and carries the main facts itself", () => {
    const text = designDocumentInstruction(architecture());
    expect(text).toContain("<project_snapshot>");
    expect(text).not.toContain("shared project brief");
    for (const fact of ["/owner/orders", "/api/products", "products"]) expect(JSON.stringify(architecture().facts)).toContain(fact);
  });

  it("sends back a document that does not know the product's screens and data", () => {
    expect(problems("The product description was not supplied. Ordering takes a customer's order. See [the diagram](diagrams/context.mmd).")).toContain("screens, addresses and tables");
    expect(problems("A customer orders through `/api/orders`; the owner reads /owner/orders. Rows are kept in products and orders.")).not.toContain("screens, addresses and tables");
  });
});
