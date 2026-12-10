import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { l0Scan } from "@ef-harness/brownfield";

/** What the workspace looks like to git right now. Two equal states need no rescan. */
export interface WorkspaceGitState {
  readonly headSha: string | null;
  /** Paths git reports as modified, added, deleted or untracked (one entry per file). */
  readonly dirtyPaths: readonly string[];
  /** Identity of the uncommitted work: paths plus the content of each file that still exists. */
  readonly dirtyHash: string;
}

export interface WorkspaceGit {
  readState(root: string): WorkspaceGitState;
  /** Files that differ between two commits, or null when either commit is unknown to this clone. */
  changedBetween(root: string, fromSha: string, toSha: string): readonly string[] | null;
  trackedAndUntracked(root: string): readonly string[];
  recentSubjects(root: string, limit: number): readonly string[];
  /** How many of the last commits touched each file. A rough "what changes a lot" signal. */
  churnByPath(root: string): ReadonlyMap<string, number>;
}

function statusPaths(stdout: string): string[] {
  const paths = new Set<string>();
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    let rel = line.slice(3).trim();
    const arrow = rel.indexOf(" -> ");
    if (arrow >= 0) rel = rel.slice(arrow + 4);
    rel = rel.replace(/^"(.*)"$/, "$1");
    if (rel.length > 0) paths.add(rel.replaceAll("\\", "/"));
  }
  return [...paths].sort();
}

function hashDirty(root: string, dirtyPaths: readonly string[]): string {
  const hash = createHash("sha256");
  for (const rel of dirtyPaths) {
    hash.update(rel);
    hash.update("\0");
    try {
      const abs = path.join(root, rel);
      const stat = fs.statSync(abs);
      if (stat.isFile()) hash.update(fs.readFileSync(abs));
    } catch {
      hash.update("<deleted>");
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** The default implementation shells out through the same hermetic git the L0 scan uses. */
export function createWorkspaceGit(runner: l0Scan.MinGitCommandRunner = l0Scan.createMinGitRepoInspector().runner): WorkspaceGit {
  const out = (root: string, args: readonly string[]): string | null => {
    const result = runner.run(args, root);
    return result.exitCode === 0 ? result.stdout : null;
  };
  return {
    readState(root) {
      const head = out(root, ["rev-parse", "HEAD"])?.trim() ?? null;
      // --no-optional-locks: reading the status never refreshes the checkout's .git/index (Vision section 3).
      const status = out(root, ["--no-optional-locks", "status", "--porcelain", "-uall"]) ?? "";
      const dirtyPaths = statusPaths(status).filter((rel) => !rel.startsWith(".ef-harness/"));
      return { headSha: head && head.length > 0 ? head : null, dirtyPaths, dirtyHash: hashDirty(root, dirtyPaths) };
    },
    changedBetween(root, fromSha, toSha) {
      if (out(root, ["cat-file", "-e", `${fromSha}^{commit}`]) === null) return null;
      const diff = out(root, ["--no-optional-locks", "diff", "--name-only", "--no-renames", fromSha, toSha]);
      if (diff === null) return null;
      return diff
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    },
    trackedAndUntracked(root) {
      const split = (text: string | null): string[] => (text ?? "").split("\0").filter((entry) => entry.length > 0);
      const tracked = split(out(root, ["ls-files", "-z", "--cached", "--exclude-standard"]));
      const others = split(out(root, ["ls-files", "-z", "--others", "--exclude-standard"]));
      return [...new Set([...tracked, ...others])]
        .map((rel) => rel.replaceAll("\\", "/"))
        .filter((rel) => !rel.startsWith(".ef-harness/"))
        .sort();
    },
    churnByPath(root) {
      const counts = new Map<string, number>();
      const log = out(root, ["log", "-n", "500", "--name-only", "--format="]);
      for (const line of (log ?? "").split(/\r?\n/)) {
        const rel = line.trim();
        if (rel.length > 0) counts.set(rel, (counts.get(rel) ?? 0) + 1);
      }
      return counts;
    },
    recentSubjects(root, limit) {
      const log = out(root, ["log", `-${String(limit)}`, "--format=%s"]);
      return (log ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
    },
  };
}
