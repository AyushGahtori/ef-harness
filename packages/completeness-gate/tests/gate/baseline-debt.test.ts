// covers: AREA-SPEC — baseline debt scoping (F-SB-04): the baseline scan sees the planted marker with the same rule id a diff audit uses
import { describe, expect, it } from "vitest";
import {
  baselineDebtFingerprint,
  createCompletenessGateRunner,
  scanBaselineDebtFindings,
  type BaselineDebtPort,
  type ChangedFile,
} from "../../src/gate/index.js";
import { added, makeLeaf } from "./support.js";

/** A 260-line module: a pre-existing unfinished marker at line 240, working code in lines 10-25. */
function legacyModule(options: { editedBody?: boolean } = {}): string {
  const lines: string[] = [];
  for (let line = 1; line <= 260; line += 1) lines.push(`export const filler${String(line)} = ${String(line)};`);
  lines[9] = "export function total(prices: readonly number[]): number {";
  lines[10] = options.editedBody === true ? "  return prices.reduce((sum, price) => sum + price, 0) * 1;" : "  return prices.reduce((sum, price) => sum + price, 0);";
  lines[11] = "}";
  lines[239] = "// TODO: handle currency conversion";
  return `${lines.join("\n")}\n`;
}

function manifestFor(path: string, content: string): BaselineDebtPort {
  const known = new Set(scanBaselineDebtFindings([{ path, content }]).map((f) => baselineDebtFingerprint(f.ruleId, f.file, f.snippet)));
  return { isKnownDebt: (fingerprint) => known.has(fingerprint) };
}

const modified = (path: string, beforeText: string, afterText: string): ChangedFile => ({ path, status: "modified", beforeText, afterText });
const runner = createCompletenessGateRunner();

describe("baseline debt scoping (F-SB-04)", () => {
  const path = "src/pricing.ts";
  const before = legacyModule();
  const baselineDebt = manifestFor(path, before);

  it("the baseline scan sees the planted marker with the same rule id a diff audit uses", () => {
    const findings = scanBaselineDebtFindings([{ path, content: before }]);
    expect(findings.map((f) => `${f.ruleId}@${String(f.line)}`)).toEqual(["ast.marker@240"]);
  });

  it("a worker editing lines 10-25 passes with the legacy marker at line 240 advisory", () => {
    const after = legacyModule({ editedBody: true });
    const withoutManifest = runner.runLeafStaticAudit(makeLeaf({ files: [modified(path, before, after)] }));
    expect(withoutManifest.passed).toBe(false);

    const report = runner.runLeafStaticAudit(makeLeaf({ files: [modified(path, before, after)], baselineDebt }));
    expect(report.passed).toBe(true);
    expect(report.findings).toEqual([]);
    expect(report.legacyFindings?.map((f) => `${f.ruleId}@${String(f.line)}`)).toEqual(["ast.marker@240"]);
    expect(report.receipt.legacyDebtCount).toBe(1);
    expect(report.landingSummary).toContain("Legacy debt already in the repo (not blocking): 1");
  });

  it("introducing a new marker in the same file fails, and the legacy one stays advisory", () => {
    const after = legacyModule({ editedBody: true }).replace("* 1;", "* 1; // FIXME: later");
    const report = runner.runLeafStaticAudit(makeLeaf({ files: [modified(path, before, after)], baselineDebt }));
    expect(report.passed).toBe(false);
    expect(report.findings.map((f) => `${f.ruleId}@${String(f.line)}`)).toEqual(["ast.marker@11"]);
    expect(report.legacyFindings).toHaveLength(1);
  });

  it("touching the legacy line itself makes it the worker's to fix", () => {
    const after = before.replace("// TODO: handle currency conversion", "// TODO: handle currency conversion and rounding");
    const report = runner.runLeafStaticAudit(makeLeaf({ files: [modified(path, before, after)], baselineDebt }));
    expect(report.passed).toBe(false);
    expect(report.findings[0]?.line).toBe(240);
    expect(report.legacyFindings).toEqual([]);
  });

  it("a task that owns the file's debt (a cleanup task) is held to all of it", () => {
    const after = legacyModule({ editedBody: true });
    const report = runner.runLeafStaticAudit(
      makeLeaf({ files: [modified(path, before, after)], baselineDebt, ownsBaselineDebtPaths: [path] }),
    );
    expect(report.passed).toBe(false);
    expect(report.findings.map((f) => f.line)).toEqual([240]);
  });

  it("a debt line that moved is still the same debt (the fingerprint ignores the line number)", () => {
    const shifted = `// header\n// header two\n${before}`;
    const report = runner.runLeafStaticAudit(makeLeaf({ files: [modified(path, before, shifted)], baselineDebt }));
    expect(report.passed).toBe(true);
    expect(report.legacyFindings?.map((f) => f.line)).toEqual([242]);
  });

  it("a new file is never legacy, even when its marker text matches a known one", () => {
    const report = runner.runLeafStaticAudit(
      makeLeaf({ files: [added("src/copy.ts", "// TODO: handle currency conversion\nexport const x = 1;\n")], baselineDebt }),
    );
    expect(report.passed).toBe(false);
    expect(report.legacyFindings).toEqual([]);
  });

  it("secrets and out-of-scope edits are never legacy", () => {
    const after = `${legacyModule({ editedBody: true })}`;
    const report = runner.runLeafStaticAudit(
      makeLeaf({ files: [modified(path, before, after)], baselineDebt, writeScope: ["src/other/**"] }),
    );
    expect(report.passed).toBe(false);
    expect(report.findings.some((f) => f.ruleId === "check11.out-of-scope")).toBe(true);
  });

  it("with no manifest (greenfield) behaviour is unchanged and nothing is legacy", () => {
    const report = runner.runLeafStaticAudit(makeLeaf({ files: [added("src/new.ts", "// TODO: x\nexport const a = 1;\n")] }));
    expect(report.passed).toBe(false);
    expect(report.legacyFindings).toEqual([]);
  });
});
