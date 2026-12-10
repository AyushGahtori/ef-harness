// covers: AREA-VERIFY — the baseline text may come from an async source (git show); the audit awaits it and reaches the same verdict as a sync baseline
import { baselineDebtFingerprint, createCompletenessGateRunner, scanBaselineDebtFindings } from "@ef-harness/completeness-gate";
import { describe, expect, it } from "vitest";

import { bindCompletenessGateStaticAudit, DeterministicRepoAuditor, type FinalAuditBaseline } from "../../src/final-audit/deterministic-repo-auditor.js";
import { cleanSnapshot, marker, passingCases } from "./support.js";

const legacyLine = `// ${marker("todo")}: convert currency`;
const legacyModule = `export const rate = 1;\n${legacyLine}\n`;

function baselineFor(files: Record<string, string>, textAtBaseline: FinalAuditBaseline["textAtBaseline"]): FinalAuditBaseline {
  const known = new Set(
    scanBaselineDebtFindings(Object.entries(files).map(([path, content]) => ({ path, content }))).map((f) =>
      baselineDebtFingerprint(f.ruleId, f.file, f.snippet),
    ),
  );
  return {
    debt: { isKnownDebt: (fingerprint) => known.has(fingerprint) },
    textAtBaseline,
    registry: {
      names: [
        { kind: "db_table", value: "orders", feature: "shared", owner: "shared" },
        { kind: "env_var", value: "MAIL_HOST", feature: "shared", owner: "shared" },
      ],
    },
  };
}

/** Every other file is unchanged from the clean snapshot, as in the legacy-debt test. */
function unchanged(path: string): string | null {
  return cleanSnapshot().files.find((f) => f.path === path)?.content ?? null;
}

async function audit(snapshot: ReturnType<typeof cleanSnapshot>, baseline: FinalAuditBaseline) {
  const auditor = new DeterministicRepoAuditor({
    fixCostUnits: 1n,
    staticAudit: bindCompletenessGateStaticAudit(createCompletenessGateRunner(), { fixCostUnits: 1n, baseline }),
  });
  return auditor.auditAll(
    snapshot,
    { async run() { return { passed: true, detail: "ok" }; } },
    { async runCombined() { return { passed: true, cases: passingCases() }; } },
  );
}

describe("final audit with an async baseline (daemon git show)", () => {
  it("an async textAtBaseline keeps unchanged legacy debt advisory, exactly like the sync one", async () => {
    const snapshot = cleanSnapshot();
    snapshot.files.push({ path: "src/legacy.ts", content: legacyModule });
    const texts: Record<string, string> = { "src/legacy.ts": legacyModule };

    const syncReport = await audit(snapshot, baselineFor({ "src/legacy.ts": legacyModule }, (path) => texts[path] ?? unchanged(path)));
    const asyncReport = await audit(
      snapshot,
      baselineFor({ "src/legacy.ts": legacyModule }, async (path) => {
        await Promise.resolve();
        return texts[path] ?? unchanged(path);
      }),
    );

    expect(asyncReport.passed).toBe(syncReport.passed);
    expect(asyncReport.passed).toBe(true);
    expect(asyncReport.findings).toEqual(syncReport.findings);
    expect(asyncReport.legacyDebt?.length).toBe(syncReport.legacyDebt?.length);
    expect(asyncReport.legacyDebt?.length).toBeGreaterThan(0);
  });

  it("an async baseline that says the file is new (null) still fails on a new marker the build added", async () => {
    const snapshot = cleanSnapshot();
    snapshot.files.push({ path: "src/legacy.ts", content: `${legacyModule}// ${marker("fix")} added by the build\n` });
    const report = await audit(
      snapshot,
      baselineFor({ "src/legacy.ts": legacyModule }, async (path) => (path === "src/legacy.ts" ? legacyModule : unchanged(path))),
    );
    expect(report.passed).toBe(false);
    expect(report.legacyDebt?.length).toBe(1);
  });
});
