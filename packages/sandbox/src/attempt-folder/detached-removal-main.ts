import fs from "node:fs";
import path from "node:path";
import { releaseAttemptFolderMarks } from "./checkout.js";

/*
 * Runs in a detached process. It releases the Tier C marks of renamed-out attempt trees, deletes them, and exits. It must
 * be a real file: the same code as a `node -e` script lost its escapes on Windows, and its Tier C broker lane never answered.
 *
 * One argument is one tree (scheduleAttemptTreeRemoval). Four are a folder that trees keep arriving in, the start of the
 * names that are ours, the lease file and the process that owns it (startAttemptTreeRemover): starting this process and
 * its PowerShell lane costs a second of work, so one of them serves a whole build.
 */
const IDLE_MS = 10_000;

async function remove(target: string): Promise<void> {
  try {
    releaseAttemptFolderMarks({ worktreePath: target });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  }
  // The async form: Node 24 ignores maxRetries in rmSync, and a tree just released can still be in use on Windows.
  await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function serve(folder: string, prefix: string, lease: string, owner: number): Promise<void> {
  const failed = new Set<string>();
  /** Removes what is there now, and says whether there was anything. */
  const pass = async (): Promise<boolean> => {
    const entries = await fs.promises.readdir(folder, { withFileTypes: true }).catch(() => []);
    // Real folders only: a link of that name could point anywhere.
    const trees = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix) && !failed.has(entry.name));
    // One that cannot be removed stays for the sweep of the next start.
    for (const { name } of trees) await remove(path.join(folder, name)).catch(() => failed.add(name));
    return trees.length > 0;
  };
  let quietSince = Date.now();
  for (;;) {
    if (await pass()) quietSince = Date.now();
    // The owner takes the lease away when it has no more trees.
    else if (!fs.existsSync(lease) || !alive(owner) || Date.now() - quietSince > IDLE_MS) break;
    else await new Promise((resolve) => setTimeout(resolve, 100));
  }
  // The lease goes first, then one more look: a tree that arrived while it was there is seen here, and for a later one
  // the owner finds no lease and starts another process.
  fs.rmSync(lease, { force: true });
  await pass();
}

const [target, prefix, lease, owner] = process.argv.slice(2);
if (target === undefined || target.length === 0) process.exit(2);
if (prefix && lease && owner) await serve(target, prefix, lease, Number(owner));
else await remove(target);
process.exit(0);
