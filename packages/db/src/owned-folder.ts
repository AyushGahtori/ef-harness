/**
 * The one way EF deletes a whole folder it made (N11). It refuses, always, the owner's project folder or anything
 * above it, a folder holding a real `.git` directory, a drive root, the home folder, Desktop and Documents, and
 * anything that is not inside the folder the caller says is EF's.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export class RefusedDeleteError extends Error {
  constructor(
    readonly target: string,
    why: string,
  ) {
    super(`EF will not delete ${target}: ${why}`);
    this.name = "RefusedDeleteError";
  }
}

const projectFolders = new Set<string>();

/** Marks an owner's project folder. No delete through this module can remove it or a folder above it. */
export function protectFolder(folder: string): void {
  projectFolders.add(key(folder));
}

function key(folder: string): string {
  const resolved = path.resolve(folder);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** Whether `inner` is `outer` or lies inside it. */
function within(inner: string, outer: string): boolean {
  return inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : `${outer}${path.sep}`);
}

function ownerFolders(): string[] {
  const home = os.homedir();
  const oneDrive = process.env.OneDrive;
  return [home, ...[home, ...(oneDrive ? [oneDrive] : [])].flatMap((base) => [path.join(base, "Desktop"), path.join(base, "Documents")])].map(key);
}

export function assertOwnedFolder(target: string, ownedRoot: string): void {
  if (target.trim().length === 0 || ownedRoot.trim().length === 0) throw new RefusedDeleteError(target, "no folder was named");
  const resolved = key(target);
  if (path.parse(resolved).root === resolved) throw new RefusedDeleteError(target, "it is a whole drive");
  if (ownerFolders().some((folder) => within(folder, resolved))) throw new RefusedDeleteError(target, "it is your home, Desktop or Documents folder, or above it");
  if ([...projectFolders].some((folder) => within(folder, resolved))) throw new RefusedDeleteError(target, "it is your project folder, or above it");
  const root = key(ownedRoot);
  if (resolved === root || !within(resolved, root)) throw new RefusedDeleteError(target, `it is not inside EF's folder ${ownedRoot}`);
  let dotGit: fs.Stats | null = null;
  try {
    dotGit = fs.lstatSync(path.join(resolved, ".git"));
  } catch {
    // No `.git`, or no such folder.
  }
  // EF's worktrees have a `.git` file. A `.git` directory is a repository of its own.
  if (dotGit?.isDirectory()) throw new RefusedDeleteError(target, "it holds a git repository of its own");
}

const RETRY = { recursive: true, force: true, maxRetries: 8, retryDelay: 120 } as const;

const IN_USE = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/**
 * `fs.rmSync` for a file or folder that another process may still hold for a moment, as Windows does after a child is
 * stopped. Node 24's own `maxRetries` does nothing there: it fails at once with EPERM, so the retries are made here.
 */
export function removeSync(target: string, waitMs = 5_000): void {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!IN_USE.has((error as NodeJS.ErrnoException).code ?? "") || Date.now() >= until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

export function deleteOwnedFolder(target: string, ownedRoot: string): void {
  assertOwnedFolder(target, ownedRoot);
  removeSync(target);
}

export async function deleteOwnedFolderAsync(target: string, ownedRoot: string): Promise<void> {
  assertOwnedFolder(target, ownedRoot);
  await fs.promises.rm(target, RETRY);
}
