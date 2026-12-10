// covers: AREA-PLAN — resolves plural parents
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { renderSchemaSql, resolveParentTable } from "../../src/views-export/gold-plans/render-schema-sql.js";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import type { GoldEntity, GoldPlanInput } from "../../src/views-export/gold-plans/types.js";

const col = (name: string, type = "TEXT", nullable = false, extra: Record<string, unknown> = {}) =>
  ({ name, type, nullable, ...extra }) as GoldEntity["columns"][number];
const entity = (table: string, columns: GoldEntity["columns"]): GoldEntity => ({
  id: `entity:${table}`,
  table,
  owner: "F-Platform",
  columns,
  relations: [],
});

const swipeMatch: GoldEntity[] = [
  entity("orders", [
    col("id"),
    col("user_id"),
    col("product_id"),
    col("stripe_session_id", "TEXT", true),
    col("status", "TEXT", false, { enum: ["pending", "paid", "refunded"], default: "pending" }),
    col("is_gift", "boolean"),
  ]),
  entity("order_events", [
    col("id"),
    col("order_id"),
    col("stripe_event_id", "TEXT", false, { unique: true }),
  ]),
  entity("products", [col("id"), col("city_id"), col("price_minor", "integer")]),
  entity("cities", [col("id"), col("name")]),
  entity("users", [col("id"), col("city_id", "TEXT", true), col("email", "TEXT", false, { unique: true })]),
  entity("refunds", [col("id"), col("order_id", "TEXT", false, { references: { table: "orders", column: "id", on_delete: "cascade" } })]),
  entity("categories", [col("id"), col("parent_id", "TEXT", true)]),
];

function internalIdColumns(entities: readonly GoldEntity[]): { table: string; column: string }[] {
  const tables = new Set(entities.map((e) => e.table));
  const out: { table: string; column: string }[] = [];
  for (const e of entities) {
    for (const c of e.columns) {
      if (resolveParentTable(c.name, e.table, tables) !== null) out.push({ table: e.table, column: c.name });
    }
  }
  return out;
}

describe("renderSchemaSql", () => {
  it("resolves plural parents", () => {
    const tables = new Set(["products", "cities", "boxes", "users", "categories"]);
    expect(resolveParentTable("product_id", "orders", tables)).toBe("products");
    expect(resolveParentTable("city_id", "users", tables)).toBe("cities");
    expect(resolveParentTable("box_id", "items", tables)).toBe("boxes");
    expect(resolveParentTable("stripe_event_id", "orders", tables)).toBeNull();
    expect(resolveParentTable("user_id", "users", tables)).toBeNull();
    expect(resolveParentTable("parent_id", "categories", new Set(["categories"]))).toBeNull();
  });

  it("emits real constraints and the migrations table", () => {
    const sql = renderSchemaSql(swipeMatch);
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);");
    expect(sql).toContain("product_id TEXT NOT NULL REFERENCES products(id)");
    expect(sql).toContain("city_id TEXT NOT NULL REFERENCES cities(id)");
    expect(sql).toContain("stripe_event_id TEXT NOT NULL UNIQUE");
    expect(sql).toContain("CHECK (status IN ('pending', 'paid', 'refunded'))");
    expect(sql).toContain("DEFAULT 'pending'");
    expect(sql).toContain("is_gift INTEGER NOT NULL CHECK (is_gift IN (0,1))");
    expect(sql).toContain("REFERENCES orders(id) ON DELETE CASCADE");
    expect(sql).not.toContain("stripe_session_id TEXT REFERENCES");
    expect(sql).not.toContain("-- cycle:");
  });

  it("runs in SQLite with a clean foreign key check and a REFERENCES per internal _id column", () => {
    const sql = renderSchemaSql(swipeMatch);
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    for (const { table, column } of internalIdColumns(swipeMatch)) {
      const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as { from: string }[];
      expect(fks.map((f) => f.from), `${table}.${column}`).toContain(column);
    }
    db.close();
  });

  it("falls back to input order with a cycle comment", () => {
    const sql = renderSchemaSql([
      entity("a_things", [col("id"), col("b_thing_id", "TEXT", true, { references: { table: "b_things" } })]),
      entity("b_things", [col("id"), col("a_thing_id", "TEXT", true, { references: { table: "a_things" } })]),
    ]);
    expect(sql).toContain("-- cycle:");
    new DatabaseSync(":memory:").exec(sql);
  });

  const fixture = path.resolve(__dirname, "../fixtures/swipematch/WI-PROJECT.json");
  it("has zero unresolved internal FKs on the real SwipeMatch fixture", () => {
    const checkpoint = JSON.parse(fs.readFileSync(fixture, "utf8")) as {
      stages: { architecture: { accepted: { nodes: GoldPlanInput["nodes"]; synthesis?: { lastDraftRaw?: string } } } };
    };
    const accepted = checkpoint.stages.architecture.accepted;
    const draftRaw = accepted.synthesis?.lastDraftRaw;
    const plan = assembleGoldPlan({
      nodes: accepted.nodes,
      draft: typeof draftRaw === "string" ? (JSON.parse(draftRaw) as unknown) : null,
      featurePlans: [],
      tasks: [],
    });
    expect(plan.entities.length).toBeGreaterThanOrEqual(15);
    const sql = renderSchemaSql(plan.entities);
    expect(sql).not.toContain("-- cycle:");
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    for (const { table, column } of internalIdColumns(plan.entities)) {
      const fks = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as { from: string }[];
      expect(fks.map((f) => f.from), `${table}.${column}`).toContain(column);
    }
    db.close();
  });
});
