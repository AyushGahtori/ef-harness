// covers: AREA-DURABLE — a steering file whose making was cut off is made again, and one with content is never thrown away
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { loadCanonicalSqlAsset, registerEfSearchText } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { openSteeringState } from "../../src/router/state-file.js";

/** The file as a killed process left it: the tables up to, and without, the one named. */
function cutOffBefore(table: string): string {
  const file = path.join(tempDir("steering-state"), "steering-focus.sqlite");
  const sql = loadCanonicalSqlAsset("stateSql");
  const at = sql.indexOf(`CREATE TABLE ${table} `);
  expect(at).toBeGreaterThan(0);
  const db = new DatabaseSync(file);
  registerEfSearchText(db);
  db.exec(sql.slice(0, at));
  db.close();
  return file;
}

const tables = (db: DatabaseSync): unknown => db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'").get();

it.each(["nodes", "feature_states"])("opens a file that was cut off before %s", (table) => {
  const whole = openSteeringState(":memory:");
  const db = openSteeringState(cutOffBefore(table));
  expect(tables(db)).toEqual(tables(whole));
  expect(db.prepare("SELECT value FROM meta WHERE key = 'last_rev'").get()).toEqual({ value: "0" });
  db.close();
  whole.close();
});

it("keeps a damaged file that has content, and says what is wrong", () => {
  const file = path.join(tempDir("steering-state"), "steering-focus.sqlite");
  const db = openSteeringState(file);
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec("DROP TABLE feature_states");
  db.close();
  const size = fs.statSync(file).size;
  expect(() => openSteeringState(file)).toThrow(/feature_states/);
  expect(fs.statSync(file).size).toBe(size);
});
