// covers: the app's first migration makes the tables of the plan, not a placeholder
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { beforeEach, expect, it } from "vitest";
import { DATABASE_MODULE, DefaultPhase0Worker, LocalTemplateDbSeeder, type TaskExecutionContext } from "../../src/phase0/index.js";
import { renderSchemaSql } from "../../src/views-export/gold-plans/render-schema-sql.js";

let repo = "";
beforeEach(() => {
  repo = tempDir("ef-planned-tables");
});

const put = (name: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  fs.writeFileSync(path.join(repo, name), text);
};

async function runP02(): Promise<Readonly<Record<string, string>>> {
  const context = { task: { id: "P0.2" }, projectKind: "web_saas", repoPath: repo, mode: "initial", attempt: 1 } as TaskExecutionContext;
  const { files } = await new DefaultPhase0Worker().execute(context);
  for (const [name, text] of Object.entries(files)) put(name, text as string);
  return files as Readonly<Record<string, string>>;
}

const entity = (table: string, columns: string[]) => ({ id: `entity:${table}`, table, owner: "F-1", relations: [], columns: columns.map((name) => ({ name, type: "text", nullable: false })) });

it("uses the planned tables, and they can be made, removed and made again", async () => {
  put(".ef-harness/plans/schema.sql", renderSchemaSql([entity("orders", ["id", "customer_id"]), entity("customers", ["id", "name"])]));
  const files = await runP02();
  expect(files["db/schema.sql"]).toContain("CREATE TABLE IF NOT EXISTS orders (");
  expect(files["db/schema.sql"]).toBe(files["db/migrations/0001_up.sql"]);
  expect(files["db/migrations/0001_down.sql"]).toContain("DROP TABLE IF EXISTS customers;");
  expect(await new LocalTemplateDbSeeder().migrate(repo)).toMatchObject({ ok: true, error: null });
});

it("gives the app one open database with those tables, kept in db/app.sqlite", async () => {
  put(".ef-harness/plans/schema.sql", renderSchemaSql([entity("orders", ["id", "name"])]));
  expect(Object.keys(await runP02())).toContain(DATABASE_MODULE);
  const run = (code: string) =>
    spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `import { getDatabase, openDatabase } from "./${DATABASE_MODULE}"; ${code}`], { cwd: repo, encoding: "utf8", env: { ...process.env, DATABASE_FILE: "" } });
  const first = run(`if (getDatabase() !== getDatabase()) throw new Error("two"); getDatabase().exec("INSERT INTO orders VALUES ('1', 'Ann')"); console.log(openDatabase(":memory:").prepare("SELECT count(*) AS n FROM orders").get().n)`);
  expect(first.stdout.trim(), first.stderr).toBe("0");
  expect(fs.existsSync(path.join(repo, "db", "app.sqlite"))).toBe(true);
  // A second start keeps what was saved.
  expect(run(`console.log(getDatabase().prepare("SELECT name FROM orders").get().name)`).stdout.trim()).toBe("Ann");
});

it("keeps the placeholder for a plan without tables", async () => {
  put(".ef-harness/plans/schema.sql", renderSchemaSql([]));
  expect((await runP02())["db/schema.sql"]).toContain("phase0_skeleton");
  expect(await new LocalTemplateDbSeeder().migrate(repo)).toMatchObject({ ok: true });
});

it("says which table a migration leaves behind", async () => {
  await runP02();
  put("db/migrations/0001_down.sql", "SELECT 1;\n");
  expect(await new LocalTemplateDbSeeder().migrate(repo)).toMatchObject({ ok: false, error: "down migration left phase0_skeleton" });
});
