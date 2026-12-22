// covers: N11, L1 — cleaning up after the first setup never touches the owner's files. Everything here is temporary.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitIntegrationRepo } from "../../src/phase0/git-repo.js";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", windowsHide: true });

describe("first-setup cleanup", () => {
  it("removes only its own worktrees, also when it runs from a linked worktree of the project", async () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ef-l1-"));
    made.push(base);
    const project = path.join(base, "project");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, "mine.txt"), "mine");
    git(project, "init", "-b", "main");
    git(project, "add", "-A");
    git(project, "-c", "user.name=t", "-c", "user.email=t@t.invalid", "commit", "-m", "mine");
    const slots = path.join(base, "data", "slots");
    const integration = path.join(base, "data", "integration");
    const slot = path.join(slots, "one");
    const ownWork = path.join(base, "my-other-worktree");
    fs.mkdirSync(slots, { recursive: true });
    git(project, "worktree", "add", "-b", "harness/integration", integration);
    git(project, "worktree", "add", "-b", "slot-one", slot);
    git(project, "worktree", "add", "-b", "feature", ownWork);

    await GitIntegrationRepo.open(integration).removeRegisteredWorktrees(slots);

    expect(fs.existsSync(slot)).toBe(false);
    for (const kept of [project, integration, ownWork]) {
      expect(fs.readFileSync(path.join(kept, "mine.txt"), "utf8"), kept).toBe("mine");
    }
    expect(git(project, "status", "--porcelain").trim()).toBe("");
  });
});
