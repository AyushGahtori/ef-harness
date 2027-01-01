// covers: a generated app with passwords gets one safe way to keep them, one-time reset codes and the command, really run
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { beforeEach, describe, expect, it } from "vitest";
import { LocalPhase0RecipeGenerator } from "../../src/phase0/catalog.js";
import { DefaultPhase0Worker, fileInScopes, plannedDatabaseFiles, type TaskExecutionContext } from "../../src/phase0/index.js";
import { renderSchemaSql } from "../../src/views-export/gold-plans/render-schema-sql.js";

let repo = "";
beforeEach(() => {
  repo = tempDir("ef-passwords");
});

const put = (name: string, text: string): void => {
  fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  fs.writeFileSync(path.join(repo, name), text);
};
const STACK = "web_saas\nReact 18\nVite 5\nSQLite 3";
const entity = (table: string, columns: string[]) => ({ id: `entity:${table}`, table, owner: "F-1", relations: [], columns: columns.map((name) => ({ name, type: "text", nullable: false })) });
const PLAN = renderSchemaSql([
  entity("staff", ["id", "email", "password_hash"]),
  entity("sessions", ["id", "account_id", "token_hash", "expires_at"]),
  // Not a sign-in, although it is called so: a yoga studio's sessions.
  entity("class_sessions", ["id", "title", "starts_at"]),
]);

async function setUp(schema: string): Promise<Record<string, string>> {
  put(".ef-harness/plans/schema.sql", schema);
  const all: Record<string, string> = {};
  for (const id of ["P0.1", "P0.2"]) {
    const context = { task: { id }, projectKind: "web_saas", repoPath: repo, mode: "initial", attempt: 1 } as TaskExecutionContext;
    const { files } = await new DefaultPhase0Worker(STACK).execute(context);
    for (const [name, text] of Object.entries(files)) {
      put(name, text as string);
      all[name] = text as string;
    }
  }
  return all;
}

const node = (code: string, input = ""): ReturnType<typeof spawnSync> & { stdout: string; stderr: string } =>
  spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code], { cwd: repo, encoding: "utf8", input, env: { ...process.env, DATABASE_FILE: "" } }) as never;

const DRIVE = `
import assert from "node:assert/strict";
import { getDatabase } from "./src/db/database.ts";
import * as pw from "./src/db/password.ts";
const db = getDatabase();
const count = (sql, ...args) => db.prepare(sql).get(...args).n;
const signIn = (who) => db.prepare("INSERT INTO sessions VALUES (?, ?, 'h', '2999-01-01')").run("s" + Math.random(), who);
for (const [id, email] of [["a", "ann@x.test"], ["b", "bo@x.test"]]) db.prepare("INSERT INTO staff VALUES (?, ?, ?)").run(id, email, pw.hashPassword("first-password"));
db.prepare("INSERT INTO class_sessions VALUES ('c', 'Yoga', '2027-01-01')").run();
const stored = () => db.prepare("SELECT password_hash FROM staff WHERE id = 'a'").get().password_hash;
assert.match(stored(), /^scrypt\\$[0-9a-f]{32}\\$[0-9a-f]{64}$/);
assert.equal(pw.verifyPassword("first-password", stored()), true);
assert.equal(pw.verifyPassword("first-passwore", stored()), false);
assert.equal(pw.verifyPassword("first-password", null), false);

const now = "2027-01-01T10:00:00.000Z";
const later = (minutes) => new Date(Date.parse(now) + minutes * 60000).toISOString();
const change = (currentPassword, newPassword, nowUtc = now) => pw.changePassword(db, { table: "staff", accountId: "a", currentPassword, newPassword, nowUtc });
signIn("a"); signIn("b");
assert.equal(change("wrong-one-here", "second-password"), "wrong");
assert.equal(change("first-password", "short"), "too_short");
assert.equal(change("first-password", "second-password"), "changed");
assert.equal(count("SELECT count(*) AS n FROM sessions WHERE account_id = 'a'"), 0);
assert.equal(count("SELECT count(*) AS n FROM sessions WHERE account_id = 'b'"), 1);
assert.equal(count("SELECT count(*) AS n FROM class_sessions"), 1);
for (let tries = 0; tries < 5; tries += 1) assert.equal(change("guess-" + tries, "x".repeat(10)), "wrong");
assert.equal(change("second-password", "x".repeat(10)), "too_many");
assert.equal(change("second-password", "third-password", later(16)), "changed");

assert.equal(pw.createResetCode(db, "staff", "nobody", now), null);
assert.throws(() => pw.createResetCode(db, "class_sessions", "c", now));
const old = pw.createResetCode(db, "staff", "a", now);
const code = pw.createResetCode(db, "staff", "a", now);
assert.match(code, /^([0-9A-Z]{5}-){3}[0-9A-Z]{5}$/);
assert.equal(count("SELECT count(*) AS n FROM ef_password_resets"), 1);
assert.equal(JSON.stringify(db.prepare("SELECT * FROM ef_password_resets").all()).includes(code.replaceAll("-", "")), false);
const use = (typed, nowUtc = later(1), newPassword = "brand-new-password") => pw.resetPassword(db, { code: typed, newPassword, nowUtc });
signIn("a");
assert.equal(use(old), "invalid");
assert.equal(use("AAAAA-AAAAA-AAAAA-AAAAA"), "invalid");
assert.equal(use(code, later(61)), "invalid");
assert.equal(use(code, later(1), "short"), "too_short");
assert.equal(use(" " + code.toLowerCase().replaceAll("-", " ") + " "), "changed");
assert.equal(use(code), "invalid");
assert.equal(pw.verifyPassword("brand-new-password", stored()), true);
assert.equal(count("SELECT count(*) AS n FROM sessions WHERE account_id = 'a'"), 0);
assert.equal(count("SELECT count(*) AS n FROM sessions WHERE account_id = 'b'"), 1);
signIn("a");
console.log("all held");
`;

