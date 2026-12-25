// covers: AREA-EXEC — a unit check written before the signature: EF hands over the database and the present time itself
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit/temp.js";
import { buildDriverSource } from "../../src/execution/acceptance-checks.js";

let app = "";
beforeEach(() => {
  app = tempDir("ef-check-places");
  fs.mkdirSync(path.join(app, "db"));
  fs.writeFileSync(path.join(app, "db", "schema.sql"), "CREATE TABLE IF NOT EXISTS owners (id TEXT PRIMARY KEY, email TEXT NOT NULL);\n");
  fs.writeFileSync(
    path.join(app, "service.ts"),
    `import type { DatabaseSync } from "node:sqlite";
const fail = (code: string): never => { throw Object.assign(new Error("no"), { code }); };
export async function signIn(db: DatabaseSync, email: string, password: string, nowUtc: string): Promise<string> {
  const row = db.prepare("SELECT id FROM owners WHERE email = ?").get(email);
  if (typeof nowUtc !== "string" || Number.isNaN(Date.parse(nowUtc))) throw new TypeError("no time");
  if (password !== "wrong") throw new TypeError("password in the wrong place");
  return row ? "in" : fail("AUTH_REQUIRED");
}
export const findOwner = (database: DatabaseSync, id: string): unknown => database.prepare("SELECT * FROM owners WHERE id = ?").get(id) ?? null;
export function listOwners(db: DatabaseSync, options: { limit: number; order?: (a: string, b: string) => number } = { limit: 5 }): unknown[] {
  return db.prepare("SELECT * FROM owners LIMIT ?").all(options.limit);
}
export function age(born: number, now: () => number): boolean { return now() > born; }
export function echo(db: DatabaseSync, text: string): string { return text; }
export function add(left: number, right = 2): number { return left + right; }
export function total(...parts: number[]): number { return parts.reduce((a, b) => a + b, 0); }
export function shout(text: string): string { return String(text).toUpperCase(); }
`,
  );
});

function run(exportName: string, input: string, expected: unknown): { status: string; message?: string } {
  const source = buildDriverSource(
    { checkId: "c", checkVersion: 1, requirementId: "r", visibility: "visible", kind: "unit", surface: "unit", entryPoint: "service.ts", exportName, input, expected, assertion: "eq" } as never,
    app,
  );
  const out = spawnSync(process.execPath, ["-e", source], { cwd: app, encoding: "utf8" });
  return JSON.parse(out.stdout.trim().split("\n").at(-1)!) as { status: string; message?: string };
}

describe("a check whose function takes more than the plan could write down", () => {
  it.each([
    ["signIn", '["owner@example.com","wrong"]', "throws AUTH_REQUIRED"],
    ["findOwner", '["missing"]', null],
    ["listOwners", "[]", []],
    ["age", "[5]", true],
    ["add", "[1]", 3],
    ["add", "[1,4]", 5],
    ["total", "[1,2,3]", 6],
    ["shout", '["a"]', "A"],
  ])("%s(%s) passes", (name, input, expected) => {
    expect(run(name, input, expected)).toMatchObject({ status: "pass" });
  });

  it("still fails when the answer is wrong", () => {
    expect(run("findOwner", '["missing"]', { id: "missing" }).status).toBe("fail");
    expect(run("signIn", '["owner@example.com","right"]', "throws AUTH_REQUIRED").status).toBe("fail");
  });
});

describe("a database written into the input", () => {
  it.each(['["db","Dune"]', '[null,"Dune"]', '[{},"Dune"]'])("%s is left out for the real one", (input) => {
    expect(run("echo", input, "Dune")).toMatchObject({ status: "pass" });
  });
});
