import fs from "node:fs";
import path from "node:path";
import { inventoryDocs } from "./docs-inventory.js";
import {
  createMinGitRepoInspector,
  type MinGitRepoInspectorPort,
} from "./git-exec.js";
import { GitChurnHotspotAnalyzer } from "./git-churn-hotspot-analyzer.js";
import { MonorepoWorkspacePicker } from "./monorepo-workspace-picker.js";
import {
  InMemoryKnowledgeGraphRepo,
  InMemoryStateMetaStore,
  type KnowledgeGraphRepoPort,
  type StateMetaStore,
} from "./knowledge-graph-port.js";
import { ObservedRepoFactsPersister } from "./observed-repo-facts-persister.js";
import { SafetyScanner } from "./sensitive.js";
import { StackAndFrameworkDetector } from "./stack-and-framework-detector.js";
import { listRepoFiles } from "./tree-walker.js";
import type { L0ScanResult } from "./types.js";

export interface BrownfieldL0ScanOptions {
  readonly repoRoot: string;
  readonly git?: MinGitRepoInspectorPort;
  readonly safety?: SafetyScanner;
  readonly graph?: KnowledgeGraphRepoPort;
  readonly meta?: StateMetaStore;
  readonly useCache?: boolean;
  readonly dirtyMtimes?: readonly number[];
}

export class BrownfieldL0RepoScanner {
  private readonly git: MinGitRepoInspectorPort;
  private readonly safety: SafetyScanner;
  private readonly stack = new StackAndFrameworkDetector();
  private readonly churn: GitChurnHotspotAnalyzer;
  private readonly monorepo = new MonorepoWorkspacePicker();
  private readonly persister: ObservedRepoFactsPersister;

  constructor(deps?: {
    readonly git?: MinGitRepoInspectorPort;
    readonly safety?: SafetyScanner;
    readonly graph?: KnowledgeGraphRepoPort;
    readonly meta?: StateMetaStore;
  }) {
    this.git = deps?.git ?? createMinGitRepoInspector();
    this.safety = deps?.safety ?? new SafetyScanner();
    this.churn = new GitChurnHotspotAnalyzer(this.git);
    this.persister = new ObservedRepoFactsPersister(
      deps?.graph ?? new InMemoryKnowledgeGraphRepo(),
      deps?.meta ?? new InMemoryStateMetaStore(),
    );
  }

  /**
   * Stores a result produced by collectL0Snapshot (run off the daemon's loop): the same cache and observed-fact writes
   * scan() does at its end, so a collected pass and a direct scan leave the same state behind.
   */
  persistCollected(collected: { readonly result: L0ScanResult; readonly dirtyMtimes: readonly number[] }): void {
    const hash = this.persister.computeSnapshotHash(collected.result.headSha, collected.dirtyMtimes);
    this.persister.saveCache(hash, collected.result);
    this.persister.persistObservedFacts(collected.result);
  }

  scan(options: BrownfieldL0ScanOptions): L0ScanResult {
    const started = performance.now();
    const root = path.resolve(options.repoRoot);

    if (options.useCache !== false && options.dirtyMtimes !== undefined) {
      const rememberedHead = this.persister.rememberedHeadSha();
      if (rememberedHead) {
        const cached = this.persister.tryFastLoad(rememberedHead, options.dirtyMtimes);
        if (cached) {
          return { ...cached, durationMs: performance.now() - started, scannedAtMs: cached.scannedAtMs };
        }
      }
    }

    const isGit = this.git.isGitRepo(root);
    const headSha = isGit ? this.git.headSha(root) : null;
    const dirtyMtimes = options.dirtyMtimes ?? collectDirtyMtimes(root, isGit, this.git);
    const hash = this.persister.computeSnapshotHash(headSha, dirtyMtimes);

    if (options.useCache !== false) {
      const cached = this.persister.loadCached(hash);
      if (cached) {
        const durationMs = performance.now() - started;
        return { ...cached, durationMs, scannedAtMs: cached.scannedAtMs };
      }
    }

    const walk = listRepoFiles(root, this.git, isGit);
    for (const rel of walk.files.map((f) => f.path)) {
      if (this.safety.shouldSkipRead(rel)) {
        // defensive: tree walker already filters; keeps SafetyScanner on the path
      }
    }

    const filePaths = walk.files.map((f) => f.path);
    const stack = this.stack.detect(root, walk.files);
    const churn = this.churn.analyze(root, isGit);
    const monorepo = this.monorepo.detect(root, filePaths);
    const docs = inventoryDocs(root, walk.files, this.git, isGit);

    const result: L0ScanResult = {
      repoRoot: root,
      scannedAtMs: Date.now(),
      durationMs: performance.now() - started,
      headSha,
      files: walk.files,
      sensitiveSkipped: walk.sensitiveSkipped,
      stack,
      churn,
      monorepo,
      docs,
      basis: "observed",
    };

    this.persister.saveCache(hash, result);
    this.persister.persistObservedFacts(result);
    return result;
  }
}

export function collectDirtyMtimes(root: string, isGit: boolean, git: MinGitRepoInspectorPort): number[] {
  if (!isGit) return [];
  const mtimes: number[] = [];
  for (const rel of git.statusPaths(root)) {
    const full = path.join(root, rel);
    try {
      mtimes.push(fs.statSync(full).mtimeMs);
    } catch {
      /* ignore missing status paths */
    }
  }
  return mtimes;
}

export {
  StackAndFrameworkDetector,
  GitChurnHotspotAnalyzer,
  MonorepoWorkspacePicker,
  ObservedRepoFactsPersister,
  SafetyScanner,
  createMinGitRepoInspector,
  InMemoryKnowledgeGraphRepo,
  InMemoryStateMetaStore,
};