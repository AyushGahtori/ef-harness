// covers: AREA-WORKTREE — detects the package manager from the lockfile
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  attachStage,
  detectPackageManager,
  installInputs,
  installStage,
  lockfileKey,
  mirrorInputs,
  moduleDirsIn,
} from "../../src/sequential-runner/dependency-population.js";

/*
 * File-system behaviour of dependency population: which files an install reads, the lockfile key, staging, and the move of
 * finished node_modules trees into a worktree. No package manager runs here. The populate path is covered by the
 * dependency-pool suite (with an injected install) and by the Windows live suite.
 */

const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("dependency population inputs", () => {
  it("detects the package manager from the lockfile", () => {
    const pnpm = tempDir("efh-dep-pnpm-");
    write(path.join(pnpm, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const npm = tempDir("efh-dep-npm-");
    write(path.join(npm, "package-lock.json"), "{}\n");
    const yarn = tempDir("efh-dep-yarn-");
    write(path.join(yarn, "yarn.lock"), "# yarn\n");
    const none = tempDir("efh-dep-none-");
    expect(detectPackageManager(pnpm)).toBe("pnpm");
    expect(detectPackageManager(npm)).toBe("npm");
    expect(detectPackageManager(yarn)).toBe("yarn");
    expect(detectPackageManager(none)).toBeNull();
  });

  it("lists the lockfile, every package.json and every packed dependency, and skips node_modules and dot-folders", () => {
    const root = tempDir("efh-dep-inputs-");
    write(path.join(root, "pnpm-lock.yaml"), "lock\n");
    write(path.join(root, "package.json"), "{}\n");
    write(path.join(root, "packages", "a", "package.json"), "{}\n");
    write(path.join(root, "packages", "a", "dep.tgz"), "tgz\n");
    write(path.join(root, "packages", "a", "node_modules", "x", "package.json"), "{}\n");
    write(path.join(root, ".git", "package.json"), "{}\n");
    write(path.join(root, "src", "index.ts"), "export {};\n");
    const expected = [
      "pnpm-lock.yaml",
      "package.json",
      path.join("packages", "a", "package.json"),
      path.join("packages", "a", "dep.tgz"),
    ].sort();
    expect(installInputs(root)).toEqual(expected);
  });

  it("keys the lockfile by manager and by the content of every input", () => {
    const root = tempDir("efh-dep-key-");
    write(path.join(root, "pnpm-lock.yaml"), "lock-a\n");
    write(path.join(root, "package.json"), "{}\n");
    const first = lockfileKey(root, "pnpm");
    expect(lockfileKey(root, "pnpm")).toBe(first);
    expect(lockfileKey(root, "npm")).not.toBe(first);
    write(path.join(root, "pnpm-lock.yaml"), "lock-b\n");
    const second = lockfileKey(root, "pnpm");
    expect(second).not.toBe(first);
    write(path.join(root, "packages", "a", "package.json"), "{}\n");
    expect(lockfileKey(root, "pnpm")).not.toBe(second);
  });

  it("mirrors the install inputs into a staging folder with their relative paths", () => {
    const source = tempDir("efh-dep-src-");
    const stage = tempDir("efh-dep-stage-");
    write(path.join(source, "pnpm-lock.yaml"), "lock\n");
    write(path.join(source, "packages", "a", "package.json"), "{}\n");
    write(path.join(source, "src", "index.ts"), "export {};\n");
    mirrorInputs(source, stage);
    expect(fs.existsSync(path.join(stage, "pnpm-lock.yaml"))).toBe(true);
    expect(fs.existsSync(path.join(stage, "packages", "a", "package.json"))).toBe(true);
    expect(fs.existsSync(path.join(stage, "src"))).toBe(false);
  });

  it("finds the node_modules folders of a staged project without descending into them", () => {
    const stage = tempDir("efh-dep-mods-");
    write(path.join(stage, "node_modules", "dep", "node_modules", "inner", "index.js"), "x\n");
    write(path.join(stage, "packages", "a", "node_modules", "b", "index.js"), "x\n");
    expect(moduleDirsIn(stage)).toEqual([path.join("node_modules"), path.join("packages", "a", "node_modules")].sort());
  });
});

describe("attaching a staged tree", () => {
  it("moves the trees into the worktree, retargets links into the stage, and removes the stage", () => {
    const stage = tempDir("efh-dep-attach-stage-");
    const worktree = tempDir("efh-dep-attach-wt-");
    write(path.join(stage, "node_modules", "real", "file.txt"), "real\n");
    // A directory link with an absolute target inside the stage, as pnpm writes for workspace packages.
    fs.symlinkSync(
      path.join(stage, "node_modules", "real"),
      path.join(stage, "node_modules", "linked"),
      process.platform === "win32" ? "junction" : "dir",
    );
    attachStage(stage, [path.join("node_modules")], worktree);
    expect(fs.existsSync(stage)).toBe(false);
    // The link still resolves after the stage is gone, so it was retargeted into the worktree.
    expect(fs.readFileSync(path.join(worktree, "node_modules", "linked", "file.txt"), "utf8")).toBe("real\n");
  });

  it("refuses to attach over an existing node_modules and leaves the stage intact", () => {
    const stage = tempDir("efh-dep-clash-stage-");
    const worktree = tempDir("efh-dep-clash-wt-");
    write(path.join(stage, "node_modules", "a.txt"), "a\n");
    fs.mkdirSync(path.join(worktree, "node_modules"));
    expect(() => attachStage(stage, ["node_modules"], worktree)).toThrow(/already exists/);
    expect(fs.existsSync(path.join(stage, "node_modules", "a.txt"))).toBe(true);
  });
});

describe("carrying workspace links into a worktree", () => {
  const kind = process.platform === "win32" ? "junction" : "dir";

  /** A staged tree with one dependency and one workspace link (node_modules/shared) whose target is `target`. */
  function stageWithWorkspaceLink(stage: string, target: string): void {
    write(path.join(stage, "node_modules", "dep", "index.js"), "dep\n");
    fs.symlinkSync(target, path.join(stage, "node_modules", "shared"), kind);
  }

  it("carries a workspace link to a package inside the worktree, and it resolves there after the attach", () => {
    const stage = tempDir("efh-dep-ws-stage-");
    const worktree = tempDir("efh-dep-ws-wt-");
    write(path.join(stage, "packages", "shared", "package.json"), "{}\n");
    stageWithWorkspaceLink(stage, path.join(stage, "packages", "shared"));
    write(path.join(worktree, "packages", "shared", "index.js"), "shared\n");
    attachStage(stage, ["node_modules"], worktree);
    expect(fs.readFileSync(path.join(worktree, "node_modules", "shared", "index.js"), "utf8")).toBe("shared\n");
    expect(fs.realpathSync.native(path.join(worktree, "node_modules", "shared"))).toBe(
      fs.realpathSync.native(path.join(worktree, "packages", "shared")),
    );
  });

  it("refuses a workspace link to the main checkout or another worktree, and attaches nothing", () => {
    const stage = tempDir("efh-dep-ws-main-stage-");
    const worktree = tempDir("efh-dep-ws-main-wt-");
    const elsewhere = tempDir("efh-dep-ws-main-other-");
    write(path.join(elsewhere, "index.js"), "other\n");
    stageWithWorkspaceLink(stage, elsewhere);
    expect(() => attachStage(stage, ["node_modules"], worktree)).toThrow(/lies outside the built tree/);
    expect(fs.existsSync(path.join(worktree, "node_modules"))).toBe(false);
    expect(fs.existsSync(path.join(stage, "node_modules", "dep", "index.js"))).toBe(true);
  });

  it("refuses a link whose target climbs out of the tree with .. segments", () => {
    const stage = tempDir("efh-dep-ws-dotdot-stage-");
    const worktree = tempDir("efh-dep-ws-dotdot-wt-");
    const outsideName = path.basename(tempDir("efh-dep-ws-dotdot-out-"));
    stageWithWorkspaceLink(stage, `${path.join(stage, "packages")}${path.sep}..${path.sep}..${path.sep}${outsideName}`);
    expect(() => attachStage(stage, ["node_modules"], worktree)).toThrow(/lies outside the built tree/);
    expect(fs.existsSync(path.join(worktree, "node_modules"))).toBe(false);
  });

  it("refuses a workspace link whose target, resolved through a link in the worktree, lands outside the worktree", () => {
    const stage = tempDir("efh-dep-ws-real-stage-");
    const worktree = tempDir("efh-dep-ws-real-wt-");
    const elsewhere = tempDir("efh-dep-ws-real-other-");
    write(path.join(elsewhere, "index.js"), "other\n");
    write(path.join(stage, "packages", "shared", "package.json"), "{}\n");
    stageWithWorkspaceLink(stage, path.join(stage, "packages", "shared"));
    fs.mkdirSync(path.join(worktree, "packages"), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(worktree, "packages", "shared"), kind);
    expect(() => attachStage(stage, ["node_modules"], worktree)).toThrow(/resolves outside/);
    expect(fs.existsSync(path.join(worktree, "node_modules"))).toBe(false);
  });

  it("refuses a workspace link whose package is missing from the worktree", () => {
    const stage = tempDir("efh-dep-ws-missing-stage-");
    const worktree = tempDir("efh-dep-ws-missing-wt-");
    write(path.join(stage, "packages", "shared", "package.json"), "{}\n");
    stageWithWorkspaceLink(stage, path.join(stage, "packages", "shared"));
    expect(() => attachStage(stage, ["node_modules"], worktree)).toThrow(/is missing under/);
    expect(fs.existsSync(path.join(worktree, "node_modules"))).toBe(false);
  });

  it("fast-fails without stalling when pnpm-lock.yaml is a Phase 0 stub lacking locked packages", async () => {
    const stage = tempDir("efh-dep-stub-stage-");
    const store = tempDir("efh-dep-stub-store-");
    write(path.join(stage, "pnpm-lock.yaml"), 'lockfileVersion: "9.0"\n');
    write(
      path.join(stage, "package.json"),
      JSON.stringify({ name: "phase0-app", devDependencies: { typescript: "^5.7.0" } }),
    );
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 1500);
    const started = Date.now();
    try {
      await expect(installStage("pnpm", stage, store, false, ac.signal)).rejects.toThrow(/stub lockfile|outdated/i);
      expect(Date.now() - started).toBeLessThan(1000);
    } finally {
      clearTimeout(timer);
    }
  });
});
