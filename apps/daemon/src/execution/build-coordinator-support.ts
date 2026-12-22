/** Module-level helpers shared by BuildCoordinator and its method groups. */

import { deleteOwnedFolder, RefusedDeleteError } from "@ef-harness/db";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type ChangedFile, type WorkspaceFile } from "@ef-harness/completeness-gate";
import type { ProjectStateDb, SqlValue } from "@ef-harness/db";
import {
  GitWorkspace,
  type ProjectKind,
  type ScheduleGraph,
  type ScheduleTask,
  type TaskHoldReason,
} from "@ef-harness/planner";
import { opencode } from "@ef-harness/runtime-adapters";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";

/** Placeholder used only when no provider key is saved; real sessions go through `ProviderRelay`. */
export const FALLBACK_PROBE_BASE_URL = "http://127.0.0.1:18080/v1";

export const META_RUNTIME_PROBE = "runtime_probe_snapshot";

export const META_BUILD_CONTROL = "build_coordinator_control";

/** Project meta. `"true"` is the explicit red-warning opt-in for unsandboxed runs. */

export const HARNESS_VERSION = "ef-harness/0.1.0";

export interface ActiveSessionTrack {
  readonly sessionId: string;
  readonly taskId: string;
  readonly attemptId: string;
  readonly mode: "wrapped" | "stripped";
  readonly status: string;
  readonly pid: number;
  readonly worktreePath: string;
  readonly branchName: string;
  readonly adapter: opencode.OpenCodeRuntimeAdapter | null;
}

export interface PlannedTaskRow {
  readonly taskId: string;
  readonly featureId: string;
  readonly title: string;
  readonly level: string;
  readonly state: string;
  readonly writeScope: readonly string[];
  readonly dependsOn: readonly string[];
  readonly implementsRequirementIds: readonly string[];
  /** `smoke` marks a scaffolding task that may use the file-existence acceptance check. */
  readonly surface: string | null;
  /** What you asked to change after the task was planned (B5), in your words. */
  readonly changes?: readonly string[];
}

/** The task as a worker is told it: its title and every change you asked for. */
export function taskGoal(task: PlannedTaskRow): string {
  return [task.title, ...(task.changes ?? []).map((change) => `Change you must make: ${change}`)].join("\n");
}

export function defaultOpenCodeBinaryPath(configured?: string): string {
  return opencode.resolveOpenCodeBinaryPath(configured);
}

export function toProviderId(provider: string): opencode.ProviderId {
  if (
    provider === "openai" ||
    provider === "anthropic" ||
    provider === "openrouter" ||
    provider === "gemini" ||
    provider === "deepseek" ||
    provider === "ollama"
  ) {
    return provider;
  }
  return "openai";
}

export function toProjectKind(kind: string | null): ProjectKind {
  if (kind === "cli_tool") return "cli_tool";
  if (kind === "api_service") return "api_service";
  return "web_saas";
}

export function buildScheduleGraph(
  tasks: readonly PlannedTaskRow[],
  baseCommit: string,
): ScheduleGraph {
  const successorsMap = new Map<string, { readonly to: string; readonly commDelayMs: number }[]>();
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      const list = successorsMap.get(dep) ?? [];
      list.push({ to: task.taskId, commDelayMs: 0 });
      successorsMap.set(dep, list);
    }
  }
  const scheduleTasks: ScheduleTask[] = tasks.map((task) => ({
    id: task.taskId,
    featureId: task.featureId,
    // The scheduler wants a lowercase name; the git branches themselves keep the feature id.
    featureSlug: task.featureId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "feature",
    waveIndex: 1,
    writeScope: [...task.writeScope],
    avgExecTimeMs: 60_000,
    successors: successorsMap.get(task.taskId) ?? [],
    explicit: true,
    optionalPolish: false,
    difficulty: task.level === "L3" ? "complex" : task.level === "L2" ? "standard" : "trivial",
    riskTags: [],
    role: "worker",
    hintStep: 0,
    briefVersion: 1,
    baseCommit,
  }));
  return { tasks: scheduleTasks };
}

