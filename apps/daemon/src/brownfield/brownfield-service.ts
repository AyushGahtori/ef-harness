import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { l0Scan, l1Codemap, l2Cards, opening, repoProfile, xray } from "@ef-harness/brownfield";
import { CodeIndexDb, bindKnowledgeGraph, bindNameRegistry, type ProjectStateDb } from "@ef-harness/db";
import { BASELINE_DEBT_SCAN_VERSION, readBaselineDebt, scanBaselineDebt, storeBaselineDebt } from "./baseline-debt.js";
import {
  isBaselineGreen,
  isSkipped,
  withBaselineGreen,
  type BaselineTestHealthSummary,
  type BrownfieldTestHealthPort,
} from "./baseline-test-health.js";
import { createWorkspaceGit, type WorkspaceGit } from "./workspace-git.js";
import {
  buildAndPersistXray,
  readBrownfieldXray,
  type BrownfieldXrayWithBaseline,
  type XrayBaselineState,
} from "./xray-service.js";

export const BROWNFIELD_STATE_META_KEY = "brownfield.b1.state" as const;
export const BROWNFIELD_ASSETS_META_KEY = "brownfield.assets" as const;
export const BROWNFIELD_CONVENTIONS_META_KEY = "brownfield.conventions" as const;
export const BROWNFIELD_TEST_HEALTH_META_KEY = "brownfield.test_health" as const;
export const BROWNFIELD_NAMES_META_KEY = "brownfield.names" as const;
export const BROWNFIELD_L2_ESTIMATE_META_KEY = "brownfield.l2.estimate" as const;
const STATE_SCHEMA = "brownfield-b1-state@1" as const;
const SHARED_FEATURE = "shared" as const;
const NAMES_NODE_PREFIX = "brownfield:names:" as const;
const SOURCE_FILE = /\.(tsx?|jsx?|mjs|cjs|py|go|rs|sql|json|ya?ml)$/i;
const ASSET_FILE = /\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|pdf)$/i;
const ASSET_ROOTS = ["public/", "static/", "assets/", "src/assets/", "app/assets/"];
const MAX_ASSETS = 500;

export type BrownfieldEmit = (type: string, payload: Record<string, unknown>) => void;

export interface BrownfieldAsset {
  readonly path: string;
  readonly bytes: number;
}

/** What the service remembers between opens, so the next open can do only the work that changed. */
interface BrownfieldServiceState {
  readonly schema: typeof STATE_SCHEMA;
  readonly headSha: string | null;
  readonly dirtyHash: string;
  readonly dirtyPaths: readonly string[];
  readonly indexKey: string;
  /** Baseline commit the stored debt was scanned for. */
  readonly debtBaselineCommit: string | null;
  /** Which scan rules wrote the stored debt (see `BASELINE_DEBT_SCAN_VERSION`). */
  readonly debtScanVersion?: number;
  /** Baseline commit the stored test health was measured for. */
  readonly testHealthCommit: string | null;
  readonly completedAtMs: number;
}

export interface BrownfieldL2Options {
  readonly model: l2Cards.ModelAdapterPort | null;
  readonly egress: l2Cards.L2EgressMode;
}

export interface BrownfieldServiceOptions {
  readonly projectId: string;
  readonly workspaceDir: string;
  readonly stateDb: ProjectStateDb;
  /** The per-project `code-index.db` (rebuildable, excluded from backups). */
  readonly codeIndexPath: string;
  readonly emit: BrownfieldEmit;
  readonly git?: WorkspaceGit;
  /** Test seam. Production builds a real indexer. */
  readonly indexer?: l1Codemap.WasmTreeSitterIndexer;
  /** Baseline test health. Absent means "not measured": the service says so rather than guessing. */
  readonly testHealth?: BrownfieldTestHealthPort;
  /** Defaults to no cloud egress, so a repo's code never leaves the machine unasked. */
  readonly l2?: BrownfieldL2Options;
  readonly now?: () => number;
}

export type BrownfieldRescanKind = "full" | "incremental" | "unchanged";

export interface BrownfieldServiceSummary {
  readonly rescan: BrownfieldRescanKind;
  readonly indexedFiles: number;
  readonly namesSeeded: number;
  readonly namesSkipped: number;
  readonly assets: number;
  readonly baselineDebtOpen: number | null;
  readonly testHealth: BaselineTestHealthSummary | "skipped" | "unchanged" | null;
  readonly failedSteps: readonly string[];
}

export interface FocusSelection {
  readonly request: string;
  readonly selected: readonly string[];
  readonly capped: boolean;
}

