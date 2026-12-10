// covers: AREA-PLAN — schema.sql keeps unique keys, state lists and declared indexes
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { renderSchemaSqlWithReport } from "../../src/views-export/gold-plans/render-schema-sql.js";
import type { GoldEntity } from "../../src/views-export/gold-plans/types.js";

const col = (name: string, type = "TEXT", nullable = false, extra: Record<string, unknown> = {}) =>
  ({ name, type, nullable, ...extra }) as GoldEntity["columns"][number];

const entity = (table: string, columns: GoldEntity["columns"], extra: Partial<GoldEntity> = {}): GoldEntity => ({
  id: `entity:${table}`,
  table,
  owner: "F-Platform",
  columns,
  relations: [],
  ...extra,
});

const accounts = entity(
  "accounts",
  [col("id"), col("email"), col("status"), col("lane_id"), col("item_key")],
  {
    indexes: [{ columns: ["email"], unique: true }],
    uniqueTogether: [["lane_id", "item_key"]],
    stateMachine: {
      column: "status",
      states: ["pending", "paid"],
      transitions: [{ from: "pending", to: "paid", trigger: "order.paid" }],
    },
  },
);

describe("renderSchemaSqlWithReport constraints", () => {
  it("emits the state CHECK, the unique index and the unique-together index", () => {
    const { sql, skippedIndexes } = renderSchemaSqlWithReport([accounts]);
    expect(sql).toContain("status TEXT NOT NULL CHECK (status IN ('pending', 'paid'))");
    expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_email ON accounts(email);");
    expect(sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS ux_accounts_lane_id_item_key ON accounts(lane_id, item_key);");
    expect(skippedIndexes).toEqual([]);
  });

  it("loads into SQLite: a duplicate row and a bad status both throw, a good row loads", () => {
    const { sql } = renderSchemaSqlWithReport([accounts]);
    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    const insert = db.prepare("INSERT INTO accounts (id, email, status, lane_id, item_key) VALUES (?, ?, ?, ?, ?)");
    insert.run("a1", "a@example.com", "pending", "lane-1", "item-1");
    expect(() => insert.run("a2", "a@example.com", "pending", "lane-2", "item-2")).toThrow(/UNIQUE/);
    expect(() => insert.run("a3", "b@example.com", "pending", "lane-1", "item-1")).toThrow(/UNIQUE/);
    expect(() => insert.run("a4", "c@example.com", "shipped", "lane-3", "item-3")).toThrow(/CHECK/);
    insert.run("a5", "d@example.com", "paid", "lane-1", "item-2");
    expect(db.prepare("SELECT COUNT(*) AS n FROM accounts").get()).toEqual({ n: 2 });
    db.close();
  });

  it("skips and reports an index that names a missing column, and still loads", () => {
    const broken = entity("accounts_broken", [col("id"), col("email")], {
      indexes: [{ columns: ["nickname"] }, { columns: ["email"] }],
    });
    const { sql, skippedIndexes } = renderSchemaSqlWithReport([broken]);
    expect(skippedIndexes).toHaveLength(1);
    expect(skippedIndexes[0]).toContain("no column nickname");
    expect(sql).toContain("-- skipped index: accounts_broken(nickname): no column nickname");
    expect(sql).not.toMatch(/CREATE (UNIQUE )?INDEX[^\n]*nickname/);
    expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_accounts_broken_email ON accounts_broken(email);");
    new DatabaseSync(":memory:").exec(sql);
  });

  it("collapses duplicate column lists, with unique winning", () => {
    const dup = entity("tokens", [col("id"), col("holder_id"), col("scope")], {
      indexes: [{ columns: ["holder_id", "scope"] }],
      uniqueTogether: [["holder_id", "scope"]],
    });
    const { sql } = renderSchemaSqlWithReport([dup]);
    const indexLines = sql.split("\n").filter((line) => line.includes("holder_id, scope") || line.includes("holder_id_scope"));
    expect(indexLines).toEqual(["CREATE UNIQUE INDEX IF NOT EXISTS ux_tokens_holder_id_scope ON tokens(holder_id, scope);"]);
  });

  it("reads state machine states written as objects, so the CHECK is still emitted", () => {
    const plan = assembleGoldPlan({
      nodes: [
        {
          id: "entity:orders",
          kind: "entity",
          title: "orders",
          text: "",
          status: "active",
          fields: {
            arch_role: "entity",
            table: "orders",
            owner: "F-Core",
            columns: [col("id"), col("status")],
            state_machine: { column: "status", states: [{ name: "pending" }, { name: "paid" }], transitions: [] },
          },
        },
      ],
      draft: null,
      featurePlans: [],
      tasks: [],
    });
    expect(plan.entities[0]?.stateMachine?.states).toEqual(["pending", "paid"]);
    expect(renderSchemaSqlWithReport(plan.entities).sql).toContain("CHECK (status IN ('pending', 'paid'))");
  });

  it("gives every index a schema-unique lowercase name, with a counter on a clash", () => {
    const clash = entity("items", [col("id"), col("a"), col("b_c"), col("a_b"), col("c")], {
      indexes: [{ columns: ["a", "b_c"] }, { columns: ["a_b", "c"] }],
    });
    const { sql } = renderSchemaSqlWithReport([clash]);
    expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_items_a_b_c ON items(a, b_c);");
    expect(sql).toContain("CREATE INDEX IF NOT EXISTS idx_items_a_b_c_2 ON items(a_b, c);");
    const names = [...sql.matchAll(/INDEX IF NOT EXISTS (\S+) ON/g)].map((match) => match[1] as string);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9_]+$/);
    new DatabaseSync(":memory:").exec(sql);
  });
});