export function toWorkerLevel(level: string): "junior" | "mid" | "senior" | "principal" {
  const lower = level.toLowerCase();
  if (lower === "l3" || lower === "senior") return "senior";
  if (lower === "l2" || lower === "mid") return "mid";
  if (lower === "principal") return "principal";
  return "junior";
}

export function toTaskHoldReason(raw: string): TaskHoldReason {
  if (
    raw === "budget" ||
    raw === "user_pause" ||
    raw === "requirement_change" ||
    raw === "ccr" ||
    raw === "governor" ||
    raw === "editor_overlap"
  ) {
    return raw;
  }
  return "user_pause";
}

/**
 * The sealed check reads the feature snapshot's file bytes. The base tree fails because it does
 * not contain the verified leaf. An empty leaf has nothing to prove, so it contributes no check.
 */
export function wiringContentChecks(checkId: string, files: readonly WorkspaceFile[]) {
  const expected = files
    .map((file) => ({ path: normalizePosixRel(file.path), content: file.content }))
    .filter((file) => file.path.length > 0);
  if (expected.length === 0) return [];
  return [
    {
      id: checkId,
      run(snapshot: { readonly files: ReadonlyMap<string, string> }) {
        // Windows checkouts turn LF into CRLF; that alone is not a difference.
        const lines = (text: string | undefined) => text?.replace(/\r\n/g, "\n");
        const missing = expected.filter((file) => lines(snapshot.files.get(file.path)) !== lines(file.content));
        if (missing.length > 0) {
          return {
            pass: false,
            observed: `verified content missing: ${missing.map((file) => file.path).join(",")}`,
          };
        }
        return { pass: true, observed: `feature tree matches ${expected.length} verified files` };
      },
    },
  ];
}

export function readChangedWorkspaceFiles(
  git: GitWorkspace,
  baseSha: string,
  candidateSha: string,
  worktreePath: string,
  range = false,
): {
  readonly workspaceFiles: WorkspaceFile[];
  readonly changedFiles: ChangedFile[];
  readonly diffText: string;
} {
  const changedPaths = range
    ? git.changedPathsBetween(baseSha, candidateSha)
    : git.changedPaths(candidateSha);
  const diffText = range ? git.showRangePatch(baseSha, candidateSha) : git.showPatch(candidateSha);
  const workspaceFiles: WorkspaceFile[] = [];
  const changedFiles: ChangedFile[] = [];
  for (const rel of changedPaths) {
    const full = path.join(worktreePath, rel);
    const exists = fs.existsSync(full) && fs.statSync(full).isFile();
    const content = exists ? fs.readFileSync(full, "utf8") : "";
    workspaceFiles.push({ path: rel, content });
    changedFiles.push({
      path: rel,
      status: exists ? "added" : "deleted",
      ...(exists ? { afterText: content } : {}),
    });
  }
  if (workspaceFiles.length === 0 && diffText.trim().length === 0) {
    return { workspaceFiles: [], changedFiles: [], diffText: `base:${baseSha}..${candidateSha}` };
  }
  return { workspaceFiles, changedFiles, diffText };
}

export function sqlAll(
  db: ProjectStateDb,
  sql: string,
  params: readonly SqlValue[] = [],
): Array<Record<string, unknown>> {
  return db.writer.prepare(sql).all(params) as Array<Record<string, unknown>>;
}

export function sqlRun(db: ProjectStateDb, sql: string, params: readonly SqlValue[] = []): void {
  db.writer.prepare(sql).run(params);
}

export function projectDataDirOf(runtime: ActiveProjectRuntime): string {
  return path.dirname(runtime.stateDbPath);
}

export function randomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString("hex");
}

/** Best-effort recursive delete that tolerates Windows holding handles briefly. */
export function removeDirectoryWithRetry(directory: string): void {
  try {
    deleteOwnedFolder(directory, path.dirname(directory));
  } catch (error) {
    // A refused delete is a bug in the caller and is never hidden.
    if (error instanceof RefusedDeleteError) throw error;
    // A leftover per-attempt config directory is not a task failure; the next run rewrites it.
  }
}

