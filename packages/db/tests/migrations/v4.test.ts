// covers: AREA-DB — state v4 migration (component node kind)
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalAssetAbsolute } from "@ef-harness/shared-contracts";
import { connectGlobalBrokerDb } from "../../src/migrations/needs-repair.js";
import { productionMigrations } from "../../src/migrations/production.js";
import { MigrationRunner } from "../../src/migrations/runner.js";
import { validateMigrationRegistry } from "../../src/migrations/registry.js";
import { STATE_V4_MIGRATION_NAME, stateV4Migration } from "../../src/migrations/v4.js";
import {
  APP_VERSION,
  closedReaders,
  createGlobalDb,
  fixedClock,
  scalar,
  userVersion,
  withConnection,
  withDir,
} from "./fixture.js";

describe("state v4 migration (component node kind)", () => {
  it("is registered and passes registry validation", () => {
    expect(() => validateMigrationRegistry(productionMigrations)).not.toThrow();
    expect(stateV4Migration.version).toBe(5);
    expect(productionMigrations).toContain(stateV4Migration);
  });

  it("adds the component kind to a v1 database and re-applying it is a no-op", async () => {
    await withDir(async (dir) => {
      const projectDir = path.join(dir, "alpha");
      fs.mkdirSync(projectDir, { recursive: true });
      const statePath = path.join(projectDir, "state.db");
      const schema = fs.readFileSync(canonicalAssetAbsolute("stateSql"), "utf8");
      withConnection(statePath, "state", false, (conn) => {
        conn.exec(schema);
        conn.exec("PRAGMA user_version = 1");
        conn
          .prepare(
            "INSERT INTO schema_migrations(version, name, kind, app_version, applied_at) VALUES (1, 'state-schema-v1', 'additive', ?, ?)",
          )
          .run("0.0.0", 1);
        expect(scalar(conn, "SELECT count(*) AS c FROM node_kinds WHERE kind = 'component'")).toBe(0);
      });
      const globalPath = createGlobalDb(dir, [{ id: "alpha", stateDbPath: statePath, name: "Alpha" }]);
      const runner = new MigrationRunner({
        globalDbPath: globalPath,
        globalDb: connectGlobalBrokerDb(globalPath),
        migrations: productionMigrations,
        appVersion: APP_VERSION,
        readers: closedReaders,
        clock: fixedClock,
      });
      await runner.migrateOnStartup();
      const opened = await runner.openProject({ id: "alpha", stateDbPath: statePath });
      expect(opened.ok).toBe(true);
      expect(userVersion(statePath, "state")).toBe(10);
      withConnection(statePath, "state", false, (conn) => {
        expect(scalar(conn, "SELECT count(*) AS c FROM node_kinds WHERE kind = 'component'")).toBe(1);
        expect(scalar(conn, "SELECT is_requirement AS c FROM node_kinds WHERE kind = 'component'")).toBe(0);
        // A database that already got the old runtime row upgrades the same way: re-applying is a no-op.
        stateV4Migration.apply(conn);
        stateV4Migration.check?.(conn);
        expect(scalar(conn, "SELECT count(*) AS c FROM node_kinds WHERE kind = 'component'")).toBe(1);
        expect(
          conn.prepare("SELECT name FROM schema_migrations WHERE version = 5").get()?.name,
        ).toBe(STATE_V4_MIGRATION_NAME);
      });
    });
  });
});