function parseState(raw: string | null): BrownfieldServiceState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<BrownfieldServiceState>;
    if (value.schema !== STATE_SCHEMA || typeof value.indexKey !== "string") return null;
    return value as BrownfieldServiceState;
  } catch {
    return null;
  }
}

/** The error's `code` property when it has a string one (for example a Node or sandbox error), else null. */
function errorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function indexKeyFor(headSha: string | null, dirtyPaths: readonly string[], dirtyHash: string): string {
  const base = headSha ?? "no-head";
  return dirtyPaths.length === 0 ? base : `${base}+${dirtyHash.slice(0, 12)}`;
}

/**
 * Brownfield B1: connects the pieces `@ef-harness/brownfield` already has (L1 code map, L2 module
 * cards, baseline test health, conventions) to one project, after the L0 scan and its repo profile
 * exist. It indexes the repo, seeds the names registry and the asset list, records the debt the repo
 * already had, measures baseline test health, and prices the L2 summaries without spending anything.
 *
 * Every step is independent: one that fails is reported and skipped, never a reason to refuse to
 * open the project. A second run on an unchanged repo does nothing; a changed one re-indexes only the
 * files that changed.
 */
export class BrownfieldService {
  private readonly git: WorkspaceGit;
  private readonly now: () => number;
  private running: Promise<BrownfieldServiceSummary | null> | null = null;
  /** Failures of this pass's steps, by step name, so the X-Ray can state why a baseline is missing. */
  private readonly stepFailures = new Map<string, { readonly code: string | null; readonly message: string }>();
  /** Why the baseline test health was skipped in this pass, when the runner said so. */
  private lastTestHealthSkip: string | null = null;

