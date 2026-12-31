// Temp folders and pipe names that never collide between tests, files, workers or processes.
// Folders are removed after each test by the hook that setup-hooks.ts registers.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";

const tracked = new Set<string>();
const SEQ_KEY = Symbol.for("@ef-harness/test-kit/sequence");

/** A counter that survives module re-imports (isolate: true reloads modules per file, the process does not). */
function nextSequence(): number {
  const store = globalThis as unknown as Record<symbol, number | undefined>;
  const current = store[SEQ_KEY] ?? 0;
  store[SEQ_KEY] = current + 1;
  return current + 1;
}

function workerTag(): string {
  return process.env.VITEST_WORKER_ID ?? process.env.VITEST_POOL_ID ?? "main";
}

function slug(label: string): string {
  const cleaned = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned.length > 0 ? cleaned.slice(0, 40) : "t";
}

/**
 * A fresh folder for one test, under `<os tmp>/efh-test/<pid>-<worker>/<n>-<label>`. It is deleted after the test
 * (see `cleanupTempDirs`), so nothing is left behind even when the test fails.
 */
export function tempDir(label = "tmp"): string {
  const dir = path.join(os.tmpdir(), "efh-test", `${process.pid}-${workerTag()}`, `${nextSequence()}-${slug(label)}`);
  fs.mkdirSync(dir, { recursive: true });
  tracked.add(dir);
  return dir;
}

/**
 * A pipe name no other test, worker or process will use: `\\.\pipe\efh-t-<pid>-<worker>-<n>-<label>` on Windows.
 * Elsewhere a socket file in the temp folder. The name is never a fixed string, so planner and plugin tests can run
 * at the same time.
 */
export function uniquePipe(label = "pipe"): string {
  const name = `efh-t-${process.pid}-${workerTag()}-${nextSequence()}-${slug(label)}`;
  if (process.platform === "win32") return `\\\\.\\pipe\\${name}`;
  const file = path.join(os.tmpdir(), "efh-test", `${name}.sock`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return file;
}

/** Removes a test's folder, waiting while a stopped child process still holds it. Node 24 ignores rmSync's maxRetries. */
export function removeTree(dir: string, waitMs = 5_000): void {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (Date.now() >= until) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

const HONOURED = Symbol.for("@ef-harness/test-kit/rm-retries");

/**
 * Makes `fs.rmSync(dir, { maxRetries })` do what it says in a test process. Node 24 ignores the option on Windows and
 * fails at once when a child that was just stopped still holds the folder. A folder that stays in use still throws.
 * Only calls that ask for retries change. EF's own code never asks: it has its own loop (`removeSync` in packages/db).
 */
export function honourRemoveRetries(): void {
  const target = fs as unknown as { rmSync: typeof fs.rmSync & { [HONOURED]?: true } };
  if (target.rmSync[HONOURED]) return;
  const real = target.rmSync;
  const rmSync: typeof target.rmSync = (file, options) => {
    if (!options?.maxRetries) return real(file, options);
    const until = Date.now() + 5_000;
    for (;;) {
      try {
        return real(file, { recursive: options.recursive ?? false, force: options.force ?? false });
      } catch (error) {
        if (!IN_USE.has((error as NodeJS.ErrnoException).code ?? "") || Date.now() >= until) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      }
    }
  };
  rmSync[HONOURED] = true;
  target.rmSync = rmSync;
  syncBuiltinESMExports();
}

const IN_USE = new Set(["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"]);

/** Removes every folder handed out by `tempDir` so far. Throws with the list of folders that could not be removed. */
export function cleanupTempDirs(): void {
  const failed: string[] = [];
  for (const dir of tracked) {
    try {
      removeTree(dir);
    } catch (error) {
      failed.push(`${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  tracked.clear();
  if (failed.length > 0) throw new Error(`temp folders could not be removed:\n${failed.join("\n")}`);
}

/** Folders currently tracked (used by tests of the kit itself). */
export function trackedTempDirs(): readonly string[] {
  return [...tracked];
}
