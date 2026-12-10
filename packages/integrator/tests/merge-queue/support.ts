import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { renderFeatureJourneyScript } from "@ef-harness/planner";
import { INTEGRATION_REF } from "../../src/merge-queue/constants.js";
import { SimulatedCrash } from "../../src/merge-queue/errors.js";
import { commitMessage, commitParents, gitOk, revParse, runGit } from "../../src/merge-queue/git.js";
import { ProjectMergeQueue, type MergeQueueHooks } from "../../src/merge-queue/queue.js";
import { parseEfTrailers } from "../../src/merge-queue/trailers.js";
import type { DoneSnapshot, MergeFeatureRequest, ProjectIntegratorModel } from "../../src/merge-queue/types.js";

export const roots: string[] = [];
export const repoRef: { repo: string } = { repo: "" };


export function write(root: string, relative: string, text: string): void {
  const full = path.join(root, ...relative.split("/"));
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text, "utf8");
}

export function initRepo(repo: string): void {
  gitOk(repo, ["init", "--initial-branch=harness/integration"]);
  write(repo, "build.mjs", "console.log('build ok');\n");
  write(repo, "notes/sentinel.txt", "SENTINEL_NOT_FOR_MODEL\n");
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
    for (const [relative, text] of Object.entries(files)) write(slot, relative, text);
    gitOk(slot, ["add", "-A"]);
    gitOk(slot, ["commit", "-m", `feature ${id}`]);
  } finally {
    runGit(repo, ["worktree", "remove", "--force", slot]);
    rmSync(slot, { recursive: true, force: true });
  }
}

export function featureTree(
  id: string,
  options: {
    readonly routes?: readonly string[];
    readonly shortcuts?: readonly string[];
    readonly journey?: string;
    readonly extra?: Record<string, string>;
  } = {},
): Record<string, string> {
  const manifest = {
    id,
    routes: options.routes ?? [`/${id}`],
    shortcuts: options.shortcuts ?? [],
    middleware: [],
    checks: [`features/${id}/journey.test.mjs`],
    sealed: [{ id: `${id}-3b`, step: "3b", script: `features/${id}/sealed/step-3b.test.mjs` }],
  };
  return {
    [`features/${id}/manifest.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
    [`features/${id}/journey.test.mjs`]: options.journey ?? `console.log(${JSON.stringify(id)});\n`,
    [`features/${id}/sealed/step-3b.test.mjs`]: "console.log('sealed');\n",
    ...(options.extra ?? {}),
  };
}

export function passingSnapshot(id: string, earlier: readonly string[] = []): DoneSnapshot {
  return {
    tasks: [
      {
        id: `T-${id}`,
        state: "MERGED_TO_FEATURE",
        briefVersion: 1,
        acceptedBriefVersion: 1,
        contracts: [{ id: `C-${id}`, pin: 1, currentVersion: 1 }],
      },
    ],
    requirements: [{ id: `R-${id}`, kind: "spec_item", status: "passing" }],
    scopes: [`features/${id}/`],
    checks: [
      { id: `S-${id}`, gate: "static_audit", version: 1, status: "pass" },
      { id: `J-${id}`, gate: "feature_journey", version: 1, status: "pass" },
      { id: `B-${id}`, gate: "sealed_step_3b", version: 1, status: "pass" },
    ],
    screenBearing: false,
    openCcrIds: [],
    earlierDoneFeatureIds: [...earlier],
  };
}

export function request(id: string, snapshot: DoneSnapshot = passingSnapshot(id)): MergeFeatureRequest {
  return {
    featureId: id,
    featureRef: `refs/heads/harness/f/${id}`,
    spec: { id, title: `${id} title`, text: `${id} canonical spec`, contracts: [{ id: `contract-${id}`, text: `${id} contract` }] },
    snapshot,
    taskIds: [`T-${id}`],
    requirementIds: [`R-${id}`],
    checkIds: [`S-${id}`, `J-${id}`, `B-${id}`],
    journeyEntryPoint: `/${id}`,
    staticAuditPaths: [`features/${id}/`],
  };
}

export interface Session {
  readonly root: string;
  readonly repo: string;
  readonly queue: ProjectMergeQueue;
}

export async function withQueue(
  hooks: MergeQueueHooks | undefined,
  model: ProjectIntegratorModel | undefined,
  run: (session: Session) => Promise<void>,
  integrationWorktree = false,
): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), "ef-mq-test-"));
  roots.push(root);
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  initRepo(repo);
  let preview: string | undefined;
  if (integrationWorktree) {
    preview = path.join(root, "preview");
    gitOk(repo, ["worktree", "add", "--detach", preview, "harness/integration"]);
  }
  const queue = new ProjectMergeQueue({
    repo,
    stateFile: path.join(root, "state.db"),
    runUnsandboxed: true,
    ...(hooks ? { hooks } : {}),
    ...(model ? { model } : {}),
    ...(preview ? { integrationWorktree: preview } : {}),
  });
  try {
    await run({ root, repo, queue });
  } finally {
    queue.close();
    if (preview) runGit(repo, ["worktree", "remove", "--force", preview]);
  }
}

export function show(repo: string, spec: string): string {
  return gitOk(repo, ["show", spec]).stdout;
}

export function merges(repo: string): { sha: string; feature: string; parents: string[] }[] {
  const raw = gitOk(repo, ["log", "--merges", "--reverse", "--format=%H", "harness/integration"]).stdout;
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((sha) => ({
      sha,
      feature: parseEfTrailers(commitMessage(repo, sha))?.feature ?? "",
      parents: commitParents(repo, sha),
    }));
}

export function ancestor(repo: string, older: string, newer: string): boolean {
  return runGit(repo, ["merge-base", "--is-ancestor", older, newer]).status === 0;
}


/** Removes every repository the current test file created. Call from an afterEach hook. */
export function cleanupRoots(): void {
  while (roots.length > 0) {
    const root = roots.pop();
    if (!root) continue;
    rmSync(root, { recursive: true, force: true });
  }
}

