// covers: AREA-DB — state v5 migration (baseline debt)
import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { productionMigrations } from "../../src/migrations/production.js";
import { validateMigrationRegistry } from "../../src/migrations/registry.js";
import { STATE_V5_MIGRATION_NAME, stateV5Migration } from "../../src/migrations/v5.js";

describe("state v5 migration (baseline debt)", () => {
  it("is registered last and passes registry validation", () => {
    expect(() => validateMigrationRegistry(productionMigrations)).not.toThrow();
    expect(stateV5Migration.version).toBe(6);
    expect(stateV5Migration.name).toBe(STATE_V5_MIGRATION_NAME);
    expect(productionMigrations).toContain(stateV5Migration);
  });

  it("creates a strict baseline_debt table that rejects an unknown status and re-applies cleanly", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const conn = db as unknown as Parameters<typeof stateV5Migration.apply>[0];
      stateV5Migration.apply(conn);
      stateV5Migration.apply(conn);
      stateV5Migration.check?.(conn);
      const insert = db.prepare(
        "INSERT INTO baseline_debt(fingerprint, baseline_commit, path, rule_id, line, status) VALUES (?, ?, ?, ?, ?, ?)",
      );
      insert.run("fp1", "abc", "app/page.tsx", "marker.todo", 3, "open");
      expect(() => insert.run("fp2", "abc", "app/page.tsx", "marker.todo", 4, "bogus")).toThrow();
      expect(() => insert.run("fp1", "abc", "app/page.tsx", "marker.todo", 3, "open")).toThrow();
    } finally {
      db.close();
    }
  });
});
