// covers: AREA-EXEC — a behaviour check loads code written the way web projects write it
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import { buildCheckCommand, type AcceptanceCheckSpec } from "../../src/execution/acceptance-checks.js";

function project(files: Record<string, string>): string {
  const root = tempDir("ef-check-imports");
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

function run(root: string, entryPoint: string, exportName: string, args: unknown[], expected: unknown): { status: string; failure: string | null; message?: string } {
  const spec = { checkId: "c1", entryPoint, surface: "unit", assertion: "equals", exportName, args, expected } as unknown as AcceptanceCheckSpec;
  const [command, ...rest] = buildCheckCommand(spec, root) as [string, ...string[]];
  const env = { ...process.env, NODE_PATH: path.resolve("node_modules") };
  try {
    return JSON.parse(execFileSync(command, rest, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch (error) {
    return JSON.parse(String((error as { stdout?: string }).stdout));
  }
}

describe("a behaviour check", () => {
  const app = (): string => project({
    "tsconfig.json": `{\n  // the usual alias\n  "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./src/*"] } }\n}\n`,
    "src/db.ts": `export const rate: number = 3;\n`,
    "src/shared/index.ts": `export const unit = "h";\n`,
    "src/table.json": `{ "base": 10 }\n`,
    "src/price.css": `.price { color: red }\n`,
    "src/price.ts": [
      `import { rate } from "./db";`,
      `import { unit } from "@/shared";`,
      `import table from "./table.json";`,
      `import "./price.css";`,
      `export enum Kind { Hour = "hour" }`,
      `export function price(hours: number): string { return (table.base + rate * hours) + "/" + unit; }`,
    ].join("\n"),
    "src/label.tsx": `import { rate } from "./db.js";\nexport const label = (name: string): string => name + ":" + rate;\n`,
  });

  it("passes correct code with ordinary imports", () => {
    const root = app();
    expect(run(root, "src/price.ts", "price", [2], "16/h")).toMatchObject({ status: "pass" });
    expect(run(root, "src/label.tsx", "label", ["a"], "a:3")).toMatchObject({ status: "pass" });
  });

  it("still fails code that answers wrongly", () => {
    const root = app();
    expect(run(root, "src/price.ts", "price", [2], "99/h")).toMatchObject({ status: "fail", failure: "assertion" });
  });
});
