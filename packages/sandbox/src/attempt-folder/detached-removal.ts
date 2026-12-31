import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const SCRIPT_NAME = "detached-removal-main.js";

/**
 * Where the removal script can be. Beside this file is the built output. When this file runs from source, the script is
 * in the package's dist folder instead. The package root is two folders up from both places.
 */
export function detachedRemovalScriptCandidates(here: string = HERE): string[] {
  const packageRoot = path.resolve(here, "..", "..");
  return [path.join(here, SCRIPT_NAME), path.join(packageRoot, "dist", "attempt-folder", SCRIPT_NAME)];
}

/** The first candidate that exists. Throws, naming every place it looked, when none does. */
export function resolveDetachedRemovalScript(candidates: readonly string[] = detachedRemovalScriptCandidates()): string {
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    `detached removal script ${SCRIPT_NAME} not found (looked in ${candidates.join(", ")}); run the sandbox build: pnpm --filter @ef-harness/sandbox build`,
  );
}

/** True when a detached removal can be started. Callers check this before they rename a tree out. */
export function detachedRemovalAvailable(candidates?: readonly string[]): boolean {
  try {
    resolveDetachedRemovalScript(candidates);
    return true;
  } catch {
    return false;
  }
}

/** A started detached removal. `isRunning` reads the process table, so it works while the caller's event loop is blocked. */
export interface DetachedRemoval {
  readonly target: string;
  isRunning(): boolean;
}

export interface DetachedRemovalOptions {
  /** Replaces the spawn call. Tests use this to avoid starting a real process. */
  readonly spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
  /** Replaces the script search. Tests use this to point at a missing script or a fixture. */
  readonly scriptCandidates?: readonly string[];
}

/**
 * Deletes a renamed-out attempt tree in a separate, detached process: the Tier C marks are released (a walk over every
 * object in the tree), then the tree is deleted. The caller does not wait for either step. A tree the child cannot finish
 * stays where it is, under the path the caller renamed it to. Throws when the script is missing or the child cannot start,
 * so the caller can leave the tree where it is and not count it as pending.
 */
export function scheduleAttemptTreeRemoval(target: string, options: DetachedRemovalOptions = {}): DetachedRemoval {
  const pid = startRemoval([target], options);
  return {
    target,
    isRunning: () => processAlive(pid),
  };
}

function startRemoval(args: readonly string[], options: DetachedRemovalOptions): number {
  const script = resolveDetachedRemovalScript(options.scriptCandidates);
  const start = options.spawn ?? spawn;
  const child = start(process.execPath, [script, ...args], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => undefined);
  child.unref();
  if (child.pid === undefined) throw new Error(`detached removal of ${args[0] ?? ""} did not start`);
  return child.pid;
}

/** One detached process that removes every tree arriving in a folder. */
export interface AttemptTreeRemover {
  /** Call after a tree was renamed into the folder. Starts the process when none is there to see it; throws when it cannot. */
  arrived(tree: string): DetachedRemoval;
  /** No more trees will come: the process ends when the folder has none left. */
  finish(): void;
}

/**
 * Removes the trees renamed into `folder` whose names start with `prefix`, as `scheduleAttemptTreeRemoval` does for one.
 * `lease` is a file of the caller's own: while it exists, a process looks at the folder. The process ends with its owner,
 * and after ten quiet seconds.
 */
export function startAttemptTreeRemover(
  input: { readonly folder: string; readonly prefix: string; readonly lease: string },
  options: DetachedRemovalOptions = {},
): AttemptTreeRemover {
  let pid: number | undefined;
  return {
    arrived(tree) {
      if (pid === undefined || !fs.existsSync(input.lease) || !processAlive(pid)) {
        fs.mkdirSync(path.dirname(input.lease), { recursive: true });
        fs.writeFileSync(input.lease, "");
        try {
          pid = startRemoval([input.folder, input.prefix, input.lease, String(process.pid)], options);
        } catch (error) {
          fs.rmSync(input.lease, { force: true });
          throw error;
        }
      }
      const started = pid;
      return { target: tree, isRunning: () => processAlive(started) };
    },
    finish: () => fs.rmSync(input.lease, { force: true }),
  };
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
