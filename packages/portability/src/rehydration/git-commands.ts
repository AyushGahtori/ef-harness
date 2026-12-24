import { spawnSync } from "node:child_process";

import type { GitCommandPort } from "./types.js";

export function createNodeGitCommandPort(): GitCommandPort {
  return {
    run(args, cwd, input) {
      const result = spawnSync("git", args, {
        cwd,
        encoding: "utf8",
        input,
        windowsHide: true,
      });
      return { stdout: `${result.stdout ?? ""}${result.stderr ?? ""}`, status: result.status ?? 1 };
    },
    readRef(repoPath, ref) {
      const result = spawnSync("git", ["rev-parse", "--verify", ref], {
        cwd: repoPath,
        encoding: "utf8",
        windowsHide: true,
      });
      if (result.status !== 0) return null;
      return (result.stdout ?? "").trim() || null;
    },
  };
}

export function listTreePaths(repoPath: string, ref: string): readonly string[] {
  const result = spawnSync("git", ["ls-tree", "-r", "--name-only", ref], {
    cwd: repoPath,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) return [];
  return (result.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function readBlobAtPath(repoPath: string, ref: string, filePath: string): string | null {
  const result = spawnSync("git", ["show", `${ref}:${filePath}`], {
    cwd: repoPath,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) return null;
  return result.stdout ?? "";
}

/** The text of many files of one ref, read with one git process. A file the ref does not hold is left out. */
export function readBlobsAtPaths(repoPath: string, ref: string, filePaths: readonly string[]): Record<string, string> {
  const found: Record<string, string> = {};
  if (filePaths.length === 0) return found;
  const result = spawnSync("git", ["cat-file", "--batch"], {
    cwd: repoPath,
    input: filePaths.map((filePath) => `${ref}:${filePath}\n`).join(""),
    windowsHide: true,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git cat-file failed: ${result.stderr?.toString("utf8") ?? String(result.error)}`);
  const output = result.stdout;
  let at = 0;
  for (const filePath of filePaths) {
    // Each answer is "<id> <type> <size>", the content, and a newline; or "<name> missing".
    const end = output.indexOf(10, at);
    const header = output.toString("utf8", at, end);
    at = end + 1;
    const size = / blob (\d+)$/.exec(header)?.[1];
    if (size === undefined) continue;
    found[filePath] = output.toString("utf8", at, at + Number(size));
    at += Number(size) + 1;
  }
  return found;
}