  constructor(private readonly options: BrownfieldServiceOptions) {
    this.git = options.git ?? createWorkspaceGit();
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Runs one pass. Calls made while a pass is running share that pass instead of starting another.
   * `force` is the manual "Rescan": the index is rebuilt from scratch even when nothing changed.
   */
  run(options: { readonly force?: boolean; readonly signal?: AbortSignal | undefined } = {}): Promise<BrownfieldServiceSummary | null> {
    if (this.running) return this.running;
    const pass = this.runOnce(options.force === true, options.signal).finally(() => {
      this.running = null;
    });
    this.running = pass;
    return pass;
  }

  /** Reads the latest persisted brownfield X-Ray snapshot for this project. */
  readXray(): xray.BrownfieldXraySnapshot | null {
    return readBrownfieldXray(this.options.stateDb);
  }

  /** The baseline state the X-Ray shows: measured, unchanged, skipped (with the reason), or failed (with the error). */
  private baselineState(health: BrownfieldServiceSummary["testHealth"]): XrayBaselineState {
    if (typeof health === "object" && health !== null) return { status: "measured" };
    if (health === "unchanged") return { status: "unchanged" };
    if (health === "skipped") {
      return { status: "skipped", reason: this.lastTestHealthSkip ?? "the baseline test run was skipped" };
    }
    const failure = this.stepFailures.get("test_health");
    if (failure) return { status: "failed", reason: failure.message };
    return { status: "skipped", reason: "no baseline test run was attempted (the repo has no baseline commit yet)" };
  }

  private recordXray(indexKey: string, health: BrownfieldServiceSummary["testHealth"]): BrownfieldXrayWithBaseline {
    const testHealth = typeof health === "object" && health !== null ? health : null;
    const snapshot = buildAndPersistXray({
      stateDb: this.options.stateDb,
      codeIndexPath: this.options.codeIndexPath,
      indexKey,
      testHealth,
      baseline: this.baselineState(health),
      now: this.now,
    });
    this.options.emit("brownfield.xray.updated", {
      projectId: this.options.projectId,
      areas: snapshot.summary.totalAreas,
      anomalies: snapshot.summary.totalAnomalies,
    });
    return snapshot;
  }

  /**
   * The files a request is about, chosen from the L1 index by symbol names, file rank and churn.
   * Replaces keyword guessing; an empty index yields an empty selection (the caller scopes wide).
   */
  selectFocus(request: string, options: { readonly maxFiles?: number } = {}): FocusSelection {
    const state = this.readState();
    if (!state) return { request, selected: [], capped: false };
    const codeMap = new l1Codemap.CodeIndexCodeMap(this.options.codeIndexPath);
    const churn = this.git.churnByPath(this.options.workspaceDir);
    const result = new l2Cards.RequestDrivenFocusSelector().select(request, {
      commitSha: state.indexKey,
      codeMap,
      churnByPath: churn,
      ...(options.maxFiles === undefined ? {} : { maxFiles: options.maxFiles }),
    });
    // A request that names nothing the index knows leaves every file tied at its rank: no focus.
    const informative = result.ranked.filter((row) => row.symbolHits > 0 || row.lexicalScore > 0);
    const selected = informative.length === 0 ? [] : result.selected.filter((file) => informative.some((row) => row.path === file));
    return { request, selected, capped: result.capped };
  }

  /** The focus port the opening controller takes: directories and files for one request. */
  focusPort(): opening.FocusPathsPort {
    return { focusPathsFor: (request) => this.selectFocus(request).selected };
  }

  /** Prices the L2 module cards for a request. Spends nothing and sends nothing. */
  estimateL2(request: string): l2Cards.PreSpendSummaryText {
    const state = this.readState();
    const selected = this.selectFocus(request).selected;
    const files = selected.length > 0 ? selected : this.topRanked(state, 20);
    return new l2Cards.L2PreSpendEstimator().estimate({
      repoId: this.options.projectId,
      selectedFiles: files,
      readFile: (rel) => this.readWorkspaceText(rel) ?? "",
      store: this.cardStore(),
      firstCloudEgress: !this.egressLedger().hasSentCodeFromRepo(this.options.projectId),
    });
  }

  /**
   * Builds the module cards for a request. The pre-spend gate applies: a run that needs
   * confirmation (size, cost or first cloud egress) does nothing until `confirmed` is true.
   */
  runL2(request: string, input: { readonly confirmed?: boolean } = {}): ReturnType<l2Cards.L2BrownfieldSummarizer["run"]> {
    const state = this.readState();
    if (!state) return Promise.reject(new Error("brownfield index is not built yet"));
    const l2 = this.options.l2 ?? { model: null, egress: { kind: "l0_l1_only" } as const };
    const ctx: l2Cards.L2RuntimeContext = {
      repoId: this.options.projectId,
      commitSha: state.indexKey,
      codeMap: new l1Codemap.CodeIndexCodeMap(this.options.codeIndexPath),
      l0: this.groundTruth(state.indexKey),
      store: this.cardStore(),
      model: l2.model,
      graph: this.moduleGraph(),
      egressLedger: this.egressLedger(),
      egress: l2.egress,
    };
    return new l2Cards.L2BrownfieldSummarizer().run({
      request,
      readFile: (rel) => this.readWorkspaceText(rel) ?? "",
      ctx,
      ...(input.confirmed === undefined ? {} : { confirmed: input.confirmed }),
    });
  }

  private finishCancelled(): null {
    this.options.emit("brownfield.service.cancelled", { projectId: this.options.projectId });
    return null;
  }

  private async runOnce(force: boolean, signal?: AbortSignal): Promise<BrownfieldServiceSummary | null> {
    const { stateDb, emit, projectId, workspaceDir } = this.options;
    const profile = repoProfile.readRepoProfile(stateDb);
    if (!repoProfile.isExistingRepo(profile)) return null;
    if (signal?.aborted) return this.finishCancelled();

    const gitState = this.git.readState(workspaceDir);
    const previous = force ? null : this.readState();
    const indexKey = indexKeyFor(gitState.headSha, gitState.dirtyPaths, gitState.dirtyHash);
    const failedSteps: string[] = [];
    this.stepFailures.clear();
    this.lastTestHealthSkip = null;
    emit("brownfield.service.started", { projectId, headSha: gitState.headSha, dirtyFiles: gitState.dirtyPaths.length });
    if (signal?.aborted) return this.finishCancelled();

    const indexPresent = previous !== null && this.indexHas(previous.indexKey);
    const unchanged = previous !== null && indexPresent && previous.indexKey === indexKey;
    if (unchanged) {
      emit("brownfield.rescan.skipped", { projectId, reason: "head and working tree are unchanged", indexKey });
    }

    let rescan: BrownfieldRescanKind = "unchanged";
    let indexedFiles = 0;
    let indexOk = unchanged;
    if (!unchanged) {
      const outcome = await this.step("index", failedSteps, signal, () => this.buildIndex(previous, indexPresent, gitState, indexKey, signal));
      if (signal?.aborted) return this.finishCancelled();
      if (outcome) {
        rescan = outcome.kind;
        indexedFiles = outcome.indexedFiles;
        indexOk = true;
      }
    }

    if (signal?.aborted) return this.finishCancelled();
    const names = await this.step("names", failedSteps, signal, () => this.seedNames(profile));
    if (signal?.aborted) return this.finishCancelled();
    const assets = await this.step("assets", failedSteps, signal, () => this.recordAssets());
    if (signal?.aborted) return this.finishCancelled();
    await this.step("conventions", failedSteps, signal, () => this.recordConventions());
    if (signal?.aborted) return this.finishCancelled();

    const debtOutdated = previous !== null && previous.debtScanVersion !== BASELINE_DEBT_SCAN_VERSION;
    let debtCommit = debtOutdated ? null : (previous?.debtBaselineCommit ?? null);
    let openDebt: number | null = null;
    const baselineKey = profile.baselineCommit ?? gitState.headSha;
    if (baselineKey !== null && debtCommit !== baselineKey) {
      const debt = await this.step("baseline_debt", failedSteps, signal, () => this.scanDebt(baselineKey, debtOutdated));
      if (signal?.aborted) return this.finishCancelled();
      if (debt) {
        debtCommit = baselineKey;
        openDebt = debt.open;
      }
    }
    if (openDebt === null) openDebt = this.countOpenDebt();

    let testHealthCommit = previous?.testHealthCommit ?? null;
    let health: BrownfieldServiceSummary["testHealth"] = "unchanged";
    if (profile.baselineCommit !== null && testHealthCommit !== profile.baselineCommit) {
      const measured = await this.step("test_health", failedSteps, signal, () =>
        this.measureTestHealth(profile, profile.baselineCommit as string, signal),
      );
      if (signal?.aborted) return this.finishCancelled();
      if (measured === "skipped") health = "skipped";
      else if (measured) {
        health = measured;
        testHealthCommit = profile.baselineCommit;
      } else health = null;
    }

    if (signal?.aborted) return this.finishCancelled();

    if (indexOk) {
      this.writeState({
        schema: STATE_SCHEMA,
        headSha: gitState.headSha,
        dirtyHash: gitState.dirtyHash,
        dirtyPaths: gitState.dirtyPaths,
        indexKey,
        debtBaselineCommit: debtCommit,
        debtScanVersion: BASELINE_DEBT_SCAN_VERSION,
        testHealthCommit,
        completedAtMs: this.now(),
      });
      await this.step("l2_estimate", failedSteps, signal, () => this.recordL2Estimate());
      if (signal?.aborted) return this.finishCancelled();
      await this.step("xray", failedSteps, signal, () => this.recordXray(indexKey, health));
      if (signal?.aborted) return this.finishCancelled();
    }

    const summary: BrownfieldServiceSummary = {
      rescan,
      indexedFiles,
      namesSeeded: names?.seeded ?? 0,
      namesSkipped: names?.skipped ?? 0,
      assets: assets?.length ?? 0,
      baselineDebtOpen: openDebt,
      testHealth: health,
      failedSteps,
    };
    emit("brownfield.service.completed", { projectId, ...summary, testHealth: typeof summary.testHealth === "string" || summary.testHealth === null ? summary.testHealth : "measured" });
    return summary;
  }

  /** Runs one step; a failure is reported as an event and returned as null. Cooperative aborts do not fail the step. */
  private async step<T>(
    name: string,
    failed: string[],
    signal: AbortSignal | undefined,
    work: () => T | Promise<T>,
  ): Promise<T | null> {
    if (this.options.stateDb.isClosed() || signal?.aborted) return null;
    try {
      const result = await work();
      return signal?.aborted ? null : result;
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) return null;
      failed.push(name);
      const code = errorCode(error);
      const message = errorMessage(error);
      this.stepFailures.set(name, { code, message });
      this.options.emit("brownfield.step.failed", {
        projectId: this.options.projectId,
        step: name,
        code,
        message,
      });
      return null;
    }
  }

