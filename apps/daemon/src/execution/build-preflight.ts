/**
 * Everything checked before a build starts or resumes (N10). A failed check is an answer for the owner, with the
 * next step, and never a raw exception. Nothing here changes the project: git setup and the first setup run later.
 */
import { execGit } from "./git-exec.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { queryStartTime, type ProjectStateDb } from "@ef-harness/db";
import { inspectPlace } from "../project/workspace-inspect.js";
import { missingTools } from "./required-tools.js";

export type BuildBlockedAction = "choose_folder" | "fix_git" | "open_connections" | "allow_internet" | "free_space" | "free_memory" | "open_other" | "install_tools";

export class BuildBlockedError extends Error {
  constructor(
    readonly action: BuildBlockedAction,
    message: string,
  ) {
    super(message);
    this.name = "BuildBlockedError";
  }
}

export interface PreflightPorts {
  /** The plain message for a tool this PC lacks (Git, the package manager), or null. Looks on the PATH by default. */
  readonly toolCheck?: () => string | null;
  /** The plain message for a Node too old to run the checks, or null. */
  readonly nodeCheck?: () => Promise<string | null>;
  /** The plain message for a Credential Manager that does not work, or null. */
  readonly credentialCheck?: () => Promise<string | null>;
  /** The plain reason no model can do the work, or null. */
  readonly modelCheck?: () => Promise<string | null>;
  /** The plain reason the internet question is still open, or null. */
  readonly networkCheck?: () => Promise<string | null>;
  readonly freeDiskBytes?: (folder: string) => number | null;
  readonly freeMemoryBytes?: () => number;
  readonly lockDir?: string;
}

const MIN_FREE_DISK_BYTES = 1024 ** 3;
// Low on purpose: the scheduler already runs fewer agents when memory is short. This only stops a certain crash.
const MIN_FREE_MEMORY_BYTES = 150 * 1024 * 1024;

export async function preflightBuild(workspaceDir: string, ports: PreflightPorts = {}): Promise<void> {
  checkFolder(workspaceDir);
  // Before the Git check, which needs Git itself.
  const noTool = (ports.toolCheck ?? (() => missingTools(workspaceDir)))();
  if (noTool) throw new BuildBlockedError("install_tools", noTool);
  const oldNode = await ports.nodeCheck?.();
  if (oldNode) throw new BuildBlockedError("install_tools", oldNode);
  const noVault = await ports.credentialCheck?.();
  if (noVault) throw new BuildBlockedError("install_tools", noVault);
  await checkGit(workspaceDir);
  const holder = otherBuildHolder(workspaceDir, ports.lockDir);
  if (holder !== null) {
    throw new BuildBlockedError("open_other", `Another copy of EF is already building in this folder (process ${String(holder)}). Use that window, or close it first.`);
  }
  const free = (ports.freeDiskBytes ?? freeDiskBytes)(workspaceDir);
  if (free !== null && free < MIN_FREE_DISK_BYTES) {
    throw new BuildBlockedError("free_space", `The disk has ${gigabytes(free)} GB free. A build needs at least ${gigabytes(MIN_FREE_DISK_BYTES)} GB.`);
  }
  const memory = (ports.freeMemoryBytes ?? (() => os.freemem()))();
  if (memory < MIN_FREE_MEMORY_BYTES) {
    throw new BuildBlockedError("free_memory", `Only ${String(Math.round(memory / (1024 * 1024)))} MB of memory is free. Close some programs, then start the build again (150 MB is needed).`);
  }
  const noModel = await ports.modelCheck?.();
  if (noModel) throw new BuildBlockedError("open_connections", noModel);
  const network = await ports.networkCheck?.();
  if (network) throw new BuildBlockedError("allow_internet", network);
}

function checkFolder(workspaceDir: string): void {
  if (!fs.existsSync(workspaceDir) || !fs.statSync(workspaceDir).isDirectory()) {
    throw new BuildBlockedError("choose_folder", `The project folder ${workspaceDir} is not there any more. Open the project where it is now.`);
  }
  let probe: string | null = null;
  try {
    probe = fs.mkdtempSync(path.join(workspaceDir, ".ef-write-check-"));
  } catch {
    throw new BuildBlockedError("choose_folder", `EF cannot write in ${workspaceDir}. Allow writing there, or open the project from another folder.`);
  } finally {
    if (probe !== null) {
      try {
        fs.rmdirSync(probe);
      } catch {
        // An empty check folder left behind is harmless.
      }
    }
  }
}

