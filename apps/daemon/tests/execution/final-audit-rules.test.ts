// covers: AREA-EXECUTION — the final check of a finished app: files no task plan names are no fault, real faults still are
import { describe, expect, it } from "vitest";
import { bindCompletenessGateStaticAudit } from "@ef-harness/integrator";
import { createFinalAuditRunner } from "../../src/execution/audit-blocking.js";

const audit = async (files: Record<string, string>) => {
  const port = bindCompletenessGateStaticAudit(createFinalAuditRunner(false), { fixCostUnits: 1n, entryPoints: ["src/index.ts"] });
  const report = await port.auditFeature({
    sha: "abc",
    entryFile: "src/index.ts",
    files: Object.entries(files).map(([path, content]) => ({ path, content })),
  } as never);
  return report.findings.filter((finding) => !finding.advisory).map((finding) => finding.code ?? finding.detail);
};

const app = {
  "package.json": '{"name":"shop","scripts":{"build":"tsc"}}',
  "tsconfig.json": '{"compilerOptions":{"strict":true}}',
  "vitest.config.ts": "export default { test: { include: [\"tests/**\"] } };\n",
  "src/index.ts": 'import { total } from "./total.js";\nconsole.log(total([1, 2]));\n',
  "src/total.ts": "export function total(values: number[]): number {\n  return values.reduce((sum, value) => sum + value, 0);\n}\nexport const CURRENCY = \"EUR\";\n",
};

describe("the static part of the final check", () => {
  it("finds nothing in an ordinary finished app", async () => {
    expect(await audit(app)).toEqual([]);
  });

  it("still blocks on a skipped test", async () => {
    expect(await audit({ ...app, "tests/total.test.ts": 'import { it } from "vitest";\nit.skip("adds", () => {});\n' })).not.toEqual([]);
  });
});