  // ---- L1 -----------------------------------------------------------------------------------

  private async buildIndex(
    previous: BrownfieldServiceState | null,
    previousPresent: boolean,
    gitState: ReturnType<WorkspaceGit["readState"]>,
    indexKey: string,
    signal?: AbortSignal,
  ): Promise<{ kind: "full" | "incremental"; indexedFiles: number } | null> {
    const { emit, projectId, workspaceDir, codeIndexPath } = this.options;
    // Opens (and upgrades) the project's code-index.db once, so module cards share it later.
    CodeIndexDb.open({ filePath: codeIndexPath }).close();
    const indexer = this.options.indexer ?? new l1Codemap.WasmTreeSitterIndexer();
    // The indexer pauses at its next batch boundary when the governor reports RED; an aborted pass reports RED.
    const governor: l1Codemap.GovernorPort = {
      readSignal: () => ({ level: signal?.aborted ? "RED" : "GREEN" }),
    };
    // Keeps the index the stored state still points to (when it is on disk) and removes this pass's partial rows. The
    // indexer's handles close first so the prune never runs against an open code-index.db.
    const discardPartialIndex = (): null => {
      indexer.closeAll();
      this.pruneIndex(previous !== null && previousPresent ? previous.indexKey : "");
      return null;
    };
    emit("brownfield.index.started", { projectId, indexKey });
    try {
      let changed: string[] | null = null;
      if (previous !== null && previousPresent && previous.headSha !== null && gitState.headSha !== null) {
        const committed =
          previous.headSha === gitState.headSha ? [] : this.git.changedBetween(workspaceDir, previous.headSha, gitState.headSha);
        if (committed !== null) {
          changed = [...new Set([...committed, ...previous.dirtyPaths, ...gitState.dirtyPaths])];
        }
      }
      if (changed === null || previous === null) {
        const result = await indexer.index({ repoRoot: workspaceDir, commitSha: indexKey, dbPath: codeIndexPath, governor });
        if (signal?.aborted) return discardPartialIndex();
        this.pruneIndex(indexKey);
        emit("brownfield.index.completed", { projectId, indexKey, mode: "full", indexedFiles: result.indexedFiles, skippedFiles: result.skippedFiles });
        return { kind: "full", indexedFiles: result.indexedFiles };
      }

      const present = changed.filter((rel) => SOURCE_FILE.test(rel) && fs.existsSync(path.join(workspaceDir, rel)));
      const deleted = changed.filter((rel) => SOURCE_FILE.test(rel) && !fs.existsSync(path.join(workspaceDir, rel)));
      const db = new l1Codemap.CodeIndexDatabase(codeIndexPath);
      try {
        db.cloneCommit(previous.indexKey, indexKey);
        for (const rel of deleted) db.removeCommitFile(indexKey, rel);
      } finally {
        db.close();
      }
      if (signal?.aborted) return discardPartialIndex();
      let indexed = 0;
      if (present.length > 0) {
        const result = await indexer.index({
          repoRoot: workspaceDir,
          commitSha: indexKey,
          dbPath: codeIndexPath,
          changedOnly: present,
          governor,
        });
        indexed = result.indexedFiles;
      }
      if (signal?.aborted) return discardPartialIndex();
      this.pruneIndex(indexKey);
      emit("brownfield.index.completed", {
        projectId,
        indexKey,
        mode: "incremental",
        changedFiles: present.length,
        removedFiles: deleted.length,
        indexedFiles: indexed,
      });
      return { kind: "incremental", indexedFiles: indexed };
    } finally {
      indexer.closeAll();
    }
  }

