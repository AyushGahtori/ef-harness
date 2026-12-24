// covers: AREA-PIPELINE — a column keeps its unique key, allowed values, default and parent table when planning saves its table again
import { describe, expect, it } from "vitest";
import { planningEntityFromNode } from "../../src/pipeline/pipeline-planning-inputs.js";

const columns = [
  { name: "id", type: "text", nullable: false, unique: true },
  { name: "order_key", type: "text", nullable: true, unique: true },
  { name: "order_number", type: "text", nullable: false, unique: true, default: "server-generated: 6 random letters" },
  { name: "status", type: "text", nullable: false, default: "placed", enum: ["placed", "ready"] },
  { name: "product_ref", type: "text", nullable: false, references: { table: "product", column: "id", on_delete: "restrict" } },
  { name: "created_at", type: "text", nullable: false, default: "now" },
];

describe("planned columns", () => {
  it("the copy the planning step saves back holds everything the architect wrote", () => {
    const node = { id: "entity:Order", kind: "arch_node", title: "orders", text: "", fields: { arch_role: "entity", owner: "F-Orders", table: "orders", columns } };
    const entity = planningEntityFromNode(node as unknown as Parameters<typeof planningEntityFromNode>[0], new Set(["F-Orders"]), "F-Orders");
    expect(entity.columns).toEqual(columns);
  });
});
