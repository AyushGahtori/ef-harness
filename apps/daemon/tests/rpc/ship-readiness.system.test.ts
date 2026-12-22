// covers: AREA-SHIP — ship readiness rpc reports what blocks a ship
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tempDir } from "@ef-harness/test-kit";
import { afterEach, describe, expect, it } from "vitest";
import { defaultShipGitPorts, shipReadiness, type ShipGitPorts } from "../../src/rpc/ship-readiness.js";
import { landingFixture } from "../execution/landing-repo.js";

/**
 * `ship.readiness` (MUST 3): a branch can be shipped only with a git remote and a GitHub sign-in on this computer. The
 * GitHub side is a named double (`GitHubSignInDouble`) that answers the sign-in question without any network or token; the
 * git side is a named double for the logic, and the default git ports run against a real temporary repository.
 */

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function GitHubSignInDouble(signedIn: boolean): { githubSignedIn(): Promise<boolean> } {
  return { githubSignedIn: async () => signedIn };
}

function GitPortsDouble(options: { readonly remoteUrl: string | null; readonly signedIn: boolean }): ShipGitPorts {
  const github = GitHubSignInDouble(options.signedIn);
  return {
    gitRemoteUrl: async () => options.remoteUrl,
    currentBranch: async () => "feature/checkout",
    unlandedCommits: async () => 0,
    headSha: async () => "9f1c2aa0e4b7d3c1a2b3c4d5e6f7a8b9c0d1e2f3",
    headSubject: async () => "Add checkout totals",
    githubSignedIn: github.githubSignedIn,
  };
}

describe("ship.readiness: a branch ships only with a remote and a GitHub sign-in (MUST 3)", () => {
  it("no remote: the blocker names the fix, and the branch is not ready", async () => {
    const readiness = await shipReadiness({ repoPath: "C:/work/app" }, GitPortsDouble({ remoteUrl: null, signedIn: true }));
    expect(readiness.ready).toBe(false);
    expect(readiness.blockers).toEqual([
      {
        code: "no_remote",
        message: "This repository has no git remote named origin.",
        fix: "Add one with: git remote add origin <your GitHub repository URL>, then run /ship again.",
      },
    ]);
  });

  it("GitHub not signed in: the blocker says to run gh auth login", async () => {
    const readiness = await shipReadiness({ repoPath: "C:/work/app" }, GitPortsDouble({ remoteUrl: "https://github.com/acme/app.git", signedIn: false }));
    expect(readiness.ready).toBe(false);
    expect(readiness.blockers.map((blocker) => blocker.code)).toEqual(["no_github_auth"]);
    expect(readiness.blockers[0]?.fix).toBe("Run: gh auth login, then run /ship again.");
  });

  it("both missing: both blockers are listed, remote first", async () => {
    const readiness = await shipReadiness({ repoPath: "C:/work/app" }, GitPortsDouble({ remoteUrl: null, signedIn: false }));
    expect(readiness.blockers.map((blocker) => blocker.code)).toEqual(["no_remote", "no_github_auth"]);
  });

  it("ready: the branch, its head commit and subject are reported, with no blockers", async () => {
    const readiness = await shipReadiness({ repoPath: "C:/work/app", remote: "upstream" }, GitPortsDouble({ remoteUrl: "https://github.com/acme/app.git", signedIn: true }));
    expect(readiness).toMatchObject({
      ready: true,
      branch: "feature/checkout",
      headSha: "9f1c2aa0e4b7d3c1a2b3c4d5e6f7a8b9c0d1e2f3",
      headSubject: "Add checkout totals",
      remote: { name: "upstream", url: "https://github.com/acme/app.git" },
      blockers: [],
    });
  });

  it("the default git ports read a real repository: a remote is found only when one is configured", async () => {
    const root = tempDir("ef-ship-readiness");
    roots.push(root);
    const repo = path.join(root, "app");
    execFileSync("git", ["init", "--initial-branch=feature-checkout", repo], { windowsHide: true });
    execFileSync("git", ["-C", repo, "config", "core.autocrlf", "false"], { windowsHide: true });
    execFileSync("git", ["-C", repo, "config", "user.name", "Ayush Test"], { windowsHide: true });
    execFileSync("git", ["-C", repo, "config", "user.email", "ayush-test@example.com"], { windowsHide: true });
    writeFileSync(path.join(repo, "README.md"), "app\n", "utf8");
    execFileSync("git", ["-C", repo, "add", "-A"], { windowsHide: true });
    execFileSync("git", ["-C", repo, "commit", "-m", "Add checkout totals"], { windowsHide: true });

    const ports = defaultShipGitPorts();
    expect(await ports.gitRemoteUrl(repo, "origin")).toBeNull();
    expect(await ports.currentBranch(repo)).toBe("feature-checkout");
    expect(await ports.headSubject(repo)).toBe("Add checkout totals");
    expect(await ports.headSha(repo)).toMatch(/^[0-9a-f]{40}$/);

    execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://github.com/acme/app.git"], { windowsHide: true });
    expect(await ports.gitRemoteUrl(repo, "origin")).toBe("https://github.com/acme/app.git");
  });

  it("a finished build that is not in the folder blocks the push until it is landed", async () => {
    const fixture = landingFixture();
    const ports: ShipGitPorts = { ...defaultShipGitPorts(), githubSignedIn: async () => true, gitRemoteUrl: async () => "https://github.com/acme/app.git" };

    const before = await shipReadiness({ repoPath: fixture.repo }, ports);
    expect(before.ready).toBe(false);
    expect(before.blockers.map((blocker) => blocker.code)).toEqual(["unlanded_build"]);
    expect(before.blockers[0]!.message).toContain("1 commit(s)");

    await fixture.call("landing.execute");

    expect(await shipReadiness({ repoPath: fixture.repo }, ports)).toMatchObject({ ready: true, blockers: [] });
  });
});