  private pruneIndex(keep: string): void {
    const db = new l1Codemap.CodeIndexDatabase(this.options.codeIndexPath);
    try {
      db.pruneCommitsExcept([keep]);
    } finally {
      db.close();
    }
  }

  private indexHas(indexKey: string): boolean {
    if (!fs.existsSync(this.options.codeIndexPath)) return false;
    const db = new l1Codemap.CodeIndexDatabase(this.options.codeIndexPath);
    try {
      return db.hasCommit(indexKey);
    } finally {
      db.close();
    }
  }

  private topRanked(state: BrownfieldServiceState | null, limit: number): readonly string[] {
    if (!state) return [];
    const db = new l1Codemap.CodeIndexDatabase(this.options.codeIndexPath);
    try {
      return db.readFileRanks(state.indexKey).slice(0, limit).map((row) => row.path);
    } finally {
      db.close();
    }
  }

  // ---- names registry and assets ------------------------------------------------------------

  /**
   * Registers every name the repo owns today (routes, tables, env vars) under the `shared` feature,
   * so a new feature that claims one fails the registry check instead of colliding in production.
   * The names come from a fresh L0 observation (cached by HEAD and dirty state), not from the stored
   * profile, so a route added or removed after the first open is followed. The stored profile stays
   * pinned to the baseline: a running plan never has its "today" layer changed under it, and the
   * difference is reported as `brownfield.today.drifted` for the next wave boundary to reconcile.
   * One node per name kind; if a kind will not register as a block (a route the registry reads as
   * shadowing another, say), its names are tried one by one and the rest still land. Names that no
   * longer exist are retired.
   */
  private seedNames(profile: repoProfile.RepoProfile): { seeded: number; skipped: number } {
    const { emit, projectId, stateDb } = this.options;
    const observed = this.observeNames();
    const registry = bindNameRegistry(stateDb);
    const namesHash = createHash("sha256")
      .update(observed.names.map((name) => `${name.kind}\u0000${name.value}`).sort().join("\n"))
      .update(`\n${String(profile.baselineCommit)}`)
      .digest("hex");
    const previousSeed = this.readSeedRecord();
    if (previousSeed?.hash === namesHash && this.activeNameNodes().length > 0) {
      return { seeded: previousSeed.seeded, skipped: previousSeed.skipped };
    }
    // Release every name this service registered before, then register today's set. Republishing
    // an id reactivates it, so a name that is still there keeps its node.
    for (const id of this.activeNameNodes()) registry.retireNode(id);
    const byKind = new Map<string, string[]>();
    for (const name of observed.names) {
      const values = byKind.get(name.kind) ?? [];
      values.push(name.value);
      byKind.set(name.kind, values);
    }
    const published = new Set<string>();
    let seeded = 0;
    let skipped = 0;
    const skippedNames: string[] = [];
    for (const [kind, values] of byKind) {
      const id = `${NAMES_NODE_PREFIX}${kind}`;
      const fields = { basis: "observed", baselineCommit: profile.baselineCommit };
      try {
        registry.publishNode({
          id,
          nodeKind: "arch_node",
          title: `Existing ${kind} names`,
          feature: SHARED_FEATURE,
          text: `Names of kind ${kind} that already existed in the repository.`,
          fields,
          names: values.map((value) => ({ kind, value })),
        });
        published.add(id);
        seeded += values.length;
        continue;
      } catch {
        // Fall through: register the names one at a time.
      }
      values.forEach((value) => {
        const single = `${id}:${createHash("sha256").update(value).digest("hex").slice(0, 12)}`;
        try {
          registry.publishNode({
            id: single,
            nodeKind: "arch_node",
            title: `Existing ${kind} ${value}`,
            feature: SHARED_FEATURE,
            fields,
            names: [{ kind, value }],
          });
          published.add(single);
          seeded += 1;
        } catch {
          skipped += 1;
          skippedNames.push(`${kind} ${value}`);
        }
      });
    }
    const pinned = new Set(profile.observedNames.map((name) => `${name.kind}\u0000${name.value}`));
    const current = new Set(observed.names.map((name) => `${name.kind}\u0000${name.value}`));
    const added = [...current].filter((key) => !pinned.has(key)).map((key) => key.replace("\u0000", " "));
    const removed = [...pinned].filter((key) => !current.has(key)).map((key) => key.replace("\u0000", " "));
    if (added.length > 0 || removed.length > 0) {
      emit("brownfield.today.drifted", {
        projectId,
        added: added.slice(0, 50),
        removed: removed.slice(0, 50),
        addedCount: added.length,
        removedCount: removed.length,
      });
    }
    stateDb.setMeta(BROWNFIELD_NAMES_META_KEY, JSON.stringify({ hash: namesHash, seeded, skipped }));
    emit("brownfield.names.seeded", { projectId, seeded, skipped, skippedNames: skippedNames.slice(0, 20) });
    return { seeded, skipped };
  }

