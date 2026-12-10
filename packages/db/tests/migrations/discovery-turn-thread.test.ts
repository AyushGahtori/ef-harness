// covers: AREA-DB — discovery turn thread id migration (BUG-030)
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalAssetAbsolute } from "@ef-harness/shared-contracts";
import { productionMigrations } from "../../src/migrations/production.js";
import { validateMigrationRegistry } from "../../src/migrations/registry.js";
import {
  STATE_V9_DISCOVERY_TURN_THREAD_MIGRATION_NAME,
  stateV9DiscoveryTurnThreadMigration,
} from "../../src/migrations/discovery-turn-thread.js";
import { scalar, withConnection, withDir } from "./fixture.js";

describe("discovery turn thread migration (BUG-030)", () => {
  it("is registered as state version 9 and passes registry validation", () => {
    expect(() => validateMigrationRegistry(productionMigrations)).not.toThrow();
    expect(stateV9DiscoveryTurnThreadMigration.version).toBe(9);
    expect(stateV9DiscoveryTurnThreadMigration.targetDb).toBe("state");
    expect(productionMigrations).toContain(stateV9DiscoveryTurnThreadMigration);
    expect(stateV9DiscoveryTurnThreadMigration.name).toBe(STATE_V9_DISCOVERY_TURN_THREAD_MIGRATION_NAME);
  });

  it("adds a nullable thread_id to a turns table written before it, keeps old rows NULL, and re-runs as a no-op", async () => {
    await withDir(async (dir) => {
      const statePath = path.join(dir, "state.db");
      const schema = fs.readFileSync(canonicalAssetAbsolute("stateSql"), "utf8");
      withConnection(statePath, "state", false, (conn) => {
        conn.exec(schema);
        conn
          .prepare("INSERT INTO turns(id, author, target, text, created_at) VALUES ('turn-0001', 'developer', NULL, 'old prompt', 1)")
          .run();
        stateV9DiscoveryTurnThreadMigration.apply(conn);
        stateV9DiscoveryTurnThreadMigration.check(conn);
        // Re-applying must not fail on the existing column.
        stateV9DiscoveryTurnThreadMigration.apply(conn);
        stateV9DiscoveryTurnThreadMigration.check(conn);

        expect(
          scalar(conn, "SELECT count(*) AS c FROM pragma_table_info('turns') WHERE name = 'thread_id'"),
        ).toBe(1);
        const legacy = conn.prepare("SELECT text, thread_id FROM turns WHERE id = 'turn-0001'").get();
        expect(legacy).toMatchObject({ text: "old prompt", thread_id: null });

        conn
          .prepare("INSERT INTO turns(id, author, text, created_at, thread_id) VALUES ('turn-0002', 'developer', 'new', 2, 'session-b')")
          .run();
        expect(scalar(conn, "SELECT count(*) AS c FROM turns WHERE thread_id = 'session-b'")).toBe(1);
      });
    });
  });
});
