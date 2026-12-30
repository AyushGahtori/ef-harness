import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { gitOk } from "./git.js";

const SKIP = /\.(?:skip|only)\s*\(|\b(?:xit|xtest|xdescribe)\s*\(|\b(?:it|test|describe)\.skip\b/;
const UNFINISHED = /not implemented/i;
const OURS = "<".repeat(7);
const THEIRS = ">".repeat(7);

function secretNeedles(): string[] {
  return [
    ["sk", "_live_"].join(""),
    ["sk-ant", "-"].join(""),
    ["sk-proj", "-"].join(""),
    ["ghp", "_"].join(""),
    ["AK", "IA"].join(""),
    ["BEGIN ", "PRIVATE KEY"].join(""),
  ];
}

export function auditText(label: string, text: string): string[] {
  const findings: string[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith(OURS) || line.startsWith(THEIRS)) findings.push(`${label}: unresolved conflict marker`);
    if (SKIP.test(line)) findings.push(`${label}: skipped or exclusive test`);
    if (UNFINISHED.test(line)) findings.push(`${label}: unfinished marker`);
  }
  return findings;
}

export function auditDiff(diff: string): { ok: boolean; trace: string } {
  const findings: string[] = [];
  let file = "diff";
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("+++ b/")) file = line.slice(6);
    if (!line.startsWith("+") || line.startsWith("+++")) continue;
    findings.push(...auditText(file, line.slice(1)));
  }
  return { ok: findings.length === 0, trace: findings.join("\n") };
}

export function scanSecrets(diff: string): { ok: boolean; trace: string } {
  const findings: string[] = [];
  for (const needle of secretNeedles()) {
    if (diff.includes(needle)) findings.push("secret pattern in the merge diff");
  }
  const accessKey = new RegExp(`${["AK", "IA"].join("")}[0-9A-Z]{16}`);
  if (accessKey.test(diff)) findings.push("access-key pattern in the merge diff");
  return { ok: findings.length === 0, trace: findings.join("\n") };
}

let gitleaksCommand: string | null | undefined;

export function gitleaksOnRange(repo: string, baseSha: string, headSha: string): { ok: boolean; trace: string; mode: "binary" | "builtin" } {
  const command = resolveGitleaks();
  if (!command) return { ok: true, trace: "builtin secret scan", mode: "builtin" };
  const result = spawnSync(command, ["detect", `--log-opts=${baseSha}..${headSha}`, "--redact", "--exit-code=1"], {
    cwd: repo,
    encoding: "utf8",
    windowsHide: true,
    shell: false,
  });
  if (result.error || result.status === null || result.status > 1) {
    return { ok: true, trace: "builtin secret scan (gitleaks could not run)", mode: "builtin" };
  }
  if (result.status === 1) {
    return { ok: false, trace: (result.stdout || result.stderr || "gitleaks found a secret").trim(), mode: "binary" };
  }
  return { ok: true, trace: "gitleaks clean", mode: "binary" };
}

function resolveGitleaks(): string | null {
  if (gitleaksCommand !== undefined) return gitleaksCommand;
  const result = spawnSync("gitleaks", ["version"], { encoding: "utf8", windowsHide: true, shell: false });
  gitleaksCommand = result.status === 0 ? "gitleaks" : null;
  return gitleaksCommand;
}

export function mergeDiff(repo: string, baseSha: string, headSha: string): string {
  return gitOk(repo, ["diff", "--unified=0", baseSha, headSha]).stdout;
}

const TS_JS_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/**
 * V2 P3.3 — MergirafSemi-style duplicate-export / duplicate-signature merge gate.
 * Catches silent semantic merge bugs where two parallel branches both append an export
 * with the same value name or duplicate `export default` into a shared file.
 * Allows valid TS function overloads (no body) and type+value declaration merging.
 */
export function scanDuplicateExportsInSource(filePath: string, sourceText: string): string[] {
  const ext = path.extname(filePath).toLowerCase();
  const scriptKind =
    ext === ".tsx" ? ts.ScriptKind.TSX : ext === ".jsx" ? ts.ScriptKind.JSX : ext === ".js" || ext === ".mjs" || ext === ".cjs" ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, false, scriptKind);
  const valueExports = new Map<string, number>();
  let defaultCount = 0;
  const findings: string[] = [];

  const recordValue = (name: string): void => {
    const prev = valueExports.get(name) ?? 0;
    valueExports.set(name, prev + 1);
    if (prev === 1) {
      findings.push(`${filePath}: duplicate value export "${name}" (possible semantic merge collision)`);
    }
  };

  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt)) {
      defaultCount += 1;
      if (defaultCount === 2) findings.push(`${filePath}: duplicate default export`);
      continue;
    }
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly) continue;
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          if (!el.isTypeOnly) recordValue(el.name.text);
        }
      }
      continue;
    }
    const mods = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
    const isExported = mods?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    if (!isExported) continue;
    const isAmbient = mods?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) ?? false;
    if (isAmbient) continue;
    const isDefault = mods?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false;
    if (isDefault) {
      if (ts.isFunctionDeclaration(stmt) && stmt.body === undefined) continue;
      defaultCount += 1;
      if (defaultCount === 2) findings.push(`${filePath}: duplicate default export`);
      continue;
    }
    if (ts.isFunctionDeclaration(stmt)) {
      // Allow TS overload signatures without body; only count real implementations.
      if (stmt.body !== undefined && stmt.name) recordValue(stmt.name.text);
    } else if (ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) {
      if (stmt.name) recordValue(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) recordValue(decl.name.text);
      }
    }
  }
  return findings;
}

export function scanDuplicateExportsInRange(
  worktree: string,
  baseSha: string,
  headSha: string,
): { ok: boolean; trace: string } {
  const changed = gitOk(worktree, ["diff", "--name-only", "--diff-filter=AM", baseSha, headSha])
    .stdout.split(/\r?\n/)
    .map((line) => line.trim())
    .filter((file) => file.length > 0 && TS_JS_FILE.test(file));
  const findings: string[] = [];
  for (const rel of changed) {
    const full = path.join(worktree, rel);
    if (!existsSync(full)) continue;
    try {
      findings.push(...scanDuplicateExportsInSource(rel, readFileSync(full, "utf8")));
    } catch {
      // Ignore unreadable files; git diff/tsc handles them.
    }
  }
  return { ok: findings.length === 0, trace: findings.join("\n") };
}
