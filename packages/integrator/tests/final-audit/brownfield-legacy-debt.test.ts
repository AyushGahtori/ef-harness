// covers: AREA-VERIFY — treats unchanged legacy debt as advisory and keeps the audit passing
import { baselineDebtFingerprint, createCompletenessGateRunner, scanBaselineDebtFindings } from "@ef-harness/completeness-gate";
import { describe, expect, it } from "vitest";

import { bindCompletenessGateStaticAudit, DeterministicRepoAuditor, type FinalAuditBaseline } from "../../src/final-audit/deterministic-repo-auditor.js";
import { cleanSnapshot, marker, passingCases } from "./support.js";

const legacyLine = `// ${marker("todo")}: convert currency`;
const legacyModule = `export const rate = 1;\n${legacyLine}\n`;

function baselineFor(files: Record<string, string>): FinalAuditBaseline {
  const known = new Set(
    scanBaselineDebtFindings(Object.entries(files).map(([path, content]) => ({ path, content }))).map((f) =>
      baselineDebtFingerprint(f.ruleId, f.file, f.snippet),
    ),
  );
  return {
    debt: { isKnownDebt: (fingerprint) => known.has(fingerprint) },
    textAtBaseline: (path) => files[path] ?? null,
    registry: {
      names: [
        { kind: "db_table", value: "orders", feature: "shared", owner: "shared" },
        { kind: "env_var", value: "MAIL_HOST", feature: "shared", owner: "shared" },
      ],
    },
  };
}

async function audit(snapshot: ReturnType<typeof cleanSnapshot>, baseline?: FinalAuditBaseline) {
  const auditor = new DeterministicRepoAuditor({
    fixCostUnits: 1n,
    staticAudit: bindCompletenessGateStaticAudit(createCompletenessGateRunner(), { fixCostUnits: 1n, ...(baseline ? { baseline } : {}) }),
  });
  return auditor.auditAll(
    snapshot,
    { async run() { return { passed: true, detail: "ok" }; } },
    { async runCombined() { return { passed: true, cases: passingCases() }; } },
  );
}

describe("final audit on a brownfield repo (F-SB-06)", () => {
  it("treats unchanged legacy debt as advisory and keeps the audit passing", async () => {
    const snapshot = cleanSnapshot();
    snapshot.files.push({ path: "src/legacy.ts", content: legacyModule });
    const baseline = baselineFor({ "src/legacy.ts": legacyModule });

    const withoutBaseline = await audit(snapshot);
    expect(withoutBaseline.passed).toBe(false);

    const report = await audit(snapshot, { ...baseline, textAtBaseline: (path) => (path === "src/legacy.ts" ? legacyModule : (cleanSnapshot().files.find((f) => f.path === path)?.content ?? null)) });
    expect(report.passed).toBe(true);
    expect(report.findings).toEqual([]);
    expect(report.legacyDebt?.length).toBeGreaterThan(0);
    expect(report.legacyDebt?.every((item) => item.advisory)).toBe(true);
  });

  it("still fails when the build adds a new marker next to legacy debt", async () => {
    const snapshot = cleanSnapshot();
    snapshot.files.push({ path: "src/legacy.ts", content: `${legacyModule}// ${marker("fix")} added by the build\n` });
    const baseline = baselineFor({ "src/legacy.ts": legacyModule });
    const report = await audit(snapshot, { ...baseline, textAtBaseline: (path) => (path === "src/legacy.ts" ? legacyModule : (cleanSnapshot().files.find((f) => f.path === path)?.content ?? null)) });
    expect(report.passed).toBe(false);
    expect(report.findings.length).toBe(1);
    expect(report.legacyDebt?.length).toBe(1);
  });
});