describe("the first setup of an app with passwords", () => {
  it("keeps them safely and hands out single-use codes that end the person's sign-ins", async () => {
    const files = await setUp(PLAN);
    expect(files["README.md"]).toContain("npm run reset-password");
    expect(JSON.parse(files["package.json"]!).scripts["reset-password"]).toBe("node --experimental-strip-types scripts/reset-password.mjs");
    const run = node(DRIVE);
    expect(run.stdout.trim(), run.stderr).toBe("all held");
    expect(run.stderr).not.toContain("brand-new-password");

    // The last manager's command, as the owner runs it in the app's folder.
    const command = (args: string[], input: string) =>
      spawnSync(process.execPath, ["--experimental-strip-types", "scripts/reset-password.mjs", ...args], { cwd: repo, encoding: "utf8", input, env: { ...process.env, DATABASE_FILE: "" } });
    const unnamed = command([], "");
    expect([unnamed.status, unnamed.stderr]).toEqual([1, expect.stringContaining("ann@x.test")]);
    expect(command(["nobody@x.test"], "").status).toBe(1);
    expect(command(["Ann@X.test"], "short\n").stderr).toContain("Nothing was changed");
    const done = command(["Ann@X.test"], "from-the-computer\n");
    expect(done.status, done.stderr).toBe(0);
    expect(done.stdout + done.stderr).not.toContain("from-the-computer");
    const check = node(`import { getDatabase } from "./src/db/database.ts"; import { verifyPassword } from "./src/db/password.ts"; const db = getDatabase();
      console.log(verifyPassword("from-the-computer", db.prepare("SELECT password_hash FROM staff WHERE id = 'a'").get().password_hash), db.prepare("SELECT count(*) AS n FROM sessions WHERE account_id = 'a'").get().n)`);
    expect(check.stdout.trim(), check.stderr).toBe("true 0");
  });

  it("brings nothing new to an app without passwords", async () => {
    const files = await setUp(renderSchemaSql([entity("orders", ["id", "name"])]));
    expect(Object.keys(files).filter((name) => /password/.test(name))).toEqual([]);
    expect(files["README.md"]).not.toContain("reset-password");
    expect(files["package.json"]).not.toContain("reset-password");
    expect(Object.keys(plannedDatabaseFiles(repo)!)).not.toContain("src/db/password.ts");
  });

  it("type-checks with the compiler settings the app gets", async () => {
    await setUp(PLAN);
    const config = { compilerOptions: { strict: true, noEmit: true, target: "ES2023", module: "ESNext", moduleResolution: "bundler", allowImportingTsExtensions: true, skipLibCheck: true, types: ["node"], typeRoots: [path.resolve("node_modules/@types")] }, files: ["src/db/password.ts"] };
    put("tsconfig.passwords.json", JSON.stringify(config));
    const checked = spawnSync(process.execPath, [path.resolve("node_modules/typescript/bin/tsc"), "-p", path.join(repo, "tsconfig.passwords.json")], { encoding: "utf8" });
    expect(checked.stdout).toBe("");
    expect(checked.status).toBe(0);
  });

  it("writes only what the first setup's tasks may write, and all they promise", async () => {
    const plan = await new LocalPhase0RecipeGenerator(STACK).generate({ projectKind: "web_saas", planEpoch: 1 } as never);
    for (const id of ["P0.1", "P0.2"]) {
      put(".ef-harness/plans/schema.sql", PLAN);
      const recipe = plan.recipes.find((item) => item.id === id)!;
      const context = { task: { id }, projectKind: "web_saas", repoPath: repo, mode: "initial", attempt: 1 } as TaskExecutionContext;
      const written = Object.keys((await new DefaultPhase0Worker(STACK).execute(context)).files);
      expect(written.filter((file) => !fileInScopes(file, recipe.writeScope))).toEqual([]);
      expect(recipe.expectedOutputs.filter((file) => file !== "pnpm-lock.yaml" && !written.includes(file))).toEqual([]);
    }
  });
});
