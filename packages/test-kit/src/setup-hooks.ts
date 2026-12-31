// Per-file hooks every kit-based test gets (fast and system). Registered by the setup files, so tests never call them.
//  - after each test: temp folders are removed and real timers are restored;
//  - after the file: temp folders are removed again, and (fast tier) the file fails if it started a handle that is still
//    running. The handles that were already running before the file began are ignored, so a socket left by an earlier
//    file in the same worker never fails this one. Worker reuse (isolate: false) keeps those sockets alive on purpose.
import { afterAll, afterEach, expect, vi } from "vitest";
import { closeOpenProjectStateDbs } from "../../db/src/state-db/project-state-db.js";
import { cleanupTempDirs, honourRemoveRetries } from "./temp.js";

export interface TestKitHookOptions {
  /** Fail the file when it leaves a server, socket, pipe or timer running. Off for the system tier, which keeps shared resources. */
  readonly openHandles: boolean;
}

/** Handle kinds that a finished file must not leave running. Vitest's own bookkeeping is excluded by the snapshot. */
export const HANDLE_KINDS = ["Timeout", "TCPServerWrap", "PipeServerWrap", "PipeWrap", "TCPSocketWrap"] as const;
export type HandleKind = (typeof HANDLE_KINDS)[number];
export type HandleCounts = Readonly<Record<HandleKind, number>>;

/**
 * How long a file's end waits for handles it closed to leave the active list. Closing is asynchronous: a keep-alive
 * socket that the file's last test ended is still listed for a few event-loop turns.
 */
export const SETTLE_MS = 500;
const SETTLE_STEP_MS = 10;

/** Number of running handles of each kind. Counts are process-wide; the file compares its own before and after. */
export function countHandles(): HandleCounts {
  const counts: Record<HandleKind, number> = { Timeout: 0, TCPServerWrap: 0, PipeServerWrap: 0, PipeWrap: 0, TCPSocketWrap: 0 };
  for (const kind of process.getActiveResourcesInfo()) {
    if ((HANDLE_KINDS as readonly string[]).includes(kind)) counts[kind as HandleKind] += 1;
  }
  return counts;
}

/** The kinds that are running more now than at `before`, as "Kind xN" text. Handles that were already running are not listed. */
export function leakedSince(before: HandleCounts, now: HandleCounts): string[] {
  return HANDLE_KINDS.flatMap((kind) => {
    const extra = now[kind] - before[kind];
    return extra > 0 ? [`${kind} x${extra}`] : [];
  });
}

/** `leakedSince`, after waiting up to SETTLE_MS for closing handles to finish closing. */
export async function settledLeaks(before: HandleCounts): Promise<string[]> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const leaked = leakedSince(before, countHandles());
    if (leaked.length === 0 || Date.now() >= deadline) return leaked;
    await new Promise<void>((resolve) => setTimeout(resolve, SETTLE_STEP_MS));
  }
}

const registeredFiles = new Set<string>();

/**
 * Registers the per-file hooks for the test file that is being set up. Called from a setup file, which vitest runs
 * before every test file. The registry is keyed by file, so a worker that keeps its modules (isolate: false) still
 * gives every file its own hooks. The handle snapshot is taken here, before the file itself is imported.
 */
export function registerTestKitHooks(options: TestKitHookOptions): void {
  const file = expect.getState().testPath ?? "unknown file";
  if (registeredFiles.has(file)) return;
  registeredFiles.add(file);
  honourRemoveRetries();
  // A daemon an earlier file left open in this worker still holds its project database. Close it before this file runs,
  // so the file can open the same project id (state.db singleton) and remove its temp folder on Windows.
  closeOpenProjectStateDbs();

  afterEach(() => {
    vi.useRealTimers();
    cleanupTempDirs();
  });

  if (!options.openHandles) {
    afterAll(() => {
      cleanupTempDirs();
    });
    return;
  }

  // process.stdin is created on first use and stays listed as a handle. Touch it before the snapshot so that a file which
  // reads stdin is not charged for a handle the runtime made once.
  void process.stdin;
  const before = countHandles();
  afterAll(async () => {
    cleanupTempDirs();
    const leaked = await settledLeaks(before);
    if (leaked.length > 0) {
      throw new Error(`this file left open handles running: ${leaked.join(", ")}. Close the daemon, socket or timer in afterEach.`);
    }
  });
}
