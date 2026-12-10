// Runs once per vitest process before the system tier. It builds the git templates (see git.ts) into a cache folder
// under test-results/, and provides the folder to the tests through inject("efhGitTemplates"). A cache hit costs nothing,
// so the four system shards do not each rebuild the templates.
import fs from "node:fs";
import path from "node:path";
import type { TestProject } from "vitest/node";
import { buildGitTemplate, GIT_SHAPES } from "./git.js";
import { repoRoot } from "./aliases.js";

/** Bump when a template's content changes, so stale caches are not reused. */
export const TEMPLATE_VERSION = "1";

export function templateCacheRoot(root: string = repoRoot()): string {
  return path.join(root, "test-results", "system-templates", `v${TEMPLATE_VERSION}`);
}

const READY_MARKER = ".ready";

/** Builds every shape into `root` unless a complete cache is already there. Returns the folder that holds the templates. */
export function ensureGitTemplates(root: string = templateCacheRoot()): string {
  if (fs.existsSync(path.join(root, READY_MARKER))) return root;
  fs.mkdirSync(path.dirname(root), { recursive: true });
  const building = `${root}.building-${process.pid}-${Date.now()}`;
  fs.rmSync(building, { recursive: true, force: true });
  fs.mkdirSync(building, { recursive: true });
  try {
    for (const shape of GIT_SHAPES) buildGitTemplate(shape, path.join(building, shape));
    fs.writeFileSync(path.join(building, READY_MARKER), new Date().toISOString());
    try {
      fs.renameSync(building, root);
    } catch (error) {
      // Another shard finished first. Its cache is complete; ours is not needed.
      if (!fs.existsSync(path.join(root, READY_MARKER))) throw error;
      fs.rmSync(building, { recursive: true, force: true });
    }
  } catch (error) {
    fs.rmSync(building, { recursive: true, force: true });
    throw error;
  }
  return root;
}

export default function setup(project: TestProject): void {
  const root = ensureGitTemplates();
  project.provide("efhGitTemplates", { root });
}
