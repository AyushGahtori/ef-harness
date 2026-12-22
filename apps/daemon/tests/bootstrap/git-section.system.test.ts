// covers: AREA-RPC — the snapshot's git section reports the folder's real state
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execGit } from "@ef-harness/git-engine";
import { afterEach, describe, expect, it } from "vitest";
import { createGitSectionReader } from "../../src/bootstrap/git-section.js";

const dirs: string[] = [];
function folder(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef git section "));
  dirs.push(dir);
  return dir;
}
const reader = () => createGitSectionReader((args, cwd) => execGit({ args: [...args], cwd }), { ttlMs: 0 });
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@local.invalid", "-c", "commit.gpgsign=false", ...args], { cwd });

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("git section", () => {
  it("says there is no repository instead of inventing a branch", async () => {
    expect(await reader().read(folder())).toEqual({ repo: false, branch: null, changedFiles: null, lastCommit: null });
  });

  it("reports the branch, the changed files and the last commit", async () => {
    const dir = folder();
    git(dir, "init", "-b", "main");
    expect(await reader().read(dir)).toMatchObject({ repo: true, branch: "main", changedFiles: 0, lastCommit: null });
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-m", "first: with spaces");
    fs.writeFileSync(path.join(dir, "b.txt"), "b\n");
    const section = await reader().read(dir);
    expect(section).toMatchObject({ repo: true, branch: "main", changedFiles: 1 });
    expect(section?.lastCommit?.subject).toBe("first: with spaces");
  });

  it("reads a missing folder as not checked", async () => {
    expect(await reader().read(path.join(folder(), "gone"))).toBeNull();
  });
});
