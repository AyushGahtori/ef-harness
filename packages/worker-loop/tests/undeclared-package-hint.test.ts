// covers: AREA-WORKER-LOOP — a refused import says which packages the project has, because a worker cannot install one
import { writeFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { KERNEL_RULES_TEXT } from "../src/context/constants.js";
import { findUndeclaredImports } from "../src/stage0/seam-checks.js";

it("names the listed packages, and lets Node's own database through", () => {
  const root = tempDir("ef-undeclared");
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ dependencies: { react: "18" }, devDependencies: { "@types/react": "18", vite: "5" } }));
  const misses = findUndeclaredImports(root, [
    { path: "src/a.ts", text: 'import Database from "better-sqlite3";\n' },
    { path: "src/b.ts", text: 'import { DatabaseSync } from "node:sqlite";\n' },
  ]);
  expect(misses.map((miss) => [miss.packageName, miss.declared])).toEqual([["better-sqlite3", ["react", "vite"]]]);
});

it("tells the worker before it writes, not only after the refusal", () => {
  expect(KERNEL_RULES_TEXT).toContain("node:sqlite");
});
