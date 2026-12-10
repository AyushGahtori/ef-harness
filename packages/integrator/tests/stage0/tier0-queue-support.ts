import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TIER0_RECEIPT_KIND } from "../../src/merge-queue/constants.js";
import { gitOk, runGit } from "../../src/merge-queue/git.js";
import { ProjectMergeQueue, type Stage0QueueOptions } from "../../src/merge-queue/queue.js";
import type { DoneSnapshot, MergeFeatureRequest, ProjectIntegratorModel } from "../../src/merge-queue/types.js";

// Cheap git for this file: skip the system config and any global config, and turn off automatic housekeeping and fsync.
// A missing global config file reads as empty; identity still comes from the code under test.
Object.assign(process.env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "ef-no-global-gitconfig",
  GIT_CONFIG_COUNT: "3",
  GIT_CONFIG_KEY_0: "gc.auto",
  GIT_CONFIG_VALUE_0: "0",
  GIT_CONFIG_KEY_1: "maintenance.auto",
  GIT_CONFIG_VALUE_1: "false",
  GIT_CONFIG_KEY_2: "core.fsync",
  GIT_CONFIG_VALUE_2: "none",
});

export const roots: string[] = [];

export function write(root: string, rel: string, text: string): void {
  const full = path.join(root, ...rel.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text, "utf8");
}

export const BASE_MANIFEST = `${JSON.stringify({ name: "@acme/app", version: "1.0.0", dependencies: { zod: "^3.0.0" } }, null, 2)}\n`;

export function initRepo(repo: string): void {
  gitOk(repo, ["init", "--initial-branch=harness/integration"]);
  write(repo, "build.mjs", "console.log('build ok');\n");
  write(repo, "packages/app/package.json", BASE_MANIFEST);
  write(repo, "packages/app/src/index.ts", 'export { core } from "./core.js";\n');
  write(repo, "packages/app/src/core.ts", "export const core = 1;\n");
  gitOk(repo, ["add", "-A"]);
  gitOk(repo, ["commit", "-m", "base"]);
  gitOk(repo, ["checkout", "--detach"]);
}

export function addFeature(repo: string, id: string, files: Record<string, string>): void {
  const branch = `harness/f/${id}`;
  gitOk(repo, ["branch", branch, "harness/integration"]);
  const slot = mkdtempSync(path.join(tmpdir(), "ef-feature-"));
  try {
    gitOk(repo, ["worktree", "add", slot, branch]);
    for (const [rel, text] of Object.entries(files)) write(slot, rel, text);
    gitOk(slot, ["add", "-A"]);
    gitOk(slot, ["commit", "-m", `feature ${id}`]);
  } finally {
    runGit(repo, ["worktree", "remove", "--force", slot]);
    rmSync(slot, { recursive: true, force: true });
  }
}

export function featureTree(id: string, extra: Record<string, string>): Record<string, string> {
  const manifest = {
    id,
    routes: [`/${id}`],
    shortcuts: [],
    middleware: [],
    checks: [`features/${id}/journey.test.mjs`],
    sealed: [{ id: `${id}-3b`, step: "3b", script: `features/${id}/sealed/step-3b.test.mjs` }],
  };
  return {
    [`features/${id}/manifest.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
    [`features/${id}/journey.test.mjs`]: `console.log(${JSON.stringify(id)});\n`,
    [`features/${id}/sealed/step-3b.test.mjs`]: "console.log('sealed');\n",
    ...extra,
  };
}

export function snapshot(id: string): DoneSnapshot {
  return {
    tasks: [{ id: `T-${id}`, state: "MERGED_TO_FEATURE", briefVersion: 1, acceptedBriefVersion: 1, contracts: [{ id: `C-${id}`, pin: 1, currentVersion: 1 }] }],
    requirements: [{ id: `R-${id}`, kind: "spec_item", status: "passing" }],
    scopes: [`features/${id}/`],
    checks: [
      { id: `S-${id}`, gate: "static_audit", version: 1, status: "pass" },
      { id: `J-${id}`, gate: "feature_journey", version: 1, status: "pass" },
      { id: `B-${id}`, gate: "sealed_step_3b", version: 1, status: "pass" },
    ],
    screenBearing: false,
    openCcrIds: [],
    earlierDoneFeatureIds: [],
  };
}

export function request(id: string): MergeFeatureRequest {
  return {
    featureId: id,
    featureRef: `refs/heads/harness/f/${id}`,
    spec: { id, title: `${id} title`, text: `${id} spec`, contracts: [] },
    snapshot: snapshot(id),
    taskIds: [`T-${id}`],
    requirementIds: [`R-${id}`],
    checkIds: [`S-${id}`, `J-${id}`, `B-${id}`],
    journeyEntryPoint: `/${id}`,
    staticAuditPaths: [`features/${id}/`],
  };
}

export function sidecar(taskId: string, fromFile: string, symbol: string, dep?: [string, string]): string {
  return JSON.stringify({
    schemaVersion: "ef-sidecar@1",
    taskId,
    packageRoot: "packages/app",
    barrelExports: [{ fromFile, symbols: [symbol] }],
    dependencyRequests: dep ? [{ name: dep[0], requestedRange: dep[1], scope: "dependencies" }] : [],
    routeOrRpcRegistrations: [],
    runtimeAssetGlobs: [],
  });
}

export async function withQueue(
  stage0: Stage0QueueOptions | undefined,
  run: (ctx: { repo: string; queue: ProjectMergeQueue; calls: () => number }) => Promise<void>,
): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), "ef-tier0-"));
  roots.push(root);
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  initRepo(repo);
  let calls = 0;
  const model: ProjectIntegratorModel = () => {
    calls += 1;
    return { output: { blocked: true, reason: "the Tier-0 path must not call the integrator model" } };
  };
  const queue = new ProjectMergeQueue({
    repo,
    stateFile: path.join(root, "state.db"),
    model,
    ...(stage0 ? { stage0 } : {}),
  });
  try {
    await run({ repo, queue, calls: () => calls });
  } finally {
    queue.close();
  }
}

export function show(repo: string, spec: string): string {
  return gitOk(repo, ["show", spec]).stdout;
}


/** Removes every temporary directory this file created. */
export function cleanupRoots(): void {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

