// covers: AREA-BROWNFIELD — the L0 walk skips build, cache and nested-repo folders, returns a partial result at its deadline, and the env-reference pass reads each name once and skips oversized files
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENV_SCAN_MAX_FILE_BYTES, StackAndFrameworkDetector } from "../../src/l0-scan/stack-and-framework-detector.js";
import type { MinGitRepoInspectorPort } from "../../src/l0-scan/git-exec.js";
import { listRepoFiles } from "../../src/l0-scan/tree-walker.js";

const noGit = {
  runner: {} as never,
  isGitRepo: () => false,
  headSha: () => null,
  lsFiles: () => [] as string[],
  lsOthers: () => [] as string[],
  logLastCommitForFile: () => null,
  statusPaths: () => [] as string[],
} as MinGitRepoInspectorPort;

let root: string;

function write(rel: string, body = "export const x = 1;\n"): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), body);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-l0-bounds-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe("listRepoFiles bounds", () => {
  it("skips build, cache, dependency and git folders", () => {
    for (const dir of ["node_modules", "dist", "build", "out", "coverage", ".turbo", ".cache", ".git"]) write(`${dir}/x.ts`);
    write("src/app.ts");
    const walk = listRepoFiles(root, noGit, false);
    expect(walk.files.map((f) => f.path)).toEqual(["src/app.ts"]);
    expect(walk.truncated).toBe(false);
  });

  it("skips a nested repository and a git worktree (a folder with its own .git), but keeps the scanned folder's own files", () => {
    write("app/src/a.ts");
    write("other-repo/.git/HEAD", "ref: refs/heads/main\n");
    write("other-repo/src/b.ts");
    write("worktree/.git", "gitdir: /elsewhere\n");
    write("worktree/src/c.ts");
    const paths = listRepoFiles(root, noGit, false).files.map((f) => f.path).sort();
    expect(paths).toEqual(["app/src/a.ts"]);
  });

  it("returns a partial, truncated result once the deadline has passed", () => {
    for (let i = 0; i < 50; i += 1) write(`src/f${i}.ts`);
    const walk = listRepoFiles(root, noGit, false, { deadlineMs: -1 });
    expect(walk.truncated).toBe(true);
    expect(walk.files.length).toBeLessThan(50);
  });

  it("is not truncated for a small tree inside the deadline", () => {
    write("src/a.ts");
    expect(listRepoFiles(root, noGit, false).truncated).toBe(false);
  });
});

describe("env-reference pass", () => {
  it("records each referenced name once, and skips files over the size cap", () => {
    write("src/a.ts", "process.env.DB_URL; process.env.DB_URL; process.env.API_KEY;\n");
    write("src/huge.ts", `${"x".repeat(ENV_SCAN_MAX_FILE_BYTES + 10)}\nprocess.env.HUGE_ONLY\n`);
    const walk = listRepoFiles(root, noGit, false);
    const detection = new StackAndFrameworkDetector().detect(root, walk.files);
    const names = detection.envContract.map((v) => v.name).sort();
    expect(names).toEqual(["API_KEY", "DB_URL"]);
  });
});
