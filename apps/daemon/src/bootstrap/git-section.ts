import fs from "node:fs";
import type { GitSnapshotSection } from "@ef-harness/shared-contracts/packets/git.js";

export type GitRunner = (args: readonly string[], cwd: string) => Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }>;

/**
 * Reads a project folder's git state, keeping each answer for `ttlMs` so a burst of status refreshes runs git once.
 * Read-only commands. A folder git cannot be asked about reads as null ("not checked"), never as a made-up branch.
 */
export function createGitSectionReader(run: GitRunner, options: { readonly ttlMs?: number; readonly now?: () => number } = {}) {
  const ttlMs = options.ttlMs ?? 3_000;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { readonly at: number; readonly value: Promise<GitSnapshotSection | null> }>();

  const read = async (dir: string): Promise<GitSnapshotSection | null> => {
    if (!fs.existsSync(dir)) return null;
    try {
      const inside = await run(["rev-parse", "--is-inside-work-tree"], dir);
      if (inside.exitCode !== 0) {
        return /not a git repository/i.test(inside.stderr)
          ? { repo: false, branch: null, changedFiles: null, lastCommit: null }
          : null;
      }
      const [named, status, log] = await Promise.all([
        run(["symbolic-ref", "--short", "-q", "HEAD"], dir),
        run(["status", "--porcelain"], dir),
        run(["log", "-1", "--format=%h%x00%ct%x00%s"], dir),
      ]);
      const [hash, seconds, ...subject] = log.exitCode === 0 ? log.stdout.trim().split("\u0000") : [];
      const branch = named.exitCode === 0 && named.stdout.trim().length > 0 ? named.stdout.trim() : hash ? `detached at ${hash}` : null;
      return {
        repo: true,
        branch: branch === null ? null : branch.slice(0, 400),
        changedFiles: status.exitCode === 0 ? status.stdout.split("\n").filter((line) => line.trim().length > 0).length : null,
        lastCommit: hash
          ? { hash, atMs: Number(seconds) * 1_000, subject: subject.join(" ").slice(0, 400) }
          : null,
      };
    } catch {
      return null;
    }
  };

  return {
    read(dir: string): Promise<GitSnapshotSection | null> {
      const hit = cache.get(dir);
      if (hit && now() - hit.at < ttlMs) return hit.value;
      const value = read(dir);
      cache.set(dir, { at: now(), value });
      return value;
    },
    /** Drops the cached answer after something changed the repository (set up git, a merge, a landing). */
    forget(dir: string): void {
      cache.delete(dir);
    },
  };
}
