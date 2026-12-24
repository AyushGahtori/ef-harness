import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { execGit } from "@ef-harness/git-engine";
import { listDirtyEntries } from "./hygiene.js";
import { BUILTIN_RADAR_RULE_PACK, stage0GlobToRegExp, scanRedFlagRadar, type RadarFile, type RadarRule, type RadarSeverity } from "./radar.js";
import { findUndeclaredImports } from "./seam-checks.js";
import { SIDECAR_DIR, SidecarValidationError, parseTaskExportSidecar, type TaskExportSidecar } from "./sidecar.js";

/**
 * Stage 0, reform 4: the worker's own zero-token pre-commit gate. It runs while the worker's
 * context still holds its design, so a flagged import or shadow default costs a short warm retry
 * instead of a cold cross-branch audit later.
 */
export type ShiftLeftFindingCode =
  | "dirty_worktree"
  | "radar_hit"
  | "undeclared_dependency"
  | "invalid_sidecar"
  | "kernel_owned_file_edited";

export interface ShiftLeftFinding {
  readonly code: ShiftLeftFindingCode;
  readonly severity: RadarSeverity;
  readonly path: string;
  readonly line: number;
  readonly ruleId: string;
  readonly message: string;
  readonly fingerprint: string;
}

export interface ShiftLeftGateInput {
  readonly worktree: string;
  /** The ref the task branched from. Only files changed since the merge base are scanned. */
  readonly baseRef: string;
  readonly rules?: readonly RadarRule[];
  readonly baselineFingerprints?: ReadonlySet<string>;
  /**
   * Globs of files only the kernel may write (barrels, manifests, registries). A direct edit is a
   * finding; the worker declares the change in its sidecar instead. Empty by default.
   */
  readonly kernelOwnedGlobs?: readonly string[];
  /** Default true: staged, unstaged or untracked leftovers fail the gate. */
  readonly requireCleanWorktree?: boolean;
}

export interface ShiftLeftGateResult {
  readonly ok: boolean;
  readonly changedFiles: readonly string[];
  readonly sidecars: readonly TaskExportSidecar[];
  readonly findings: readonly ShiftLeftFinding[];
}

const MAX_SCAN_BYTES = 1_000_000;
const BLOCKING: ReadonlySet<RadarSeverity> = new Set(["CRITICAL", "HIGH"]);

export async function runShiftLeftGate(input: ShiftLeftGateInput): Promise<ShiftLeftGateResult> {
  const findings: ShiftLeftFinding[] = [];
  if (input.requireCleanWorktree ?? true) {
    for (const entry of await listDirtyEntries(input.worktree)) {
      findings.push({
        code: "dirty_worktree",
        severity: "HIGH",
        path: entry.path,
        line: 0,
        ruleId: "HYGIENE_CLEAN_WORKTREE",
        message: `uncommitted change (${entry.code.trim() || "?"}) would be lost when the task closes`,
        fingerprint: "",
      });
    }
  }
  const changedFiles = await changedSince(input.worktree, input.baseRef);
  const files = readScannable(input.worktree, changedFiles);

  const sidecars: TaskExportSidecar[] = [];
  for (const file of files.filter((item) => item.path.startsWith(`${SIDECAR_DIR}/`) && item.path.endsWith(".json"))) {
    try {
      sidecars.push(parseTaskExportSidecar(JSON.parse(file.text) as unknown, file.path));
    } catch (error) {
      const message = error instanceof SidecarValidationError ? error.issues.join("; ") : error instanceof Error ? error.message : String(error);
      findings.push({
        code: "invalid_sidecar",
        severity: "HIGH",
        path: file.path,
        line: 0,
        ruleId: "SIDECAR_SCHEMA",
        message,
        fingerprint: "",
      });
    }
  }

  const owned = (input.kernelOwnedGlobs ?? []).map(stage0GlobToRegExp);
  for (const file of changedFiles) {
    if (owned.some((glob) => glob.test(file))) {
      findings.push({
        code: "kernel_owned_file_edited",
        severity: "HIGH",
        path: file,
        line: 0,
        ruleId: "KERNEL_OWNED_FILE",
        message: "shared file edited directly; declare the export, dependency or registration in .harness/exports/<task>.json",
        fingerprint: "",
      });
    }
  }

  const rules =
    input.rules ??
    (hasDatabaseCodeModule(input.worktree)
      ? BUILTIN_RADAR_RULE_PACK
      : BUILTIN_RADAR_RULE_PACK.filter((rule) => rule.id !== "R3_ROGUE_SQLITE_DRIVER_OUTSIDE_DB"));

  for (const hit of scanRedFlagRadar(files, {
    rules,
    ...(input.baselineFingerprints ? { baselineFingerprints: input.baselineFingerprints } : {}),
  })) {
    findings.push({
      code: "radar_hit",
      severity: hit.severity,
      path: hit.path,
      line: hit.line,
      ruleId: hit.ruleId,
      message: `${hit.excerpt} -> ${hit.remediationHint}`,
      fingerprint: hit.fingerprint,
    });
  }

  for (const miss of findUndeclaredImports(input.worktree, files, sidecars)) {
    findings.push({
      code: "undeclared_dependency",
      severity: "HIGH",
      path: miss.path,
      line: miss.line,
      ruleId: "R6_UNDECLARED_DEPENDENCY",
      message: `imports ${miss.packageName} but ${miss.manifest || "no package.json"} does not declare it; ${useInstead(miss.declared)}`,
      fingerprint: "",
    });
  }

  return {
    ok: !findings.some((finding) => BLOCKING.has(finding.severity)),
    changedFiles,
    sidecars,
    findings,
  };
}

