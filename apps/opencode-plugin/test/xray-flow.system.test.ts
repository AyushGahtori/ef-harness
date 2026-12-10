// covers: AREA-PLUGIN — X-Ray on an existing repo: classification on real git folders, and the flow over a real repo (real git, one commit)
import { runGit, tempDir } from "@ef-harness/test-kit";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classifyRepo, hasCodeFiles, hasCodeRepo, XRAY_QUESTION } from "../src/server/xray-flow.js";
import { setup, XRAY } from "./support/xray-fixtures.js";

function git(dir: string, args: string[]): void {
  runGit(dir, args);
}

function repoWithCommit(): string {
  const dir = tempDir("repo");
  git(dir, ["init", "-q"]);
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "index.ts"), "export const x = 1;\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

describe("classifyRepo and hasCodeRepo on real folders", () => {
  it("a folder without .git is not a repo", async () => {
    const dir = tempDir("plain");
    fs.writeFileSync(path.join(dir, "index.ts"), "export {};\n");
    expect(await classifyRepo(dir)).toEqual({ kind: "not_repo", detached: false });
    expect(await hasCodeRepo(dir)).toBe(false);
  });

  it("a git repo with no code files is not an X-Ray target", async () => {
    const dir = tempDir("docs-only");
    git(dir, ["init", "-q"]);
    fs.writeFileSync(path.join(dir, "README.md"), "# notes\n");
    expect((await classifyRepo(dir)).kind).toBe("no_code");
  });

  it("a repo with code but no commits says so instead of scanning", async () => {
    const dir = tempDir("no-commits");
    git(dir, ["init", "-q"]);
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "src", "app.py"), "print('hi')\n");
    expect((await classifyRepo(dir)).kind).toBe("no_commits");
    expect(await hasCodeRepo(dir)).toBe(false);
  });

  it("a repo with code and a commit is an X-Ray target, and a detached HEAD is still read", async () => {
    const dir = repoWithCommit();
    expect(await classifyRepo(dir)).toEqual({ kind: "repo", detached: false });
    expect(await hasCodeRepo(dir)).toBe(true);
    git(dir, ["checkout", "-q", "--detach"]);
    expect(await classifyRepo(dir)).toEqual({ kind: "repo", detached: true });
  });

  it("the code scan ignores dependency folders, so node_modules alone does not make a repo with code", () => {
    const dir = tempDir("deps-only");
    fs.mkdirSync(path.join(dir, "node_modules", "left-pad"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
    expect(hasCodeFiles(dir)).toBe(false);
  });
});

describe("XrayFlow on an existing repo", () => {
  it("opens the X-Ray panel and posts the opening lead, then the question, once the pass has produced X-Ray", async () => {
    const dir = repoWithCommit();
    const { flow, says, opened, calls } = setup({ "snapshot.get": { sections: { xray: XRAY } } });
    expect(await flow.begin("s1", dir)).toBe("opened");
    expect(opened).toEqual(["xray"]);
    expect(says).toHaveLength(2);
    expect(says[0]?.text.startsWith("Here's what your repo does today:")).toBe(true);
    expect(says[1]?.text).toBe(XRAY_QUESTION);
    expect(XRAY_QUESTION).toBe("What do you want to change?");
    expect(calls.map((call) => call.method)).toEqual(["snapshot.get"]);
  });

  it("while the pass is still running, says it is reading the repo and does not guess at a result", async () => {
    const dir = repoWithCommit();
    const { flow, says } = setup({ "snapshot.get": { sections: {} } });
    await flow.begin("s1", dir);
    expect(says).toHaveLength(1);
    expect(says[0]?.text).toContain("Nothing in your checkout changes.");
  });

  it("a folder with no commits gets a message and no panel, scan or harnessd call", async () => {
    const dir = tempDir("uncommitted");
    git(dir, ["init", "-q"]);
    fs.writeFileSync(path.join(dir, "main.go"), "package main\n");
    const { flow, says, opened, calls } = setup({});
    expect(await flow.begin("s1", dir)).toBe("skipped");
    expect(opened).toEqual([]);
    expect(calls).toEqual([]);
    expect(says.at(-1)?.text).toContain("no commits yet");
  });

  it("a folder that is not a repo does nothing", async () => {
    const dir = tempDir("not-repo");
    const { flow, says, calls } = setup({});
    expect(await flow.begin("s1", dir)).toBe("skipped");
    expect(says).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("does not post the same X-Ray twice on a reopen, but /xray always posts it", async () => {
    const dir = repoWithCommit();
    const { flow, says } = setup({ "snapshot.get": { sections: { xray: XRAY } } });
    await flow.begin("s1", dir);
    await flow.begin("s1", dir);
    expect(says.filter((say) => say.text === XRAY_QUESTION)).toHaveLength(1);
    await flow.show("s1", dir);
    expect(says.filter((say) => say.text === XRAY_QUESTION)).toHaveLength(2);
  });
});
