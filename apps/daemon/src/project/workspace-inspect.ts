import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { l0Scan } from "@ef-harness/brownfield";
import { execGit, GitSafetyScanner, inspectWorkspaceFolder } from "@ef-harness/git-engine";
import { classifyWorkspace, isNetworkAddress, NETWORK_ADDRESS_REFUSED, refuseSubfolderIn } from "./workspace-choice.js";

/**
 * What a folder the owner named is, before a project is put in it (workspace-and-git.md, "Folder states"). Read only:
 * nothing is created or changed here. `setUpGit` is the one write, and it runs only after the owner's click.
 */
export type PlaceInspection =
  | { readonly kind: "empty" }
  | { readonly kind: "project" }
  | { readonly kind: "git"; readonly uncommitted: number }
  /** Files EF cannot work on yet: no Git, or no commit. `leftOut` is what the first commit will not take. */
  | { readonly kind: "needs_git"; readonly leftOut: readonly string[] }
  | { readonly kind: "blocked"; readonly reason: string };

export async function inspectPlace(folder: string, isProject: boolean): Promise<PlaceInspection> {
  // Said before the folder is touched: a server that is off would make every later step wait.
  if (isNetworkAddress(folder)) return blocked(NETWORK_ADDRESS_REFUSED);
  if (!fs.existsSync(folder)) return { kind: "empty" };
  if (!fs.statSync(folder).isDirectory()) return blocked("That is a file, not a folder.");
  if (isProject) return { kind: "project" };
  const unsafe = refusal(folder);
  if (unsafe !== null) return blocked(unsafe);
  if (classifyWorkspace(folder) === "empty") return { kind: "empty" };

  if (!fs.existsSync(path.join(folder, ".git"))) {
    const outer = await trackingRepoAbove(folder);
    if (outer !== null) return blocked(`That folder is part of the repository "${outer}". Name that folder instead.`);
    if (holdsRepos(folder)) return blocked("That folder holds other projects. Name the one you mean.");
    return { kind: "needs_git", leftOut: await leftOutOfFirstCommit(folder) };
  }
  const state = await inspectWorkspaceFolder(folder);
  if (state.midOperation) return blocked("Git is in the middle of a merge or rebase there. Finish it in your editor first.");
  if (state.head === null) return { kind: "needs_git", leftOut: await leftOutOfFirstCommit(folder) };
  if (state.detached) return blocked("That repository is not on a branch. Check out a branch first.");
  return { kind: "git", uncommitted: state.dirtyCount };
}

/** "Set up Git here": a `.git`, a `.gitignore` that keeps secrets and bulk out, and one first commit of the rest. */
export async function setUpGit(folder: string): Promise<{ readonly leftOut: readonly string[] }> {
  const scanner = new GitSafetyScanner({ root: folder });
  const report = await scanner.scanWorkingTreeForBaseline();
  if (!fs.existsSync(path.join(folder, ".git"))) await git(folder, ["init", "-b", "main"]);
  const proposal = await scanner.generateGitignoreProposal();
  if (proposal.additions.length > 0) await scanner.applyUserEditedProposal(proposal.proposedText, proposal);
  await git(folder, ["add", "-A"]);
  // A secret or a large file the ignore lines missed still never enters the commit.
  for (const file of [...report.secretsNotCommitted, ...report.largeFiles.map((item) => item.file)]) {
    await git(folder, ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", file]);
  }
  const identity = await execGit({ args: ["config", "user.email"], cwd: folder });
  const fallback = identity.stdout.trim().length > 0 ? [] : ["-c", "user.name=EF Harness", "-c", "user.email=harness@local.invalid"];
  await git(folder, [...fallback, "commit", "--allow-empty", "-m", "chore: baseline of the files already here"]);
  return { leftOut: leftOutList(report) };
}

async function git(cwd: string, args: readonly string[]): Promise<void> {
  // The token is the owner's click on "Set up Git here": without it the runner refuses to write in their folder.
  const result = await execGit({ args: [...args], cwd, userExplicitConsentToken: "owner-set-up-git" });
  if (result.exitCode !== 0) throw new Error(`git ${args.find((arg) => !arg.startsWith("-")) ?? ""} failed: ${result.stderr || result.stdout}`);
}

async function leftOutOfFirstCommit(folder: string): Promise<readonly string[]> {
  return leftOutList(await new GitSafetyScanner({ root: folder }).scanWorkingTreeForBaseline());
}

function leftOutList(report: Awaited<ReturnType<GitSafetyScanner["scanWorkingTreeForBaseline"]>>): string[] {
  return [...new Set([...report.secretsNotCommitted, ...report.largeFiles.map((item) => item.file), ...report.recommendedIgnores])];
}

/** A drive root, the home folder or a system folder is never one project. */
function refusal(folder: string): string | null {
  if (l0Scan.isTooBroadToScan(folder)) return "That is your home folder or a whole drive. Name a project folder.";
  try {
    refuseSubfolderIn(folder);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/**
 * The repository above that already tracks files in this folder, or null. A second `.git` there would hide those files
 * from it. A folder the outer repository does not track (a new one inside it) can have its own. The home folder and
 * above are not looked at (dotfile repositories).
 */
async function trackingRepoAbove(folder: string): Promise<string | null> {
  const home = path.resolve(os.homedir()).toLowerCase();
  for (let dir = path.dirname(path.resolve(folder)); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    if (dir.toLowerCase() === home) return null;
    if (!fs.existsSync(path.join(dir, ".git"))) continue;
    const tracked = await execGit({ args: ["ls-files", "--", path.relative(dir, path.resolve(folder)).replaceAll("\\", "/")], cwd: dir });
    return tracked.stdout.trim().length > 0 ? dir : null;
  }
  return null;
}

function holdsRepos(folder: string): boolean {
  return fs
    .readdirSync(folder, { withFileTypes: true })
    .some((entry) => entry.isDirectory() && fs.existsSync(path.join(folder, entry.name, ".git")));
}

function blocked(reason: string): PlaceInspection {
  return { kind: "blocked", reason };
}
