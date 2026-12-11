import fs from "node:fs";
import path from "node:path";
import type { MinGitRepoInspectorPort } from "./git-exec.js";
import { languageForPath, shouldSkipPath } from "./language.js";
import { isSensitivePath } from "./sensitive.js";
import type { ScannedFile, SensitivePathMeta } from "./types.js";

const TEXT_PROBE_BYTES = 8192;
/** The scan runs on the daemon's only thread, so both the walk and the content probes are bounded. */
export const MAX_WALKED_FILES = 20_000;
export const PROBE_BUDGET_MS = 3_000;
/** The whole walk plus its probes stops here and returns what it has (truncated: true). */
export const WALK_DEADLINE_MS = 10_000;

interface WalkBudget {
  readonly deadline: number;
  truncated: boolean;
}

/** A nested repository or a git worktree: its own .git (folder or file). Only the scanned root's own .git is used. */
function isNestedRepo(fullDir: string): boolean {
  return fs.existsSync(path.join(fullDir, ".git"));
}
const BINARY_EXTENSIONS = new Set(
  ".png .jpg .jpeg .gif .webp .ico .bmp .pdf .zip .gz .7z .rar .tar .exe .dll .so .dylib .node .bin .dat .mp3 .mp4 .mov .avi .wav .woff .woff2 .ttf .otf .db .sqlite .class .jar .wasm .pyc".split(" "),
);

function isBinaryFile(fullPath: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(fullPath, "r");
    const buf = Buffer.alloc(Math.min(TEXT_PROBE_BYTES, fs.fstatSync(fd).size || TEXT_PROBE_BYTES));
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    for (let i = 0; i < read; i += 1) {
      if (buf[i] === 0) return true;
    }
    return false;
  } catch {
    return true;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function walkUntrackedNonGit(
  root: string,
  relDir: string,
  out: string[],
  visitedInodes: Set<string>,
  budget: WalkBudget,
): void {
  const fullDir = path.join(root, relDir);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(fullDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= MAX_WALKED_FILES) return;
    if (performance.now() > budget.deadline) {
      budget.truncated = true;
      return;
    }
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (shouldSkipPath(rel)) continue;
    const full = path.join(root, rel);
    if (entry.isDirectory() && isNestedRepo(full)) continue;
    if (entry.isSymbolicLink()) {
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      const key = `${stat.dev}:${stat.ino}`;
      if (visitedInodes.has(key)) continue;
      visitedInodes.add(key);
      let target: fs.Stats;
      try {
        target = fs.statSync(full);
      } catch {
        continue;
      }
      if (target.isDirectory()) {
        walkUntrackedNonGit(root, rel, out, visitedInodes, budget);
      } else if (target.isFile()) {
        out.push(rel.replaceAll("\\", "/"));
      }
      continue;
    }
    if (entry.isDirectory()) {
      walkUntrackedNonGit(root, rel, out, visitedInodes, budget);
    } else if (entry.isFile()) {
      out.push(rel.replaceAll("\\", "/"));
    }
  }
}

export interface TreeWalkResult {
  readonly files: readonly ScannedFile[];
  readonly sensitiveSkipped: readonly SensitivePathMeta[];
  /** True when the walk or the stat pass hit WALK_DEADLINE_MS or the file cap: the list is partial. */
  readonly truncated?: boolean;
}

export function listRepoFiles(
  root: string,
  git: MinGitRepoInspectorPort,
  isGit: boolean,
  options: { readonly deadlineMs?: number } = {},
): TreeWalkResult {
  const relPaths = new Set<string>();
  const sensitiveSkipped: SensitivePathMeta[] = [];
  const started = performance.now();
  const budget: WalkBudget = { deadline: started + (options.deadlineMs ?? WALK_DEADLINE_MS), truncated: false };

  if (isGit) {
    for (const p of git.lsFiles(root)) {
      if (!shouldSkipPath(p)) relPaths.add(p);
    }
    for (const p of git.lsOthers(root)) {
      if (!shouldSkipPath(p)) relPaths.add(p);
    }
  } else {
    const discovered: string[] = [];
    walkUntrackedNonGit(root, "", discovered, new Set(), budget);
    for (const p of discovered) relPaths.add(p);
  }

  const files: ScannedFile[] = [];
  const probeUntil = performance.now() + PROBE_BUDGET_MS;
  for (const rel of [...relPaths].sort()) {
    if (performance.now() > budget.deadline) {
      budget.truncated = true;
      break;
    }
    if (isSensitivePath(rel)) {
      sensitiveSkipped.push({ path: rel, ignoredByGit: false, skippedAsSensitive: true });
      continue;
    }
    const full = path.join(root, rel);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const ext = path.extname(rel).toLowerCase();
    // Past the budget, the extension decides.
    const binary = performance.now() < probeUntil ? isBinaryFile(full) : BINARY_EXTENSIONS.has(ext);
    files.push({
      path: rel,
      bytes: stat.size,
      extension: ext,
      language: languageForPath(rel),
      tracked: isGit,
      isBinary: binary,
    });
  }

  return { files, sensitiveSkipped, truncated: budget.truncated || relPaths.size > MAX_WALKED_FILES };
}