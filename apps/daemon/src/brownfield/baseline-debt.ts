import fs from "node:fs";
import path from "node:path";
import { l1Codemap } from "@ef-harness/brownfield";
import { baselineDebtFingerprint, scanBaselineDebtFindings, type BaselineDebtPort } from "@ef-harness/completeness-gate";
import type { ProjectStateDb } from "@ef-harness/db";

const SCANNED_EXTENSIONS = /\.(tsx?|jsx?|mjs|cjs|py|go|rs)$/i;
const MAX_FILE_BYTES = 512 * 1024;

/**
 * Bumped when the scan's rules or fingerprints change, so rows written by an older scan are
 * superseded instead of silently never matching. Version 2: the scan runs the gate's own checks, so
 * a later diff audit produces the same rule ids and fingerprints.
 */
export const BASELINE_DEBT_SCAN_VERSION = 2;

export interface BaselineDebtRow {
  readonly fingerprint: string;
  readonly baselineCommit: string;
  readonly path: string;
  readonly ruleId: string;
  readonly line: number;
  readonly status: "open" | "fixed" | "waived" | "superseded";
}

/** The same fingerprint the gate computes for a finding in a diff audit. */
export const debtFingerprint = baselineDebtFingerprint;

export interface BaselineDebtScanResult {
  readonly filesScanned: number;
  readonly rows: readonly BaselineDebtRow[];
}

/**
 * Runs the gate's own per-file checks over every source file of the baseline checkout and returns
 * one row per distinct finding. Nothing here is a verdict: it records what was already there, so a
 * later gate can tell the user's debt from a defect a worker introduced.
 */
export function scanBaselineDebt(input: {
  readonly root: string;
  readonly baselineCommit: string;
  readonly candidatePaths: readonly string[];
}): BaselineDebtScanResult {
  const filter = new l1Codemap.GeneratedAndVendoredFilter();
  const files: { path: string; content: string }[] = [];
  for (const rel of input.candidatePaths) {
    if (!SCANNED_EXTENSIONS.test(rel)) continue;
    const abs = path.join(input.root, rel);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
    const content = fs.readFileSync(abs, "utf8");
    if (filter.shouldSkip(rel, content, stat.size).skip) continue;
    files.push({ path: rel, content });
  }
  const known = new Set(files.map((file) => file.path));
  const rows = new Map<string, BaselineDebtRow>();
  for (const finding of scanBaselineDebtFindings(files)) {
    if (!known.has(finding.file)) continue;
    const fingerprint = debtFingerprint(finding.ruleId, finding.file, finding.snippet);
    if (rows.has(fingerprint)) continue;
    rows.set(fingerprint, {
      fingerprint,
      baselineCommit: input.baselineCommit,
      path: finding.file,
      ruleId: finding.ruleId,
      line: finding.line,
      status: "open",
    });
  }
  return { filesScanned: files.length, rows: [...rows.values()] };
}

/**
 * Replaces the open debt with a fresh scan. A waived row stays waived (the user decided that), a
 * fingerprint that is no longer found is marked fixed rather than deleted, and one an older scan
 * superseded is open again if the current scan finds it.
 */
export function storeBaselineDebt(
  stateDb: ProjectStateDb,
  rows: readonly BaselineDebtRow[],
  options: { readonly supersedeOpen?: boolean } = {},
): void {
  const writer = stateDb.writer;
  writer.exec("BEGIN IMMEDIATE");
  try {
    // An older scan used other rules or fingerprints: its open rows can never match again.
    if (options.supersedeOpen === true) writer.run("UPDATE baseline_debt SET status = 'superseded' WHERE status = 'open'");
    const present = new Set(rows.map((row) => row.fingerprint));
    const existing = writer.all("SELECT fingerprint, status FROM baseline_debt") as Array<{ fingerprint: string; status: string }>;
    for (const row of existing) {
      if (row.status === "open" && !present.has(row.fingerprint)) {
        writer.run("UPDATE baseline_debt SET status = 'fixed' WHERE fingerprint = ?", [row.fingerprint]);
      }
    }
    for (const row of rows) {
      writer.run(
        `INSERT INTO baseline_debt(fingerprint, baseline_commit, path, rule_id, line, status)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(fingerprint) DO UPDATE SET path = excluded.path, line = excluded.line,
           status = CASE WHEN baseline_debt.status = 'waived' THEN 'waived' ELSE 'open' END`,
        [row.fingerprint, row.baselineCommit, row.path, row.ruleId, row.line, row.status],
      );
    }
    writer.exec("COMMIT");
  } catch (error) {
    writer.exec("ROLLBACK");
    throw error;
  }
}

export function readBaselineDebt(stateDb: ProjectStateDb): readonly BaselineDebtRow[] {
  const rows = stateDb.writer.all(
    "SELECT fingerprint, baseline_commit, path, rule_id, line, status FROM baseline_debt ORDER BY path, line, rule_id",
  ) as Array<{ fingerprint: string; baseline_commit: string; path: string; rule_id: string; line: number; status: BaselineDebtRow["status"] }>;
  return rows.map((row) => ({
    fingerprint: row.fingerprint,
    baselineCommit: row.baseline_commit,
    path: row.path,
    ruleId: row.rule_id,
    line: row.line,
    status: row.status,
  }));
}

/**
 * The gate's view of the manifest. `open` and `waived` rows are known debt; `fixed` and
 * `superseded` are not, so a defect that comes back after being fixed blocks again.
 */
export function createBaselineDebtPort(stateDb: ProjectStateDb): BaselineDebtPort {
  const known = new Set(
    (stateDb.writer.all("SELECT fingerprint FROM baseline_debt WHERE status IN ('open','waived')") as Array<{ fingerprint: string }>).map(
      (row) => row.fingerprint,
    ),
  );
  return { isKnownDebt: (fingerprint) => known.has(fingerprint) };
}
