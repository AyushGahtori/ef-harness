// covers: AREA-DB — state v3 migration (model sessions)
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { canonicalAssetAbsolute } from "@ef-harness/shared-contracts";
import { connectGlobalBrokerDb } from "../../src/migrations/needs-repair.js";
import { productionMigrations } from "../../src/migrations/production.js";
import { MigrationRunner } from "../../src/migrations/runner.js";
import { STATE_V3_MIGRATION_NAME, stateV3Migration } from "../../src/migrations/v3.js";
import { validateMigrationRegistry } from "../../src/migrations/registry.js";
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

describe("state v3 migration (model sessions)", () => {
  it("is registered after v2 and passes registry validation", () => {
    expect(() => validateMigrationRegistry(productionMigrations)).not.toThrow();
    expect(stateV3Migration.version).toBe(3);
    expect(stateV3Migration.kind).toBe("additive");
    expect(productionMigrations).toContain(stateV3Migration);
  });

  it("creates the session tables on a v1 database and is idempotent", async () => {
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
        expect(scalar(conn, "SELECT count(*) AS c FROM model_sessions")).toBe(0);
        expect(scalar(conn, "SELECT count(*) AS c FROM model_session_turns")).toBe(0);
        // Re-applying the DDL is a no-op, and the check still passes.
        stateV3Migration.apply(conn);
        stateV3Migration.check?.(conn);
        conn
          .prepare(
            "INSERT INTO model_sessions(id, project_id, stage, key, revision, role_hash, status, created_at) VALUES ('s1','p','architect','k','r1','h','open',1)",
          )
          .run();
        expect(() =>
          conn
            .prepare(
              "INSERT INTO model_session_turns(session_id, seq, role, content, content_sha256, created_at) VALUES ('s1',0,'system','x','h',1)",
            )
            .run(),
        ).toThrow();
        expect(
          conn.prepare("SELECT name FROM schema_migrations WHERE version = 3").get()?.name,
        ).toBe(STATE_V3_MIGRATION_NAME);
      });
    });
  });
});
