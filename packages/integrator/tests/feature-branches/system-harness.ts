import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import { gitRepo } from "@ef-harness/test-kit";
import { ParallelFeatureBranchManager } from "../../src/feature-branches/branch-manager.js";
import { gitOk, revParse } from "../../src/feature-branches/git.js";
import { openFeatureBranchStateDb } from "../../src/feature-branches/state-db.js";
import type { Harness } from "./fixture.js";

const gitConfig = path.join(os.tmpdir(), `ef-integrator-gitconfig-${process.pid}`);
fs.writeFileSync(gitConfig, "");

// Cheap git, through the environment only. The product spawns git with `env: { ...process.env }`.
Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: gitConfig,
  GIT_CONFIG_COUNT: "4",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
  GIT_CONFIG_KEY_3: "core.fscache",
  GIT_CONFIG_VALUE_3: "true",
});

afterAll(() => {
  fs.rmSync(gitConfig, { force: true });
});

/** One copied `one-commit` template. Never runs `git init`. */
export function copiedHarness(): Harness {
  const copied = gitRepo("one-commit");
  const repo = copied.dir;
  const head = revParse(repo, "HEAD");
  gitOk({ repo, args: ["update-ref", "refs/heads/harness/integration", head] });
  const root = path.dirname(repo);
  const state = openFeatureBranchStateDb(path.join(root, "state.db"));
  const manager = new ParallelFeatureBranchManager({
    repo,
    state,
    worktreeRoot: path.join(root, "wt"),
  });
  return {
    root,
    repo,
    state,
    manager,
    close() {
      manager.close();
      state.close();
    },
  };
}
