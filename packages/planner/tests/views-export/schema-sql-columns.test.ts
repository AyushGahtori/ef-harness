// covers: AREA-PLAN — schema.sql enforces what the architect wrote on a column, and never stores a note as a value
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { renderGoldPlanPack } from "../../src/views-export/gold-plans/index.js";
import { renderSchemaSql, renderSchemaSqlWithReport } from "../../src/views-export/gold-plans/render-schema-sql.js";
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
    expect(sql).not.toMatch(/DEFAULT '(?:server-generated|now)/);
    expect(sql).toContain("-- the app sets orders.order_number: server-generated: 6 random letters");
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

  it("writes the limit of a stored entity into schema.sql", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ef-schema-"));
    const nodes = [{ id: "entity:Note", kind: "entity", title: "notes", text: "", status: "active", fields: { arch_role: "entity", table: "notes", owner: "F-Notes", columns: [{ name: "body", type: "text", nullable: false, max_length: 80 }] } }];
    renderGoldPlanPack(dir, { nodes: nodes as never, draft: {} as never, featurePlans: [], tasks: [] });
    expect(readFileSync(path.join(dir, "schema.sql"), "utf8")).toContain("CHECK (length(body) <= 80)");
    rmSync(dir, { recursive: true, force: true });
  });

  it("the database refuses a text longer than its column allows", () => {
    const sql = renderSchemaSql([
      { owner: "F-Orders", relations: [], id: "entity:Order", table: "orders", columns: [{ name: "id", type: "text", nullable: false }, { name: "note", type: "text", nullable: true, max_length: 5 }, { name: "count", type: "integer", nullable: true, max_length: 2 }] } as unknown as GoldEntity,
    ]);
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    const add = (id: string, note: string | null): unknown => db.prepare("INSERT INTO orders (id, note, count) VALUES (?, ?, 1234)").run(id, note);
    add("o1", "12345");
    add("o2", null);
    expect(() => add("o3", "123456")).toThrow(/CHECK/);
    db.close();
  });

  it("real default texts, dates and times reach the table, and notes do not", () => {
    const column = (name: string, type: string, value: string, nullable = false) => ({ name, type, nullable, default: value });
    const sql = renderSchemaSql([
      {
        id: "entity:Settings",
        table: "settings",
        owner: "F-Shop",
        relations: [],
        columns: [
          { name: "id", type: "text", nullable: false },
          column("shop_name", "text", "'My Bakery'"),
          column("title", "text", "\"Untitled list\""),
          column("opens_at", "text", "09:00"),
          column("closes_at", "time", "18:00"),
          column("first_day", "date", "2026-01-01"),
          column("currency", "text", "EUR"),
          column("saved_at", "timestamp", "now", true),
          column("share_code", "text", "uuid()", true),
          column("made_on", "date", "today", true),
          column("total", "integer", "computed from the items", true),
        ],
      } as unknown as GoldEntity,
    ]);
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    db.exec("INSERT INTO settings (id) VALUES ('1')");
    expect({ ...db.prepare("SELECT * FROM settings").get() }).toEqual({
      id: "1", shop_name: "My Bakery", title: "Untitled list", opens_at: "09:00", closes_at: "18:00", first_day: "2026-01-01", currency: "EUR",
      saved_at: null, share_code: null, made_on: null, total: null,
    });
    db.close();
  });
});

describe("a default written in words", () => {
  const sql = (value: string) => renderSchemaSqlWithReport([{ id: "ENT-o", table: "orders", owner: "f", columns: [{ name: "id", type: "text", nullable: false }, { name: "c", type: "text", nullable: false, default: value }] }] as readonly GoldEntity[]).sql;

  it.each(["the current date", "the signed-in user", "id of the signed-in user", "6 random letters", "the shop's opening time", "a new id"])("is a note, not a stored value: %s", (value) => {
    expect(sql(value)).not.toContain("DEFAULT");
  });

  it.each([["'open'", "DEFAULT 'open'"], ["\"not yet\"", "DEFAULT 'not yet'"], ["open", "DEFAULT 'open'"]])("%s is the value", (value, expected) => {
    expect(sql(value)).toContain(expected);
  });
});