/**
 * Default acceptance script for a task without sealed expectations: every literal path in the
 * task's write scope must exist in the clean checkout, and at least one source file must exist.
 * (A glob-only scope falls back to the non-empty-source marker.)
 *
 * Legacy path: only an explicitly smoke/phase0 task may reach this. Product tasks are verified by
 * the executable checks collected from `state.db` (see `acceptance-checks.ts`).
 */
export function buildScopeAcceptanceScript(writeScope: readonly string[]): string {
  const literals = writeScope.filter((entry) => entry.length > 0 && !/[*?{[!]/.test(entry));
  return [
    'import fs from "node:fs";',
    'import path from "node:path";',
    `const required = ${JSON.stringify(literals)};`,
    "const missing = required.filter((rel) => !fs.existsSync(path.join(process.cwd(), rel)));",
    "const files = [];",
    "const walk = (dir) => {",
    "  if (!fs.existsSync(dir)) return;",
    "  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {",
    "    const full = path.join(dir, entry.name);",
    "    if (entry.isDirectory()) { if (!entry.name.startsWith('.')) walk(full); }",
    "    else if (entry.isFile() && /\\.(ts|tsx|js|mjs|cjs|css|html)$/i.test(entry.name)) files.push(full);",
    "  }",
    "};",
    "walk(process.cwd());",
    "const ok = missing.length === 0 && files.length > 0;",
    'process.stdout.write(JSON.stringify({ tests: [{ id: "scope-acceptance", status: ok ? "pass" : "fail", observed: { missing, fileCount: files.length } }] }));',
    "process.exit(ok ? 0 : 1);",
  ].join("\n");
}

export function normalizePosixRel(filePath: string): string {
  return filePath.replaceAll("\\", "/");
}

/** `git status --porcelain -uall` for a repository, or null when git cannot answer. */
export function readPorcelain(repoPath: string): readonly string[] | null {
  const result = spawnSync("git", ["-C", repoPath, "status", "--porcelain", "-uall"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 20_000,
  });
  if (result.status !== 0 || typeof result.stdout !== "string") return null;
  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.slice(3).trim())
    .filter((line) => line.length > 0);
}

function matchWriteScope(file: string, writeScope: readonly string[]): boolean {
  const normalized = normalizePosixRel(file);
  return writeScope.some((entry) => {
    const scope = normalizePosixRel(entry).replace(/\/$/, "");
    if (scope.length === 0) return false;
    if (scope.includes("*")) {
      const pattern = new RegExp(
        `^${scope
          .split("*")
          .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
          .join("[^/]*")}$`,
      );
      return pattern.test(normalized);
    }
    return normalized === scope || normalized.startsWith(`${scope}/`);
  });
}

/**
 * The git diff is the truth: a turn that reports success but leaves the worktree clean has produced
 * nothing, and a write that escaped into the main repository is a containment breach. Both fail the
 * attempt here instead of flowing into the audit as a pass.
 */
export function assertAttemptContainment(input: {
  readonly worktreePath: string;
  readonly mainRepoPath: string;
  readonly mainRepoBaseline: readonly string[];
  readonly writeScope: readonly string[];
}): { readonly reason: string; readonly detail: Record<string, unknown> } | null {
  const worktreePaths = readPorcelain(input.worktreePath);
  if (worktreePaths === null) return null;
  if (worktreePaths.length === 0) {
    return { reason: "empty_candidate_diff", detail: { worktreePaths: [] } };
  }
  const mainRepoPaths = (readPorcelain(input.mainRepoPath) ?? []).filter(
    (entry) => !input.mainRepoBaseline.includes(entry),
  );
  if (mainRepoPaths.length > 0) {
    return { reason: "containment_escape_main_repo", detail: { worktreePaths, mainRepoPaths } };
  }
  const outside = worktreePaths.filter((file) => !matchWriteScope(file, input.writeScope));
  if (outside.length > 0) {
    return { reason: "out_of_scope_write", detail: { worktreePaths, outside } };
  }
  return null;
}

export function taskBandForPlannedTask(task: {
  readonly title: string;
  readonly writeScope: readonly string[];
}): "S" | "M" | "L" {
  if (
    /auth|migrat|schema|security|payment|realtime|sync|concurrency/i.test(task.title) ||
    task.writeScope.length >= 6
  ) {
    return "L";
  }
  if (task.writeScope.length <= 2 && !/integrat|pipeline|architect/i.test(task.title)) {
    return "S";
  }
  return "M";
}

export function evaluateScreenWorkspaceEvidence(
  workspaceFiles: readonly WorkspaceFile[],
  accepted: boolean,
): { readonly accessibilityClean: boolean; readonly layoutClean: boolean } {
  if (!accepted) return { accessibilityClean: false, layoutClean: false };
  const uiFiles = workspaceFiles.filter((f) => /\.(?:tsx|jsx|html)$/i.test(f.path));
  for (const file of uiFiles) {
    if (file.content.includes("EF_HARNESS_CONTRACT_STUB_NOT_IMPLEMENTED")) {
      return { accessibilityClean: false, layoutClean: false };
    }
    if (
      /<(?:button|a)\b[^>]*>\s*<\/(?:button|a)>/i.test(file.content) &&
      !/aria-label/i.test(file.content)
    ) {
      return { accessibilityClean: false, layoutClean: true };
    }
  }
  return { accessibilityClean: true, layoutClean: true };
}

/** The most a brief may carry up front, about 4,000 tokens. Everything past it is looked up with search. */
export const MAX_BRIEF_CHARS = 16_000;
const CUT = "\n…(cut here: read the rest with kb.search)";

const PROTECTED_SECTION_RE =
  /(?:^|\n)#+\s*(?:rules?|invariants?|edge cases?|must survive|must do|handoffs?|acceptance|checklist|checks?|done when|write scope|contract|constraints?)\b|\b(?:acceptance criteria|must survive|write_scope|invariants?)\b/i;

function isProtectedBriefParagraph(paragraph: string): boolean {
  return PROTECTED_SECTION_RE.test(paragraph);
}

/**
 * Shortens background and opening project paragraphs first until the brief fits,
 * keeping rules, edge cases, handoffs, and acceptance checklists intact (B5).
 */
export function limitBrief(text: string, max = MAX_BRIEF_CHARS): string {
  if (text.length <= max) return text;
  const parts = text.split("\n\n");
  const total = () => parts.reduce((sum, part) => sum + part.length + 2, 0);

  // Pass 1: trim only non-protected (background / opening project) paragraphs first.
  const trimPool = (indices: readonly number[], minKeep: number): void => {
    while (total() > max) {
      let longest = -1;
      for (const idx of indices) {
        if (parts[idx]!.length <= minKeep + CUT.length) continue;
        if (longest === -1 || parts[idx]!.length > parts[longest]!.length) longest = idx;
      }
      if (longest === -1) break;
      const keep = Math.max(minKeep, parts[longest]!.length - (total() - max) - CUT.length);
      if (keep + CUT.length >= parts[longest]!.length) break;
      parts[longest] = `${parts[longest]!.slice(0, keep)}${CUT}`;
    }
  };

  const backgroundIndices = parts
    .map((part, idx) => ({ idx, protected: isProtectedBriefParagraph(part) }))
    .filter((entry) => !entry.protected)
    .map((entry) => entry.idx);
  const allIndices = parts.map((_, idx) => idx);

  trimPool(backgroundIndices, 120);
  if (total() > max) {
    // Pass 2: drop trailing background paragraphs completely before ever cutting protected rules/acceptance.
    for (let i = backgroundIndices.length - 1; i >= 0 && total() > max; i -= 1) {
      const idx = backgroundIndices[i]!;
      if (parts[idx]!.length > CUT.length + 40) {
        parts[idx] = `${parts[idx]!.slice(0, 40)}${CUT}`;
      }
    }
  }
  if (total() > max) {
    trimPool(allIndices, 200);
  }
  const joined = parts.join("\n\n");
  if (joined.length <= max) return joined;
  // Last resort: preserve the tail (rules/acceptance) rather than truncating the end off.
  const headLen = Math.min(120, Math.max(0, max - CUT.length - 1));
  const keepTail = Math.max(0, max - headLen - CUT.length - 1);
  return `${joined.slice(0, headLen)}${CUT}\n${joined.slice(joined.length - keepTail)}`.slice(0, max);
}