async function checkGit(workspaceDir: string): Promise<void> {
  if (fs.existsSync(path.join(workspaceDir, ".git"))) return;
  // No git yet: EF makes it, unless this folder is not safe to make a repository in.
  const place = await inspectPlace(workspaceDir, false);
  if (place.kind === "blocked") throw new BuildBlockedError("fix_git", place.reason);
}

function freeDiskBytes(folder: string): number | null {
  try {
    const stats = fs.statfsSync(folder);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

function gigabytes(bytes: number): string {
  return (bytes / 1024 ** 3).toFixed(1);
}

function lockFile(workspaceDir: string, lockDir = path.join(os.tmpdir(), "ef-harness-build-locks")): string {
  const key = createHash("sha256").update(path.resolve(workspaceDir).toLowerCase()).digest("hex").slice(0, 24);
  return path.join(lockDir, `${key}.json`);
}

/** The process id of another live EF that is building in this folder, or null. */
function otherBuildHolder(workspaceDir: string, lockDir?: string): number | null {
  try {
    const held = JSON.parse(fs.readFileSync(lockFile(workspaceDir, lockDir), "utf8")) as { pid?: unknown };
    if (typeof held.pid !== "number" || held.pid === process.pid) return null;
    process.kill(held.pid, 0);
    return startedAfter(held.pid, fs.statSync(lockFile(workspaceDir, lockDir)).mtimeMs) ? null : held.pid;
  } catch {
    // No lock, an unreadable one, or its process has ended.
    return null;
  }
}

/** Windows gives a dead process's id to a new one: a process younger than the mark did not write it. */
function startedAfter(pid: number, markedAtMs: number): boolean {
  const started = Number(queryStartTime(pid));
  // Elsewhere the value is not a time of day, and an unknown one proves nothing.
  return Number.isFinite(started) && started > 1e12 && started > markedAtMs + 2000;
}

/** Marks this folder as being built by this process. The returned call takes the mark away. */
export function claimBuildFolder(workspaceDir: string, lockDir?: string): () => void {
  const file = lockFile(workspaceDir, lockDir);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid }), "utf8");
  } catch {
    // Without the mark the build still runs; only the two-copies warning is lost.
    return () => undefined;
  }
  return () => {
    try {
      fs.unlinkSync(file);
    } catch {
      // Already gone.
    }
  };
}

const PHASE0_COMMIT_META = "phase0_commit";

async function gitOk(workspaceDir: string, args: readonly string[]): Promise<{ readonly ok: boolean; readonly out: string }> {
  const run = await execGit(["-C", workspaceDir, ...args]);
  return { ok: run.status === 0, out: run.stdout.trim() };
}

/** Records the branch tip the first setup left, so a later start can tell the starter files are still there. */
export async function recordStarterCommit(stateDb: ProjectStateDb, workspaceDir: string): Promise<void> {
  const head = await gitOk(workspaceDir, ["rev-parse", "harness/integration"]);
  if (head.ok) stateDb.setMeta(PHASE0_COMMIT_META, head.out);
}

/** Whether git still holds what the first setup made. A saved "it passed" note alone does not say so. */
export async function starterFilesPresent(stateDb: ProjectStateDb, workspaceDir: string, existingRepo: boolean): Promise<boolean> {
  if (!(await gitOk(workspaceDir, ["rev-parse", "--verify", "refs/heads/harness/integration"])).ok) return false;
  const recorded = stateDb.getMeta(PHASE0_COMMIT_META);
  if (recorded) return (await gitOk(workspaceDir, ["merge-base", "--is-ancestor", recorded, "harness/integration"])).ok;
  // Set up by an earlier version: an existing repo keeps its own files, a new one has the setup commits.
  return existingRepo || (await gitOk(workspaceDir, ["log", "harness/integration", "--grep=^phase0:", "-1", "--format=%H"])).out.length > 0;
}
