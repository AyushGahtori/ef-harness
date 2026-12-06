import { createHash } from "node:crypto";
import { scanHardcodedData } from "./check-hardcoded-data.js";
import { scanTypeEscapes } from "./check-type-escapes.js";
import type { AddedLine } from "./diff-lines.js";
import { createLocalStaticAuditAstEngine } from "./local-ast-engine.js";
import { normalizePath } from "./path-match.js";
import type { StaticAuditAstEngine } from "./ports.js";
import type { StaticAuditFinding } from "./types.js";

/**
 * Debt an imported repository already had when the harness first read it (brownfield B1 records
 * it in `baseline_debt`). A gate reads it through this port to tell debt the user already had from
 * a defect a worker introduced. Only `open` and `waived` rows count as known.
 */
export interface BaselineDebtPort {
  isKnownDebt(fingerprint: string): boolean;
}

/** sha256(rule | path | normalized snippet). A debt line that moves keeps its identity. */
export function baselineDebtFingerprint(ruleId: string, file: string, snippet: string): string {
  const normalized = snippet.replace(/\s+/g, " ").trim();
  return createHash("sha256").update(`${ruleId}|${normalizePath(file)}|${normalized}`).digest("hex");
}

/** Findings that are about the diff itself, never about code that was already there. */
function neverLegacy(ruleId: string): boolean {
  return ruleId.startsWith("check11.") || ruleId.startsWith("check.") || ruleId === "check7.protected-path";
}

export interface DebtScope {
  readonly debt: BaselineDebtPort;
  /** Added or changed lines per file, as the gate computed them from the diff. */
  readonly addedLinesByFile: ReadonlyMap<string, readonly AddedLine[]>;
  /** Files whose known debt this task is explicitly cleaning up, so it stays blocking there. */
  readonly ownedPaths: readonly string[];
  /** Files the task creates: every line is the worker's, so nothing in them is legacy. */
  readonly addedFiles: ReadonlySet<string>;
}

export interface DebtPartition {
  readonly blocking: readonly StaticAuditFinding[];
  readonly legacy: readonly StaticAuditFinding[];
}

/**
 * A finding is legacy debt only if the repo already had it (its fingerprint is in the manifest), it
 * sits outside every line the worker changed, and the task does not own that file's debt. Anything
 * new, or inside the changed hunks, or in a file the task is cleaning up, still blocks.
 */
export function partitionBaselineDebt(findings: readonly StaticAuditFinding[], scope: DebtScope): DebtPartition {
  const blocking: StaticAuditFinding[] = [];
  const legacy: StaticAuditFinding[] = [];
  const owned = scope.ownedPaths.map(normalizePath);
  for (const finding of findings) {
    const file = normalizePath(finding.file);
    const changed = scope.addedLinesByFile.get(file) ?? [];
    const insideChange = changed.some((line) => line.line === finding.line);
    const known = scope.debt.isKnownDebt(baselineDebtFingerprint(finding.ruleId, file, finding.snippet));
    const isLegacy =
      !neverLegacy(finding.ruleId) &&
      known &&
      !insideChange &&
      !scope.addedFiles.has(file) &&
      !owned.some((path) => path === file);
    (isLegacy ? legacy : blocking).push(finding);
  }
  return { blocking, legacy };
}

export interface BaselineScanFile {
  readonly path: string;
  readonly content: string;
}

/**
 * Runs the gate's own per-file checks (AST markers, stubs, dead controls, swallowed errors, type
 * escapes, hard-coded data) over whole files as if every line were new. The result is what
 * `baseline_debt` stores, so the rule ids and snippets match what a later diff audit produces.
 */
export function scanBaselineDebtFindings(
  files: readonly BaselineScanFile[],
  options: { readonly astEngine?: StaticAuditAstEngine } = {},
): StaticAuditFinding[] {
  const engine = options.astEngine ?? createLocalStaticAuditAstEngine();
  const prepared = files.map((file) => ({ path: normalizePath(file.path), content: file.content }));
  const ast = engine.scan({
    files: prepared.map((file) => ({
      path: file.path,
      status: "added" as const,
      beforeText: "",
      afterText: file.content,
      addedLineCount: file.content.length === 0 ? 0 : file.content.split(/\r?\n/).length,
    })),
    approvedDeferralIds: [],
    contractFunctions: [],
    deletionDeclared: false,
    visibleExampleLiterals: [],
    taskSizeEstimateLines: null,
    mustBranchCount: null,
    errorHandlingRequiresSurface: true,
    excludedGeneratedPaths: [],
    seedFixturePaths: [],
  });
  const escapes = scanTypeEscapes(
    prepared.map((file) => {
      const lines = file.content.split(/\r?\n/);
      return { path: file.path, lines, added: lines.map((text, index) => ({ line: index + 1, text })) };
    }),
    [],
    [],
    [],
  );
  return [...ast.findings, ...scanHardcodedData(prepared, [], [], []), ...escapes.findings];
}
