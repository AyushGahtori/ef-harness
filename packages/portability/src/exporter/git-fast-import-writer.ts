import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { FastImportFileOp, MinGitRepoInspectorPort } from "./types.js";
import { HARNESS_STATE_BRANCH } from "./types.js";

export interface FastImportResult {
  readonly commitSha: string | null;
  readonly noop: boolean;
  readonly durationMs: number;
}

/** A temporary folder for what one git process reads or writes, removed afterwards. */
function withScratch<T>(prefix: string, use: (folder: string) => T): T {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return use(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Stores many blobs with one git process and returns their ids in the order given. One process per file cost tens of
 * milliseconds each on Windows: a few hundred records took longer than the whole export may.
 */
export function writeBlobs(repoPath: string, contents: readonly string[]): readonly string[] {
  if (contents.length === 0) return [];
  return withScratch("ef-blobs-", (folder) => {
    const files = contents.map((content, index) => {
      const file = path.join(folder, String(index));
      fs.writeFileSync(file, content, "utf8");
      return file;
    });
    const result = spawnSync("git", ["hash-object", "-w", "--no-filters", "--stdin-paths"], {
      cwd: repoPath,
      input: `${files.join("\n")}\n`,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    const ids = (result.stdout ?? "").split(/\r?\n/).filter(Boolean);
    if (result.status !== 0 || ids.length !== contents.length) {
      throw new Error(`git hash-object failed: ${result.stderr ?? result.stdout}`);
    }
    return ids;
  });
}

function mktree(repoPath: string, lines: readonly string[]): string {
  const result = spawnSync("git", ["mktree"], {
    cwd: repoPath,
    input: `${lines.join("\n")}\n`,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`git mktree failed: ${result.stderr ?? result.stdout}`);
  }
  return (result.stdout ?? "").trim();
}

function buildTreeSha(repoPath: string, entries: Map<string, string>): string {
  if (entries.size === 0) {
    throw new Error("cannot build empty harness-state tree");
  }
  const dirChildren = new Map<string, Map<string, string>>();
  const rootBlobs: string[] = [];
  for (const [filePath, sha] of entries) {
    const slash = filePath.indexOf("/");
    if (slash < 0) {
      rootBlobs.push(`100644 blob ${sha}\t${filePath}`);
      continue;
    }
    const dir = filePath.slice(0, slash);
    const rest = filePath.slice(slash + 1);
    const bucket = dirChildren.get(dir) ?? new Map<string, string>();
    bucket.set(rest, sha);
    dirChildren.set(dir, bucket);
  }
  const rootLines = [...rootBlobs];
  for (const [dir, children] of [...dirChildren.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const subtree = buildTreeSha(repoPath, children);
    rootLines.push(`040000 tree ${subtree}\t${dir}`);
  }
  return mktree(repoPath, rootLines);
}

/** The fast-import path's author. A new computer often has no Git name set, and commit-tree would refuse. */
function identityEnv(): NodeJS.ProcessEnv {
  const name = "EF Harness";
  const email = "foundation@ef-harness.local";
  return { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
}

/**
 * The next commit on the branch, made by one git process: separate processes for the blobs, each folder's tree, the commit
 * and the branch cost about 46 ms each on Windows. The tree is exactly the files already exported plus these changes.
 * fast-import answers with the new ids in its marks file, and refuses to move the branch other than forward.
 */
function commitViaFastImport(
  repoPath: string,
  parent: string,
  ops: readonly FastImportFileOp[],
  message: string,
  blobCache: Record<string, string>,
): { readonly commitSha: string; readonly blobCache: Record<string, string> } {
  const entries = new Map<string, string>(Object.entries(blobCache));
  for (const op of ops) if (op.mode === "delete") entries.delete(op.path);
  const written = ops.filter((op) => op.mode !== "delete");
  const lines: string[] = [];
  written.forEach((op, index) => {
    const content = op.content ?? "";
    lines.push("blob", `mark :${index + 1}`, `data ${Buffer.byteLength(content, "utf8")}`, content);
    entries.set(op.path, `:${index + 1}`);
  });
  const commitMark = written.length + 1;
  const body = `${message}\n`;
  lines.push(`commit ${HARNESS_STATE_BRANCH}`, `mark :${commitMark}`);
  lines.push(`committer EF Harness <foundation@ef-harness.local> ${Math.floor(Date.now() / 1000)} +0000`);
  lines.push(`data ${Buffer.byteLength(body, "utf8")}`, body, `from ${parent}`, "deleteall");
  for (const [filePath, id] of entries) lines.push(`M 100644 ${id} ${filePath}`);

  return withScratch("ef-import-", (folder) => {
    const marksFile = path.join(folder, "marks");
    const result = spawnSync("git", ["fast-import", "--quiet", `--export-marks=${marksFile}`], {
      cwd: repoPath,
      input: `${lines.join("\n")}\n`,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0) {
      throw new Error(`git fast-import failed: ${result.stderr ?? result.stdout}`);
    }
    const ids = new Map(
      fs
        .readFileSync(marksFile, "utf8")
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => line.split(" ") as [string, string]),
    );
    const idOf = (id: string): string => {
      const found = id.startsWith(":") ? ids.get(id) : id;
      if (found === undefined) throw new Error(`git fast-import gave no id for ${id}`);
      return found;
    };
    return {
      commitSha: idOf(`:${commitMark}`),
      blobCache: Object.fromEntries([...entries].map(([filePath, id]) => [filePath, idOf(id)])),
    };
  });
}

function importInitialFastImport(repoPath: string, ops: readonly FastImportFileOp[], message: string): string {
  const lines: string[] = [];
  let nextMark = 1;
  const marks = new Map<string, number>();
  for (const op of ops) {
    if (op.mode === "delete") continue;
    const mark = nextMark;
    nextMark += 1;
    marks.set(op.path, mark);
    lines.push("blob", `mark :${mark}`, `data ${Buffer.byteLength(op.content ?? "", "utf8")}`, op.content ?? "");
  }
  lines.push("commit refs/heads/harness-state");
  lines.push("committer EF Harness <foundation@ef-harness.local> 0 +0000");
  lines.push(`data ${Buffer.byteLength(message, "utf8")}`, message);
  for (const op of ops) {
    if (op.mode === "delete") continue;
    const mark = marks.get(op.path);
    if (!mark) continue;
    lines.push(`M 100644 :${mark} ${op.path}`);
  }
  const script = `${lines.join("\n")}\n`;
  const result = spawnSync("git", ["fast-import", "--quiet", "--force"], {
    cwd: repoPath,
    input: script,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`git fast-import failed: ${result.stderr ?? result.stdout}`);
  }
  const tip = spawnSync("git", ["rev-parse", HARNESS_STATE_BRANCH], {
    cwd: repoPath,
    encoding: "utf8",
    windowsHide: true,
  });
  return (tip.stdout ?? "").trim();
}

export class GitFastImportWriter {
  constructor(
    private readonly repoPath: string,
    private readonly git: MinGitRepoInspectorPort,
  ) {}

  readHarnessStateTip(): string | null {
    return this.git.readRef(this.repoPath, HARNESS_STATE_BRANCH);
  }

  apply(
    ops: readonly FastImportFileOp[],
    message: string,
    blobCache: Record<string, string> = {},
  ): FastImportResult & { readonly blobCache: Record<string, string> } {
    const started = performance.now();
    if (ops.length === 0) {
      return {
        commitSha: this.readHarnessStateTip(),
        noop: true,
        durationMs: performance.now() - started,
        blobCache,
      };
    }

    const parent = this.readHarnessStateTip();
    if (!parent) {
      const nextCache: Record<string, string> = { ...blobCache };
      const written = ops.filter((op) => op.mode !== "delete");
      const ids = writeBlobs(this.repoPath, written.map((op) => op.content ?? ""));
      written.forEach((op, index) => (nextCache[op.path] = ids[index]!));
      const commitSha =
        ops.length <= 64
          ? importInitialFastImport(this.repoPath, ops, message)
          : (() => {
              const entries = new Map<string, string>(Object.entries(nextCache));
              const treeSha = buildTreeSha(this.repoPath, entries);
              const commit = spawnSync("git", ["commit-tree", treeSha, "-m", message], {
                cwd: this.repoPath,
                encoding: "utf8",
                env: identityEnv(),
                windowsHide: true,
              });
              if (commit.status !== 0) {
                throw new Error(`git commit-tree failed: ${commit.stderr ?? commit.stdout}`);
              }
              const sha = (commit.stdout ?? "").trim();
              const updateRef = spawnSync("git", ["update-ref", HARNESS_STATE_BRANCH, sha], {
                cwd: this.repoPath,
                encoding: "utf8",
                windowsHide: true,
              });
              if (updateRef.status !== 0) {
                throw new Error(`git update-ref failed: ${updateRef.stderr ?? updateRef.stdout}`);
              }
              return sha;
            })();
      return {
        commitSha,
        noop: false,
        durationMs: performance.now() - started,
        blobCache: nextCache,
      };
    }

    const incremental = commitViaFastImport(this.repoPath, parent, ops, message, blobCache);
    return {
      commitSha: incremental.commitSha,
      noop: false,
      durationMs: performance.now() - started,
      blobCache: incremental.blobCache,
    };
  }
}

export function createNodeGitInspector(): MinGitRepoInspectorPort {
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