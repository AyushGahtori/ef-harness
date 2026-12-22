/**
 * covers: N11 — the lint rule: a new direct recursive delete fails here. Use `deleteOwnedFolder` from
 * `@ef-harness/db`, or, for a temporary folder the same code made a moment before, raise that file's count in
 * `direct-deletes.json`. This test only reads source files.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const DIRECT = /\b(?:rm|rmSync|rmdir|rmdirSync)\([^;\n]*recursive: true/g;

function sources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ["__tests__", "node_modules", "dist"].includes(entry.name) ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [full] : [];
  });
}

describe("no new direct recursive deletes", () => {
  it("keeps each file at or below its allowed count", () => {
    const allowed = JSON.parse(fs.readFileSync(new URL("./direct-deletes.json", import.meta.url), "utf8")) as Record<string, number>;
    const over: string[] = [];
    for (const group of ["apps", "packages"]) {
      for (const name of fs.readdirSync(path.join(root, group))) {
        for (const file of sources(path.join(root, group, name, "src"))) {
          const relative = path.relative(root, file).replaceAll("\\", "/");
          const count = fs.readFileSync(file, "utf8").match(DIRECT)?.length ?? 0;
          if (relative !== "packages/db/src/owned-folder.ts" && count > (allowed[relative] ?? 0)) over.push(`${relative}: ${String(count)}`);
        }
      }
    }
    expect(over).toEqual([]);
  });
});