/** A worker cannot install anything, so a refusal names what is there. */
function useInstead(declared: readonly string[]): string {
  const listed = declared.length === 0 ? "it lists none" : declared.slice(0, 40).join(", ");
  return `nothing can be installed in this task, so use a listed package (${listed}) or one of Node's own modules (SQLite: DatabaseSync from node:sqlite)`;
}

/** Compact warm-retry feedback for the worker: one line per finding, blocking ones first. */
export function renderShiftLeftFeedback(result: ShiftLeftGateResult, maxLines = 20): string {
  if (result.findings.length === 0) return "stage0 gate: clean";
  const ordered = [...result.findings].sort(
    (left, right) => Number(BLOCKING.has(right.severity)) - Number(BLOCKING.has(left.severity)),
  );
  const lines = ordered.slice(0, maxLines).map((finding) => {
    const at = finding.line > 0 ? `${finding.path}:${finding.line}` : finding.path;
    return `- [${finding.severity}] ${finding.ruleId} ${at}: ${finding.message}`;
  });
  const more = ordered.length > maxLines ? [`- ...and ${ordered.length - maxLines} more`] : [];
  return [`stage0 gate: ${result.ok ? "advisory" : "blocked"} (${result.findings.length} finding(s))`, ...lines, ...more].join("\n");
}

async function changedSince(worktree: string, baseRef: string): Promise<string[]> {
  const result = await execGit({ cwd: worktree, args: ["diff", "--name-only", "--diff-filter=ACMR", `${baseRef}...HEAD`] });
  if (result.exitCode !== 0) {
    throw new Error(`git diff against ${baseRef} failed: ${result.stderr.trim() || result.stdout.trim()}`);
  }
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .sort();
}

function readScannable(root: string, files: readonly string[]): RadarFile[] {
  const out: RadarFile[] = [];
  for (const rel of files) {
    const full = path.join(root, ...rel.split("/"));
    if (!existsSync(full)) continue;
    const stat = statSync(full);
    if (!stat.isFile() || stat.size > MAX_SCAN_BYTES) continue;
    const buffer = readFileSync(full);
    if (buffer.includes(0)) continue;
    out.push({ path: rel, text: buffer.toString("utf8") });
  }
  return out;
}

const DB_CODE_MODULE_RE = /(?:^|\/)(?:packages\/db|db|database)\/.*\.(?:ts|tsx|js|mjs|cjs|py)$/i;

/** True only when the repository already has a dedicated database code module that persistence can route through. */
function hasDatabaseCodeModule(worktree: string): boolean {
  const stack = [""];
  while (stack.length > 0) {
    const rel = stack.pop() ?? "";
    const dir = rel.length > 0 ? path.join(worktree, rel) : worktree;
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") continue;
      const childRel = rel.length > 0 ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        stack.push(childRel);
      } else if (entry.isFile() && DB_CODE_MODULE_RE.test(childRel)) {
        return true;
      }
    }
  }
  return false;
}
