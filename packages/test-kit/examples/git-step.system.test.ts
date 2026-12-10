// covers: AREA-WORKTREE — a real git repository from a template: the copy is independent and the template has one pass and one fail
// Template 3 (system, real git, templates copied in milliseconds). Put real-OS checks here, as steps of one journey.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { gitRepo } from "@ef-harness/test-kit";

it("copies the node-app template, and a change in the copy stays in the copy", () => {
  const repo = gitRepo("node-app");
  expect(fs.existsSync(path.join(repo.dir, "src", "add.js"))).toBe(true);
  expect(repo.git("log", "--format=%s")).toBe("template node-app");
  expect(repo.git("status", "--porcelain")).toBe("");

  fs.writeFileSync(path.join(repo.dir, "NOTE.md"), "local change\n");
  expect(repo.git("status", "--porcelain")).toBe("?? NOTE.md");

  // A second copy starts clean: the template itself was not touched.
  expect(gitRepo("node-app").git("status", "--porcelain")).toBe("");
});

it("runs the template's tests: one passes and one fails, so the run exits 1", () => {
  const repo = gitRepo("node-app");
  const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], { cwd: repo.dir, encoding: "utf8", windowsHide: true });
  expect(run.status).toBe(1);
  expect(run.stdout).toContain("# pass 1");
  expect(run.stdout).toContain("# fail 1");
});
