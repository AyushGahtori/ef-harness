// covers: AREA-DB — durable turns, run claims and ef_links migrations (durable turns, claims, links)
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalAssetAbsolute } from "@ef-harness/shared-contracts";
import { productionMigrations } from "../../src/migrations/production.js";
import { validateMigrationRegistry } from "../../src/migrations/registry.js";
import { globalEfLinksMigration, stateDurableTurnsMigration } from "../../src/migrations/durable-turns.js";
import { scalar, withConnection, withDir } from "./fixture.js";

describe("durable turns, run claims and ef_links migrations (durable turns, claims, links)", () => {
  it("are registered and pass registry validation", () => {
    expect(() => validateMigrationRegistry(productionMigrations)).not.toThrow();
    expect(stateDurableTurnsMigration.version).toBe(4);
    expect(globalEfLinksMigration.version).toBe(3);
    expect(productionMigrations).toContain(stateDurableTurnsMigration);
    expect(productionMigrations).toContain(globalEfLinksMigration);
  });

  it("adds columns to a chat_turns table created by the old runtime DDL without losing rows", async () => {
    await withDir(async (dir) => {
      const statePath = path.join(dir, "state.db");
      const schema = fs.readFileSync(canonicalAssetAbsolute("stateSql"), "utf8");
      withConnection(statePath, "state", false, (conn) => {
        conn.exec(schema);
        // The shape the daemon used to create at runtime.
        conn.exec(
          `CREATE TABLE chat_turns (
             seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, work_item TEXT NOT NULL,
             role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), target TEXT, text TEXT NOT NULL,
             card_json TEXT, meta_json TEXT, created_at INTEGER NOT NULL) STRICT`,
        );
        conn
          .prepare("INSERT INTO chat_turns(id, work_item, role, text, created_at) VALUES ('t1', 'w', 'user', 'hi', 1)")
          .run();
        stateDurableTurnsMigration.apply(conn);
        stateDurableTurnsMigration.check(conn);
        // Re-applying is a no-op.
        stateDurableTurnsMigration.apply(conn);
        stateDurableTurnsMigration.check(conn);
        const row = conn.prepare("SELECT status, op_id, parent_turn, updated_at FROM chat_turns WHERE id = 't1'").get();
        expect(row).toMatchObject({ status: "complete", op_id: null, parent_turn: null, updated_at: null });
        // The unique index stops a second row for the same op and role, but allows both roles.
        const insert = conn.prepare(
          "INSERT INTO chat_turns(id, work_item, role, text, created_at, op_id) VALUES (?, 'w', ?, 'x', 2, 'op-1')",
        );
        insert.run("u1", "user");
        insert.run("a1", "assistant");
        expect(() => insert.run("u2", "user")).toThrow(/UNIQUE/);
        expect(scalar(conn, "SELECT count(*) AS c FROM run_claims")).toBe(0);
      });
    });
  });

  it("creates ef_links with a primary key on session and role", async () => {
    await withDir(async (dir) => {
      const globalPath = path.join(dir, "global.db");
      withConnection(globalPath, "global", false, (conn) => {
        globalEfLinksMigration.apply(conn);
        globalEfLinksMigration.check(conn);
        const insert = conn.prepare(
          "INSERT INTO ef_links(opencode_project_id, opencode_session_id, ef_project_id, work_item_id, created_at, role) VALUES ('p', 's', 'e', NULL, 1, ?)",
        );
        insert.run("primary");
        insert.run("thread");
        expect(() => insert.run("primary")).toThrow(/UNIQUE|PRIMARY/);
        expect(() => insert.run("bogus")).toThrow(/CHECK/);
      });
    });
  });
});
