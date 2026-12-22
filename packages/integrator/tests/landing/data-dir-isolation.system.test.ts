// covers: AREA-LANDING — landing keeps its receipts and state in the given data folder, never beside the developer's repo
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "@ef-harness/test-kit";
import { ZeroStashLandingExecutor } from "../../src/landing/zero-stash-executor.js";

const git = (repo: string, ...args: string[]): string => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", windowsHide: true }).trim();

describe("landing data folder", () => {
  it("writes nothing into the folder that holds the repository", async () => {
    const parent = tempDir("ef-landing-isolation");
    const repo = path.join(parent, "app");
    const dataDir = tempDir("ef-landing-isolation-data");
    fs.mkdirSync(repo);
    execFileSync("git", ["init", "-q", "--initial-branch=main", repo], { windowsHide: true });
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "commit", "-q", "--allow-empty", "-m", "start");
    git(repo, "checkout", "-q", "-b", "harness/integration");
    fs.writeFileSync(path.join(repo, "built.txt"), "built\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", "build");
    git(repo, "checkout", "-q", "main");

    const executor = new ZeroStashLandingExecutor({ dataDir });
    const result = await executor.execute({ repoPath: repo, targetBranch: "main" });

    expect(result.ok).toBe(true);
    expect(executor.verifyZeroForbiddenGitInvocations()).toBe(true);
    expect(fs.readdirSync(parent)).toEqual(["app"]);
    expect(fs.existsSync(path.join(dataDir, "landing-receipts.db"))).toBe(true);
  });
});
