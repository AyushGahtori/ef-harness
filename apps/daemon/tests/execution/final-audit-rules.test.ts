// covers: AREA-EXECUTION — the final check of a finished app: files no task plan names are no fault, real faults still are
import { describe, expect, it } from "vitest";
import { bindCompletenessGateStaticAudit } from "@ef-harness/integrator";
import { scanEnvExample, scanMigrations } from "../../../../packages/integrator/src/final-audit/repo-scan.js";
import { filesForTask } from "../../../../packages/planner/src/phase0/foundation-files.js";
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

  it.each([
    ["web_saas", "TypeScript 5, React 18, Vite 5, date-fns 3"],
    ["web_saas", "Next.js, Postgres, Stripe"],
    ["web_saas", "HTML 5, JavaScript ES2022"],
    ["headless_cli", "TypeScript, Node"],
    ["api", "TypeScript, Express, SQLite"],
  ] as const)("finds nothing in the starter files EF writes itself: %s, %s", async (kind, stack) => {
    const files: Record<string, string> = {};
    for (const step of ["P0.1", "P0.2", "P0.3", "P0.4", "P0.5", "P0.6", "P0.7", "P0.8", "P0.B1", "P0.B2"]) {
      Object.assign(files, filesForTask(step, kind, stack));
    }
    expect(Object.keys(files).length).toBeGreaterThan(10);
    expect(await audit(files)).toEqual([]);
    const list = Object.entries(files).map(([path, content]) => ({ path, content }));
    expect([...scanEnvExample(list, 1n), ...scanMigrations(list, 1n)].map((finding) => finding.detail)).toEqual([]);
  });

  it("asks for a settings example only for settings the app cannot do without", () => {
    const content = 'const mode = process.env.NODE_ENV;\nconst port = process.env.PORT ?? 3000;\nconst url = process.env.DATABASE_URL;\n';
    const gaps = scanEnvExample([{ path: "src/server.ts", content }], 1n).map((finding) => finding.detail);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toContain("DATABASE_URL");
  });

  it("still blocks on a skipped test", async () => {
    expect(await audit({ ...app, "tests/total.test.ts": 'import { it } from "vitest";\nit.skip("adds", () => {});\n' })).not.toEqual([]);
  });
});
