import { execFile } from "node:child_process";

/**
 * `ship.readiness` (MUST 3, `/ship`). Before the `/ship` card is shown, the window asks whether the branch can ship at all: a
 * git remote named origin must exist, and GitHub must be signed in on this computer. When either is missing, the answer names
 * the fix, and the window shows that instead of a form. Nothing here pushes, opens, or deploys anything.
 */

export interface ShipGitPorts {
  /** The URL of a remote, or null when the repository has no remote with that name. */
  gitRemoteUrl(repoPath: string, remote: string): Promise<string | null>;
  /** The checked-out branch name, or null when HEAD is detached or the path is not a repository. */
  currentBranch(repoPath: string): Promise<string | null>;
  /** The full commit id of HEAD, or null. */
  headSha(repoPath: string): Promise<string | null>;
  /** The subject line of HEAD's commit, or null. */
  headSubject(repoPath: string): Promise<string | null>;
  /** Whether GitHub is signed in on this computer. Only the answer is read: no token is returned or stored. */
  githubSignedIn(): Promise<boolean>;
  /** Commits of a finished build that the checked-out branch does not have yet; 0 when there is none. */
  unlandedCommits(repoPath: string): Promise<number>;
}

export interface ShipBlocker {
  readonly code: "no_remote" | "no_github_auth" | "unlanded_build";
  readonly message: string;
  readonly fix: string;
}

export interface ShipReadiness {
  readonly ready: boolean;
  readonly repoPath: string;
  readonly remote: { readonly name: string; readonly url: string | null };
  readonly branch: string | null;
  readonly headSha: string | null;
  readonly headSubject: string | null;
  readonly githubSignedIn: boolean;
  readonly blockers: readonly ShipBlocker[];
}

function runCommand(command: string, args: readonly string[], cwd?: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile(
      command,
      [...args],
      { ...(cwd !== undefined ? { cwd } : {}), windowsHide: true, timeout: 15_000, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

const orNull = (promise: Promise<string>): Promise<string | null> =>
  promise.then((text) => (text.trim().length > 0 ? text.trim() : null), () => null);

/** The production ports: git and the GitHub CLI, both run without a shell. */
export function defaultShipGitPorts(): ShipGitPorts {
  return {
    gitRemoteUrl: (repoPath, remote) => orNull(runCommand("git", ["-C", repoPath, "remote", "get-url", remote])),
    currentBranch: (repoPath) => orNull(runCommand("git", ["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"])).then((name) => (name === "HEAD" ? null : name)),
    headSha: (repoPath) => orNull(runCommand("git", ["-C", repoPath, "rev-parse", "HEAD"])),
    headSubject: (repoPath) => orNull(runCommand("git", ["-C", repoPath, "log", "-1", "--format=%s"])),
    githubSignedIn: () => runCommand("gh", ["auth", "status", "--hostname", "github.com"]).then(
      () => true,
      () => false,
    ),
    unlandedCommits: (repoPath) =>
      orNull(runCommand("git", ["-C", repoPath, "rev-list", "--count", "HEAD..refs/heads/harness/integration"])).then((count) => Number(count ?? 0)),
  };
}

export async function shipReadiness(input: { readonly repoPath: string; readonly remote?: string }, ports: ShipGitPorts): Promise<ShipReadiness> {
  const remote = input.remote && input.remote.length > 0 ? input.remote : "origin";
  const [url, branch, headSha, headSubject, signedIn, unlanded] = await Promise.all([
    ports.gitRemoteUrl(input.repoPath, remote),
    ports.currentBranch(input.repoPath),
    ports.headSha(input.repoPath),
    ports.headSubject(input.repoPath),
    ports.githubSignedIn(),
    ports.unlandedCommits(input.repoPath),
  ]);
  const blockers: ShipBlocker[] = [];
  if (url === null) {
    blockers.push({
      code: "no_remote",
      message: `This repository has no git remote named ${remote}.`,
      fix: `Add one with: git remote add ${remote} <your GitHub repository URL>, then run /ship again.`,
    });
  }
  if (!signedIn) {
    blockers.push({
      code: "no_github_auth",
      message: "GitHub is not signed in on this computer.",
      fix: "Run: gh auth login, then run /ship again.",
    });
  }
  if (unlanded > 0) {
    blockers.push({
      code: "unlanded_build",
      message: `Your finished build (${String(unlanded)} commit(s)) is still on harness/integration and has not been put into your folder yet, so pushing now would send the old code.`,
      fix: "Run /land (or switch to the branch you put it on), then run /ship again.",
    });
  }
  return {
    ready: blockers.length === 0,
    repoPath: input.repoPath,
    remote: { name: remote, url },
    branch,
    headSha,
    headSubject,
    githubSignedIn: signedIn,
    blockers,
  };
}
