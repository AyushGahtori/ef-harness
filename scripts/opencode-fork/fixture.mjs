// Test support: builds a scratch OpenCode v2.4.5 tree from the committed (HEAD) files of the sibling clone, so tests
// exercise the real upstream anchors instead of invented ones. Tests should skip with CLONE_SKIP_REASON when the
// clone is absent.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FORK_PATCHES } from "./patches.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The sibling fork clone: <repo>/../ef-harness-app. */
export const CLONE_DIR = path.resolve(here, "..", "..", "..", "ef-harness-app");
export const CLONE_READY = fs.existsSync(path.join(CLONE_DIR, "packages", "desktop", "package.json"));
export const CLONE_SKIP_REASON = CLONE_READY ? undefined : `no sibling clone at ${CLONE_DIR} (run from a checkout that has it)`;

/** Every upstream file the kit edits, plus the LICENSE (read by F8) and package.json (version check). */
export function kitUpstreamFiles() {
  const files = new Set(FORK_PATCHES.flatMap((p) => p.edits.filter((e) => !e.create).map((e) => e.file)));
  files.add("LICENSE");
  files.add("package.json");
  return [...files];
}

/**
 * Writes the HEAD version of the kit's upstream files into `makeDir()` and returns that directory.
 * `makeDir` lets each test register its own cleanup.
 */
export function makeUpstreamFixture(makeDir) {
  if (!CLONE_READY) throw new Error(CLONE_SKIP_REASON);
  const root = makeDir();
  for (const file of kitUpstreamFiles()) {
    const body = execFileSync("git", ["-C", CLONE_DIR, "show", `HEAD:${file}`], { maxBuffer: 64 * 1024 * 1024 });
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), body);
  }
  return root;
}
