// covers: AREA-WORKTREE — inspecting a real folder reports the expected entries
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { gitRepo } from "@ef-harness/test-kit";
import { inspectWorkspaceFolder } from "../../src/runner/inspect-folder.js";
import { systemGit } from "./helpers.js";

const IDENTITY_NAME = "efh-test";
const IDENTITY_EMAIL = "efh-test@example.invalid";

const CHEAP_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "ef-no-global-gitconfig",
  GIT_CONFIG_COUNT: "6",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
  GIT_CONFIG_KEY_3: "core.fscache",
  GIT_CONFIG_VALUE_3: "true",
  GIT_CONFIG_KEY_4: "user.name",
  GIT_CONFIG_VALUE_4: IDENTITY_NAME,
  GIT_CONFIG_KEY_5: "user.email",
  GIT_CONFIG_VALUE_5: IDENTITY_EMAIL,
  OneDrive: "",
  OneDriveCommercial: "",
  OneDriveConsumer: "",
};

Object.assign(process.env, CHEAP_GIT_ENV);

describe("inspectWorkspaceFolder (system core)", () => {
  it("inspecting a real folder reports the expected entries", async () => {
    const repo = gitRepo("one-commit");
    const gitBinary = systemGit();
    const env = { ...process.env };
    const head = repo.git("rev-parse", "HEAD");

    const inspect = (folder: string) =>
      inspectWorkspaceFolder(folder, { env, gitBinary, timeoutMs: 20_000 });

    const clean = await inspect(repo.dir);
    expect(clean.primary).toBe("git_clean");
    expect(clean.states).toContain("git_clean");
    expect(clean.head).toBe(head);
    expect(clean.branch).toBe("main");
    expect(clean.detached).toBe(false);
    expect(clean.dirtyCount).toBe(0);
    expect(clean.identity).toEqual({ name: IDENTITY_NAME, email: IDENTITY_EMAIL, missing: false });
    expect(clean.states).not.toContain("missing_git_identity");

    fs.writeFileSync(path.join(repo.dir, "README.md"), "changed\n");
    fs.writeFileSync(path.join(repo.dir, "new-file.txt"), "new\n");
    fs.writeFileSync(path.join(repo.dir, "another.txt"), "another\n");
    const dirty = await inspect(repo.dir);
    expect(dirty.primary).toBe("git_dirty");
    expect(dirty.dirtyCount).toBe(3);
    expect(dirty.dirtyFiles.map((file) => `${file.kind}:${file.path}`).sort()).toEqual([
      "modified:README.md",
      "untracked:another.txt",
      "untracked:new-file.txt",
    ]);
    expect(dirty.actions).toEqual(
      expect.arrayContaining(["Include my changes", "Start from my last commit", "Let me commit first"]),
    );
  });
});