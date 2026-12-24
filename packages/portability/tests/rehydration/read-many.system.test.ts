// covers: a saved project is read back with one git, whatever its files hold
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { expect, it } from "vitest";
import { listTreePaths, readBlobAtPath, readBlobsAtPaths } from "../../src/rehydration/git-commands.js";

it("reads every file as git show does, and leaves out what is not there", () => {
  const repo = tempDir("ef-read-many");
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd: repo });
  git("init", "-q");
  const files: Record<string, string> = { "empty.yaml": "", "a b.yaml": "x: 1\n", "no-end.yaml": "caf\u00e9 \u2713", "looks-like-git.yaml": "abc blob 3\nabc missing\n\n" };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), text);
  git("add", "-A");
  git("commit", "-qm", "files");
  const read = readBlobsAtPaths(repo, "HEAD", ["gone.yaml", ...listTreePaths(repo, "HEAD")]);
  expect(read).toEqual(files);
  for (const name of Object.keys(files)) expect(read[name]).toBe(readBlobAtPath(repo, "HEAD", name));
});
