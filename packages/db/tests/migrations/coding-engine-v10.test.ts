// covers: AREA-DB — coding-engine v10 migration (assumptions ledger + verification_cache)
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalAssetAbsolute } from "@ef-harness/shared-contracts";
import { productionMigrations } from "../../src/migrations/production.js";
import { validateMigrationRegistry } from "../../src/migrations/registry.js";
import {
  STATE_V10_CODING_ENGINE_MIGRATION_NAME,
  stateV10CodingEngineMigration,
} from "../../src/migrations/coding-engine-v10.js";
import { scalar, withConnection, withDir } from "./fixture.js";

describe("coding-engine v10 migration", () => {
  it("is registered as state version 10 and passes registry validation", () => {
    expect(() => validateMigrationRegistry(productionMigrations)).not.toThrow();
    expect(stateV10CodingEngineMigration.version).toBe(10);
    expect(stateV10CodingEngineMigration.targetDb).toBe("state");
    expect(productionMigrations).toContain(stateV10CodingEngineMigration);
    expect(stateV10CodingEngineMigration.name).toBe(STATE_V10_CODING_ENGINE_MIGRATION_NAME);
  });

  it("creates assumptions and verification_cache tables idempotently and enforces constraints", async () => {
    await withDir(async (dir) => {
      const statePath = path.join(dir, "state.db");
      const schema = fs.readFileSync(canonicalAssetAbsolute("stateSql"), "utf8");
      withConnection(statePath, "state", false, (conn) => {
        conn.exec(schema);
        stateV10CodingEngineMigration.apply(conn);
        stateV10CodingEngineMigration.check(conn);
        // Idempotent re-apply
        stateV10CodingEngineMigration.apply(conn);
        stateV10CodingEngineMigration.check(conn);

        conn
          .prepare(
            `INSERT INTO assumptions(id, task_id, attempt_id, feature, topic, assumption, impact, status, kb_query, related_ids, created_at)
             VALUES ('asm-1', 'T01', 'att-1', 'F-Catalog', 'toast copy', 'Show saved toast for 3s', 'low', 'open', 'toast', '[]', 100)`,
          )
          .run();
        expect(scalar(conn, "SELECT count(*) AS c FROM assumptions WHERE task_id = 'T01'")).toBe(1);

        conn
          .prepare(
            `INSERT INTO verification_cache(tree_sha, check_kind, passed, summary, payload_json, created_at)
             VALUES ('abc123', 'tsc', 1, 'clean', '{}', 100)`,
          )
          .run();
        expect(scalar(conn, "SELECT passed AS c FROM verification_cache WHERE tree_sha = 'abc123' AND check_kind = 'tsc'")).toBe(1);
      });
    });
  });
});
