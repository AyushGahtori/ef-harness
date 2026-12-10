import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { resolveGitBinary, scrubGitEnv } from "@ef-harness/git-engine";

function cancelledError(): Error {
  const error = new Error("isolated copy cancelled");
  error.name = "AbortError";
  return error;
}

export interface IsolatedCopyOptions {
  /** The user's repository. It is only read: clone reads its objects and writes nothing into its .git or working tree. */
  readonly sourceRepo: string;
  /** The commit to check out in the copy (a SHA, or HEAD). */
  readonly commitSha: string;
  /** Where the copy's container directory is created. Must be outside the user's repository. */
  readonly parentDir: string;
  readonly gitBinary?: string;
  /** Aborts the clone or checkout in progress; the partial copy is removed. */
  readonly signal?: AbortSignal | undefined;
}

export interface IsolatedCopy {
  /** The checked-out copy. Scripts run here, never in the user's repository. */
  readonly path: string;
  dispose(): Promise<void>;
}

/** True when `child` is `parent` or lies inside it. Both paths must already be absolute. */
function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Runs one git command without a shell. On abort the child is killed, and this settles only after git has exited: on
 * Windows a process keeps its directory handles until it ends, so the caller can then remove the copy without racing it.
 */
export function runGitNoShell(gitBinary: string, args: readonly string[], cwd?: string, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(gitBinary, [...args], {
      ...(cwd !== undefined ? { cwd } : {}),
      ...(signal ? { signal } : {}),
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...scrubGitEnv(process.env),
        GIT_OPTIONAL_LOCKS: "0",
      },
    });
    let stderr = "";
    let failure: Error | null = null;
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (stderr.length < 16_384) stderr += chunk;
    });
    child.on("error", (error: Error) => {
      if (failure === null) failure = error;
      // A process that never started emits no close event; reject now. A started one (including an aborted one) closes later.
      if (child.pid === undefined) reject(error);
    });
    child.on("close", (code: number | null) => {
      if (failure !== null) return reject(failure);
      if (code === 0) return resolve();
      reject(new Error(`git ${args.join(" ")} exited with code ${String(code)}: ${stderr.trim()}`));
    });
  });
}

/**
 * Materializes an isolated copy of `commitSha` from `sourceRepo` under `parentDir`, using `git clone --no-hardlinks
 * --no-checkout` and `git checkout --detach`. The source repository is read, never written: no index, refs, objects,
 * or worktrees are created in it. `parentDir` may not be inside `sourceRepo`.
 */
export async function createIsolatedCopy(options: IsolatedCopyOptions): Promise<IsolatedCopy> {
  const source = path.resolve(options.sourceRepo);
  const parent = path.resolve(options.parentDir);
  if (isInside(parent, source)) {
    throw new Error("isolated copy parentDir must be outside the source repository");
  }
  const gitBinary = options.gitBinary ?? (await resolveGitBinary()).gitPath;
  if (options.signal?.aborted) throw cancelledError();
  await fs.mkdir(parent, { recursive: true });
  const containerDir = await fs.mkdtemp(path.join(parent, "ef-copy-"));
  const copyPath = path.join(containerDir, "repo");

  // One removal, shared by every caller: a second dispose waits for the first to finish instead of returning early.
  let removal: Promise<void> | null = null;
  const dispose = (): Promise<void> => {
    removal ??= fs.rm(containerDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    return removal;
  };

  try {
    // core.longpaths lets a deep checkout exceed the Windows path limit; it only affects this temporary clone.
    await runGitNoShell(
      gitBinary,
      ["-c", "core.longpaths=true", "clone", "--no-hardlinks", "--no-checkout", "--", source, copyPath],
      undefined,
      options.signal,
    );
    await runGitNoShell(
      gitBinary,
      ["-c", "core.longpaths=true", "-C", copyPath, "checkout", "--detach", options.commitSha],
      copyPath,
      options.signal,
    );
  } catch (error) {
    // The original clone or checkout error is the one that matters: a failed cleanup must not replace it.
    await dispose().catch(() => undefined);
    throw error;
  }

  return { path: copyPath, dispose };
}
