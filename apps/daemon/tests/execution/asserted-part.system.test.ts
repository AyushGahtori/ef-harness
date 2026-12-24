// covers: a planned example that looks at one part of the answer, or at a fixed value instead of a function
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { tempDir } from "@ef-harness/test-kit";
import { beforeEach, describe, expect, it } from "vitest";
import { assertedPart, buildDriverSource, type AcceptanceCheckSpec } from "../../src/execution/acceptance-checks.js";

let root = "";
beforeEach(() => {
  root = tempDir("ef-asserted-part");
  fs.writeFileSync(
  path.join(root, "app.mjs"),
  `export const decisions = Object.freeze({ "product.stage": "mvp", "deploy.target": "local" });
   export const list = (status) => [{ id: "a", status, title: "Milk" }];`,
  );
});

async function run(exportName: string, input: string, assertion: string, expected: unknown): Promise<{ status: string; failure: string | null }> {
  const spec = { checkId: "c", checkVersion: 1, requirementId: "r", visibility: "visible", kind: "unit", surface: "unit", entryPoint: "app.mjs", exportName, input, expected, assertion };
  const inFolder = `process.cwd = () => ${JSON.stringify(root)}; process.stdout.write = (text) => { require("node:worker_threads").parentPort.postMessage(text); return true; };`;
  const worker = new Worker(`${inFolder}\n${buildDriverSource(spec as AcceptanceCheckSpec, root)}`, { eval: true });
  const text = await new Promise<string>((resolve, reject) => worker.once("message", resolve).once("error", reject));
  await worker.terminate();
  return JSON.parse(text) as { status: string; failure: string | null };
}

describe("a fixed value", () => {
  it("is checked by the part the plan names", async () => {
    expect((await run("decisions", "[]", "expect(result['product.stage']).toBe('mvp')", "mvp")).status).toBe("pass");
    expect((await run("decisions", "[]", "expect(result['product.stage']).toBe('mvp')", { "product.stage": "mvp" })).status).toBe("pass");
    expect((await run("decisions", "[]", "expect(Object.keys(result)).not.toContain('payments')", "not-present")).status).toBe("pass");
  });

  it("still fails when the part is wrong, or when the plan calls it", async () => {
    expect((await run("decisions", "[]", "expect(result['product.stage']).toBe('beta')", "beta")).status).toBe("fail");
    expect((await run("decisions", "[]", "expect(Object.keys(result)).not.toContain('deploy.target')", "not-present")).status).toBe("fail");
    expect((await run("decisions", '["x"]', "expect(result).toBe('mvp')", "mvp")).status).toBe("fail");
    expect((await run("missing", "[]", "expect(result).toBe('mvp')", "mvp")).failure).toBe("ambiguous_export");
  });
});

describe("a function's answer", () => {
  const ids = "expect(result.map((r) => r.id)).toEqual(['a'])";
  it("may hold more than the example spells out, but nothing that contradicts it", async () => {
    expect((await run("list", '["open"]', ids, [{ id: "a", status: "open" }])).status).toBe("pass");
    expect((await run("list", '["done"]', ids, [{ id: "a", status: "open" }])).status).toBe("fail");
  });

  it("is compared as a whole when the assertion looks at the whole", async () => {
    expect((await run("list", '["open"]', "expect(result).toEqual([{ id: 'a' }])", [{ id: "a" }])).status).toBe("fail");
  });
});

it("reads only assertions it is certain of", () => {
  expect(assertedPart("expect(result.status).toBe(401)")).toMatchObject({ path: ["status"], how: "toBe", value: 401 });
  for (const other of ["expect(result).toBe('x')", "expect(result.items.filter(Boolean)).toEqual([])", "expect(result.map((r) => s.id)).toEqual([])", "expect(result.id).toBe(makeId())", "expect(() => f()).toThrow('X')"]) {
    expect(assertedPart(other), other).toBeNull();
  }
});
