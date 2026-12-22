// covers: AREA-EXEC — a behaviour check loads code written the way web projects write it
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { describe, expect, it } from "vitest";
import {
  buildCheckCommand,
  createSandboxCheckRunner,
  materializeContractStubs,
  type AcceptanceCheckSpec,
} from "../../src/execution/acceptance-checks.js";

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

  it("prints nothing beside its answer when Node strips the types itself", () => {
    const root = project({ "a.ts": "export const two = (): number => 2;\n" });
    const spec = { checkId: "c1", entryPoint: "a.ts", surface: "unit", assertion: "equals", exportName: "two", args: [], expected: 2 } as unknown as AcceptanceCheckSpec;
    const [command, ...rest] = buildCheckCommand(spec, root) as [string, ...string[]];
    const ran = spawnSync(command, rest, { cwd: root, encoding: "utf8" });
    expect(ran.stderr).toBe("");
    expect(JSON.parse(ran.stdout)).toMatchObject({ status: "pass" });
  });

  it("reads its answer even when other output was captured with it", async () => {
    const captured = `loading\n{"format":"ef-oracle@1","checkId":"c1","status":"pass","failure":null,"observed":2,"expected":2}\n----- stderr -----\n(node:1) Warning: something\n`;
    const runner = createSandboxCheckRunner({
      engine: { executeSandboxedCommand: async () => ({ artifactId: "a", exitCode: 0, timedOut: false, tier: "A", stderrSummary: "", hint: null }) },
      artifacts: { readRaw: async () => Buffer.from(captured) },
    } as unknown as Parameters<typeof createSandboxCheckRunner>[0]);
    const spec = { checkId: "c1", entryPoint: "a.ts", surface: "unit", assertion: "equals", expected: 2 } as unknown as AcceptanceCheckSpec;
    expect(await runner.run({ attemptId: "x", spec, checkoutPath: tempDir("ef-check-output") })).toMatchObject({ status: "pass" });
  });

  it("stubs a JavaScript file with JavaScript", () => {
    const root = project({ "keep.txt": "" });
    const spec = { checkId: "c1", entryPoint: "lib/sum.js", surface: "unit", assertion: "equals", exportName: "sum", args: [], expected: 1 } as unknown as AcceptanceCheckSpec;
    materializeContractStubs(root, [spec]);
    expect(run(root, "lib/sum.js", "sum", [], 1)).toMatchObject({ status: "fail", failure: "stub_marker" });
  });

  it("still fails code that answers wrongly", () => {
    const root = app();
    expect(run(root, "src/price.ts", "price", [2], "99/h")).toMatchObject({ status: "fail", failure: "assertion" });
  });
});
