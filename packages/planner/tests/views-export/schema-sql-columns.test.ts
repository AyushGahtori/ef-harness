// covers: AREA-PLAN — schema.sql enforces what the architect wrote on a column, and never stores a note as a value
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { renderSchemaSql } from "../../src/views-export/gold-plans/render-schema-sql.js";
import type { GoldEntity } from "../../src/views-export/gold-plans/types.js";

const columns = [
  { name: "id", type: "text", nullable: false, unique: true },
  { name: "order_key", type: "text", nullable: true, unique: true },
  { name: "order_number", type: "text", nullable: false, unique: true, default: "server-generated: 6 random letters" },
  { name: "status", type: "text", nullable: false, default: "placed", enum: ["placed", "ready"] },
  { name: "product_ref", type: "text", nullable: false, references: { table: "product", column: "id", onDelete: "restrict" } },
  { name: "created_at", type: "text", nullable: false, default: "now" },
];

describe("schema.sql columns", () => {
  it("the database refuses a doubled key, an unknown status and an unknown product, and gets no note as a value", () => {
    const base = { owner: "F-Orders", relations: [] };
    const sql = renderSchemaSql([
      { ...base, id: "entity:Order", table: "orders", columns } as unknown as GoldEntity,
      { ...base, id: "entity:Product", table: "product", columns: [{ name: "id", type: "text", nullable: false }] },
    ]);
    expect(sql).not.toMatch(/server-generated|DEFAULT 'now'/);
    expect(sql).toContain("REFERENCES product(id) ON DELETE RESTRICT");
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    db.exec("INSERT INTO product (id) VALUES ('p1')");
    const add = (id: string, key: string, status: string | null, product: string): unknown =>
      status === null
        ? db.prepare("INSERT INTO orders (id, order_key, order_number, product_ref, created_at) VALUES (?, ?, ?, ?, 't')").run(id, key, id, product)
        : db.prepare("INSERT INTO orders (id, order_key, order_number, status, product_ref, created_at) VALUES (?, ?, ?, ?, ?, 't')").run(id, key, id, status, product);
    add("o1", "k1", null, "p1");
    expect(db.prepare("SELECT status FROM orders").get()).toEqual({ status: "placed" });
    expect(() => add("o2", "k1", "placed", "p1")).toThrow(/UNIQUE/);
    expect(() => add("o3", "k3", "lost", "p1")).toThrow(/CHECK/);
    expect(() => add("o4", "k4", "placed", "nothing")).toThrow(/FOREIGN KEY/);
    db.close();
  });
});
