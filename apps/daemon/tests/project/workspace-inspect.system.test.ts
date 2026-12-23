// covers: AREA-PROJECT — a folder the owner names: what it is, "Set up Git here" without their secrets, and a project on their code
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inProcessDaemon, tempDir, type TestDaemon } from "@ef-harness/test-kit";
import { readTopLevelEntries } from "../../src/discovery/discovery-existing-code.js";
import { inspectPlace } from "../../src/project/workspace-inspect.js";

let daemon: TestDaemon;

beforeEach(async () => {
  daemon = await inProcessDaemon({ probeOnStartup: false });
  await daemon.hello();
});
afterEach(async () => {
  await daemon?.close();
});

function write(folder: string, file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  fs.writeFileSync(path.join(folder, file), text);
}

const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Made at run time, so no key-shaped text sits in this repository. */
const fakeSecret = (): string => ["API_KEY=", "sk-", "a1B2c3D4e5F6g7H8i9J0".repeat(2)].join("");

describe("workspace.inspect", () => {
  it("tells an empty folder, files without Git, a folder of projects, a repository and the home folder apart", async () => {
    const root = tempDir("inspect");
    const empty = path.join(root, "empty");
    fs.mkdirSync(empty);
    expect(await daemon.call("workspace.inspect", { path: empty })).toEqual({ kind: "empty" });
    expect(await daemon.call("workspace.inspect", { path: path.join(root, "not-there") })).toEqual({ kind: "empty" });

    const files = path.join(root, "files");
    write(files, "app.js", "console.log('hi');\n");
    write(files, ".env", fakeSecret());
    write(files, "node_modules/x/index.js", "1\n");
    const found = await daemon.call<{ kind: string; leftOut: string[] }>("workspace.inspect", { path: files });
    expect(found.kind).toBe("needs_git");
    expect(found.leftOut.join(" ")).toContain(".env");
    expect(found.leftOut.join(" ")).toContain("node_modules");
    expect(fs.existsSync(path.join(files, ".git"))).toBe(false);

    const many = path.join(root, "many");
    fs.mkdirSync(path.join(many, "one"), { recursive: true });
    git(path.join(many, "one"), "init", "-q");
    write(many, "note.txt", "x");
    expect(await daemon.call("workspace.inspect", { path: many })).toMatchObject({ kind: "blocked" });

    const repo = path.join(root, "repo");
    write(repo, "main.py", "print(1)\n");
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", "-A");
    git(repo, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "one");
    write(repo, "later.py", "print(2)\n");
    expect(await daemon.call("workspace.inspect", { path: repo })).toEqual({ kind: "git", uncommitted: 1 });
    // (the two checks further down add to this repository)

    expect(await daemon.call("workspace.inspect", { path: os.homedir() })).toMatchObject({ kind: "blocked" });

    // Inside a repository: a folder it does not track may have its own Git; one it tracks is part of that project.
    write(repo, "drafts/idea.txt", "x");
    expect(await daemon.call("workspace.inspect", { path: path.join(repo, "drafts") })).toMatchObject({ kind: "needs_git" });
    write(repo, "src/lib.py", "1\n");
    git(repo, "add", "src/lib.py");
    expect(await daemon.call("workspace.inspect", { path: path.join(repo, "src") })).toMatchObject({ kind: "blocked" });
  });
});

describe("a project on a folder that has code", () => {
  it("sets up Git without the secrets, creates the project there and records that its code is to be read", async () => {
    const folder = tempDir("existing");
    write(folder, "package.json", JSON.stringify({ name: "shop", version: "1.0.0" }));
    write(folder, "src/cart.js", "module.exports = [];\n");
    write(folder, ".env", fakeSecret());

    await daemon.call("workspace.setupGit", { path: folder });
    const committed = git(folder, "ls-files").split("\n");
    expect(committed).toContain("src/cart.js");
    expect(committed).not.toContain(".env");
    expect(fs.readFileSync(path.join(folder, ".env"), "utf8")).toContain("API_KEY=");
    expect(await daemon.call("workspace.inspect", { path: folder })).toMatchObject({ kind: "git" });

    const created = await daemon.call<{ project: { projectId: string; workspaceDir: string } }>(
      "project.create",
      { workspaceDir: folder, title: "Shop", inPlace: true },
      "op-in-place",
    );
    expect(path.resolve(created.project.workspaceDir)).toBe(path.resolve(folder));
    // The read itself runs on a worker file the in-process test copy does not carry; the real-OpenCode test covers it.
    const db = new DatabaseSync(path.join(daemon.profileDir, "projects", created.project.projectId, "state.db"), { readOnly: true });
    const answered = db.prepare("SELECT value FROM meta WHERE key = 'discovery_existing_code'").get() as { value: string };
    db.close();
    expect(JSON.parse(answered.value)).toMatchObject({ asked: true, choice: { kind: "read_existing" } });
    expect(await daemon.call("workspace.inspect", { path: folder })).toEqual({ kind: "project" });
  });

  it("without inPlace, a folder with files still gets the project in a subfolder", async () => {
    const folder = tempDir("crowded");
    write(folder, "readme.txt", "x");
    const created = await daemon.call<{ project: { workspaceDir: string } }>("project.create", { workspaceDir: folder, title: "Notes" }, "op-sub");
    expect(path.dirname(path.resolve(created.project.workspaceDir))).toBe(path.resolve(folder));
  });
});

describe("the planning step's folder listing", () => {
  it("does not take a new folder that holds only Git history for one with files", () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "ef-new-"));
    fs.mkdirSync(path.join(folder, ".git"));
    expect(readTopLevelEntries(folder, folder)).toEqual([]);
    fs.writeFileSync(path.join(folder, "app.js"), "");
    expect(readTopLevelEntries(folder, folder)).toEqual(["app.js"]);
    fs.rmSync(folder, { recursive: true, force: true });
  });
});

describe("a network folder", () => {
  it("is refused with what to do, before it is read", async () => {
    for (const folder of ["\\\\server\\share\\app", "//server/share/app"]) {
      const found = await inspectPlace(folder, false);
      expect(found).toMatchObject({ kind: "blocked" });
      expect(found.kind === "blocked" && found.reason).toContain("network address");
    }
  });
});
