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
  const script = resolveDetachedRemovalScript(options.scriptCandidates);
  const start = options.spawn ?? spawn;
  const child = start(process.execPath, [script, target], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => undefined);
  child.unref();
  const pid = child.pid;
  if (pid === undefined) throw new Error(`detached removal of ${target} did not start`);
  return {
    target,
    isRunning: () => processAlive(pid),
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