  private activeNameNodes(): string[] {
    return (
      this.options.stateDb.writer.all("SELECT id FROM nodes WHERE id LIKE ? AND status = 'active'", [`${NAMES_NODE_PREFIX}%`]) as Array<{
        id: string;
      }>
    ).map((row) => row.id);
  }

  private readSeedRecord(): { hash: string; seeded: number; skipped: number } | null {
    const raw = this.options.stateDb.getMeta(BROWNFIELD_NAMES_META_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as { hash: string; seeded: number; skipped: number };
    } catch {
      return null;
    }
  }

  /** What the repo holds today, from the L0 scan (cached by HEAD and dirty state). */
  private observeNames(): { names: readonly repoProfile.RepoProfile["observedNames"][number][] } {
    const { workspaceDir, stateDb } = this.options;
    const scanner = new l0Scan.BrownfieldL0RepoScanner({
      graph: { upsertObservedNode: () => undefined, listObserved: () => [] },
      meta: { get: (key) => stateDb.getMeta(key), set: (key, value) => stateDb.setMeta(key, value) },
    });
    const scan = scanner.scan({ repoRoot: workspaceDir, useCache: true });
    return { names: repoProfile.deriveRepoProfile(scan).observedNames };
  }

  /** Images, fonts and other media the repo already ships, so a worker reuses them instead of inventing new ones. */
  private recordAssets(): readonly BrownfieldAsset[] {
    const { workspaceDir, stateDb, emit, projectId } = this.options;
    const assets: BrownfieldAsset[] = [];
    for (const rel of this.git.trackedAndUntracked(workspaceDir)) {
      if (!ASSET_FILE.test(rel) || !ASSET_ROOTS.some((root) => rel.startsWith(root))) continue;
      try {
        assets.push({ path: rel, bytes: fs.statSync(path.join(workspaceDir, rel)).size });
      } catch {
        // A file listed by git but gone from disk is not an asset.
      }
      if (assets.length >= MAX_ASSETS) break;
    }
    stateDb.setMeta(BROWNFIELD_ASSETS_META_KEY, JSON.stringify(assets));
    emit("brownfield.assets.recorded", { projectId, count: assets.length });
    return assets;
  }

