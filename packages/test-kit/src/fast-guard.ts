// Setup file for the fast project. It replaces the process-spawning functions of child_process with ones that throw,
// so a fast test that starts a process fails with a message that says what to do. Playwright's browser launch and
// Electron's launch both start their process through child_process, so they are covered too.
//
// The module is loaded for its side effect: importing it installs the guard, and the hooks in setup-hooks.ts run.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { expect } from "vitest";
import { preloadDaemonBundle } from "./daemon.js";
import { registerTestKitHooks } from "./setup-hooks.js";
import { FastTierViolation, GUARDED_SPAWN_FUNCTIONS } from "./violation.js";

export { FastTierViolation, GUARDED_SPAWN_FUNCTIONS } from "./violation.js";

function currentTestFile(): string {
  const state = expect.getState();
  return typeof state.testPath === "string" ? state.testPath : "unknown file";
}

/** Replaces the spawning functions on the shared child_process module. Safe to call more than once. */
export function installFastGuard(): void {
  const target = childProcess as unknown as Record<string, unknown>;
  for (const name of GUARDED_SPAWN_FUNCTIONS) {
    target[name] = function blockedInFastTier(): never {
      throw new FastTierViolation(currentTestFile(), name);
    };
  }
  // ESM named imports (`import { spawn } from "node:child_process"`) read live bindings that Node refreshes on this call.
  syncBuiltinESMExports();
}

/**
 * A file that boots the in-process daemon loads the daemon bundle here, in the setup file, so the first load (about 4 s
 * per worker) is not charged to a test's 5 s timeout. Other files do not pay for it.
 */
function preloadDaemonForThisFile(): void {
  const testPath = expect.getState().testPath;
  if (typeof testPath !== "string") return;
  if (!fs.readFileSync(testPath, "utf8").includes("inProcessDaemon")) return;
  preloadDaemonBundle();
}

installFastGuard();
registerTestKitHooks({ openHandles: true });
preloadDaemonForThisFile();