  readAssets(): readonly BrownfieldAsset[] {
    const raw = this.options.stateDb.getMeta(BROWNFIELD_ASSETS_META_KEY);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as BrownfieldAsset[];
    } catch {
      return [];
    }
  }

  // ---- conventions ---------------------------------------------------------------------------

  private recordConventions(): void {
    const { workspaceDir, stateDb, emit, projectId } = this.options;
    const scanner = new l0Scan.BrownfieldL0RepoScanner({
      graph: { upsertObservedNode: () => undefined, listObserved: () => [] },
      meta: { get: (key) => stateDb.getMeta(key), set: (key, value) => stateDb.setMeta(key, value) },
    });
    const snapshot = opening.adaptL0Scanner(scanner).scanSummary(workspaceDir);
    const tracked = this.git.trackedAndUntracked(workspaceDir);
    const extractor = new opening.ExistingConventionsExtractor({
      files: {
        readText: (rel) => this.readWorkspaceText(rel),
        listPathsMatching: (prefix) => tracked.filter((rel) => rel.startsWith(prefix) || rel.includes(`/${prefix}`)),
      },
      git: { recentCommitSubjects: (limit) => this.git.recentSubjects(workspaceDir, limit) },
    });
    const card = extractor.extract(snapshot);
    stateDb.setMeta(BROWNFIELD_CONVENTIONS_META_KEY, card.markdown);
    emit("brownfield.conventions.captured", { projectId, estimatedTokens: card.estimatedTokens });
  }

  readConventions(): string | null {
    return this.options.stateDb.getMeta(BROWNFIELD_CONVENTIONS_META_KEY);
  }

  // ---- baseline debt -------------------------------------------------------------------------

  private scanDebt(baselineCommit: string, supersedeOpen: boolean): { open: number; filesScanned: number } {
    const { workspaceDir, stateDb, emit, projectId } = this.options;
    emit("brownfield.debt.started", { projectId, baselineCommit });
    const scan = scanBaselineDebt({
      root: workspaceDir,
      baselineCommit,
      candidatePaths: this.git.trackedAndUntracked(workspaceDir),
    });
    storeBaselineDebt(stateDb, scan.rows, { supersedeOpen });
    const open = this.countOpenDebt();
    const byRule: Record<string, number> = {};
    for (const row of scan.rows) byRule[row.ruleId] = (byRule[row.ruleId] ?? 0) + 1;
    emit("brownfield.debt.recorded", { projectId, baselineCommit, filesScanned: scan.filesScanned, open, byRule });
    return { open, filesScanned: scan.filesScanned };
  }

  private countOpenDebt(): number {
    return readBaselineDebt(this.options.stateDb).filter((row) => row.status === "open").length;
  }

  // ---- baseline test health ------------------------------------------------------------------

  private async measureTestHealth(
    profile: repoProfile.RepoProfile,
    baselineCommit: string,
    signal?: AbortSignal,
  ): Promise<BaselineTestHealthSummary | "skipped" | null> {
    const { testHealth, emit, projectId, workspaceDir, stateDb } = this.options;
    if (!testHealth) {
      this.lastTestHealthSkip = "no baseline test runner is configured for this project";
      emit("brownfield.test_health.skipped", { projectId, reason: "no baseline test runner is configured for this project" });
      return "skipped";
    }
    emit("brownfield.test_health.started", { projectId, baselineCommit });
    const summary = await testHealth.run({ repoRoot: workspaceDir, baselineCommit, ...(signal ? { signal } : {}) });
    if (signal?.aborted) return null;
    if (isSkipped(summary)) {
      this.lastTestHealthSkip = summary.skipped;
      emit("brownfield.test_health.skipped", { projectId, reason: summary.skipped });
      return "skipped";
    }
    stateDb.setMeta(BROWNFIELD_TEST_HEALTH_META_KEY, JSON.stringify(summary));
    repoProfile.writeRepoProfile(stateDb, withBaselineGreen(profile, isBaselineGreen(summary)));
    emit("brownfield.test_health.completed", {
      projectId,
      baselineCommit,
      buildBlocked: summary.buildBlocked,
      passing: summary.passingCount,
      knownFailing: summary.knownFailingCount,
      flaky: summary.baselineFlakyCount,
      characterizationSuggested: summary.characterizationSuggested,
      fromCache: summary.fromCache,
    });
    return summary;
  }

  // ---- L2 ------------------------------------------------------------------------------------

  /** Prices the cards for the most central files. Sends nothing: the gate decides later, per request. */
  private recordL2Estimate(): void {
    const estimate = this.estimateL2("");
    const { breakdown } = estimate;
    this.options.stateDb.setMeta(
      BROWNFIELD_L2_ESTIMATE_META_KEY,
      JSON.stringify({ headline: estimate.headline, breakdown }),
    );
    this.options.emit("brownfield.l2.estimated", {
      projectId: this.options.projectId,
      uncachedFiles: breakdown.uncachedFiles.length,
      cachedFiles: breakdown.cachedFiles.length,
      uncachedInputTokens: breakdown.uncachedInputTokens,
      estimatedMicroUsd: breakdown.estimatedMicroUsd,
      requiresConfirmation: breakdown.requiresConfirmation,
      reasons: breakdown.reasons,
    });
  }

  private cardStore(): l2Cards.ModuleCardStorePort {
    return new l2Cards.SqliteModuleCardStore(this.options.codeIndexPath);
  }

  private egressLedger(): l2Cards.RepoCloudEgressLedgerPort {
    const key = (repoId: string): string => `brownfield.egress.${repoId}`;
    const { stateDb } = this.options;
    return {
      hasSentCodeFromRepo: (repoId) => stateDb.getMeta(key(repoId)) === "sent",
      markSentCodeFromRepo: (repoId) => stateDb.setMeta(key(repoId), "sent"),
    };
  }

  private groundTruth(commitSha: string): l2Cards.L0GroundTruthPort {
    const { workspaceDir } = this.options;
    const tracked = this.git.trackedAndUntracked(workspaceDir);
    const churn = this.git.churnByPath(workspaceDir);
    const scripts = new Set<string>();
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(workspaceDir, "package.json"), "utf8")) as { scripts?: Record<string, string> };
      for (const name of Object.keys(pkg.scripts ?? {})) scripts.add(name);
    } catch {
      // No package.json: no scripts to cite.
    }
    return {
      commitSha,
      existingPaths: () => new Set(tracked),
      npmScripts: () => scripts,
      churnByPath: () => churn,
      docLastModifiedMs: (rel) => this.mtime(rel),
      codeLastModifiedMs: (rel) => this.mtime(rel),
    };
  }

  /** Writes each module card into the knowledge graph as an observed `component`. */
  private moduleGraph(): l2Cards.ObservedModuleGraphPort {
    const { stateDb } = this.options;
    return {
      upsertBrownfieldModule: ({ filePath, fileRank, card }) => {
        const id = `brownfield:module:${createHash("sha256").update(filePath).digest("hex").slice(0, 16)}`;
        const graph = bindKnowledgeGraph(stateDb);
        try {
          const fields = {
            basis: "observed",
            brownfieldLayer: "today",
            path: filePath,
            fileRank,
            keyExports: card.key_exports.map((entry) => entry.name),
            confidence: card.confidence,
          };
          const existing = graph.getNode(id);
          graph.commitChangeSet({
            origin: "research",
            author: "brownfield",
            summary: `${existing ? "refresh" : "observe"} ${filePath}`,
            nodes: [
              existing
                ? { op: "update", id, class: "clarifying", title: card.module, text: card.purpose, fields }
                : { op: "create", id, kind: "component", title: card.module, text: card.purpose, status: "active", fields },
            ],
          });
        } finally {
          graph.close();
        }
        return id;
      },
    };
  }

  // ---- shared helpers ------------------------------------------------------------------------

  private readState(): BrownfieldServiceState | null {
    return parseState(this.options.stateDb.getMeta(BROWNFIELD_STATE_META_KEY));
  }

  private writeState(state: BrownfieldServiceState): void {
    this.options.stateDb.setMeta(BROWNFIELD_STATE_META_KEY, JSON.stringify(state));
  }

  private readWorkspaceText(rel: string): string | null {
    try {
      return fs.readFileSync(path.join(this.options.workspaceDir, rel), "utf8");
    } catch {
      return null;
    }
  }

  private mtime(rel: string): number | null {
    try {
      return fs.statSync(path.join(this.options.workspaceDir, rel)).mtimeMs;
    } catch {
      return null;
    }
  }
}
