/** BuildCoordinator: the completion audit (final audit layers A, B and C). */

import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import { runCommandAsync } from "../bootstrap/exec-file-async.js";
import fs from "node:fs";
import path from "node:path";
import { createCompletenessGateRunner } from "@ef-harness/completeness-gate";
import { brownfieldGateInput } from "../brownfield/brownfield-gate-input.js";
import type { ProjectStateDb } from "@ef-harness/db";
import {
  CompletionWaveController,
  DeterministicRepoAuditor,
  FinalAuditStore,
  InMemoryBudgetLedger,
  LiveRouteCrawler,
  ShardedFinalProjectAuditor,
  bindCompletenessGateStaticAudit,
  combineLayerA,
  type BudgetLedgerPort,
  type CanonicalCatalog,
  type CheckRunnerPort,
  type ConfirmedFinding,
  type FinalProjectAuditorModel,
  type LayerAReport,
  type RepoFile,
  type RepoSnapshot,
  type RequirementRef,
  type ShardInputs,
  type ShardRun,
  type ShardSlice,
} from "@ef-harness/integrator";
import { GitWorkspace } from "@ef-harness/planner";
import { LocalBudgetLedger } from "@ef-harness/providers";
import { isUiProjectKind } from "@ef-harness/shared-contracts";
import { ModelGatewayError } from "../models/model-gateway.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { typeErrors } from "./project-setup.js";
import { commandIn } from "./build-coordinator-verify.js";
import type { BuildCoordinator, BuildRunOptions, FinalAuditSummary } from "./build-coordinator.js";
import { randomHex, sqlAll, toProjectKind } from "./build-coordinator-support.js";

/**
 * Runs the post-build completion audit against an immutable checkout of `harness/integration`:
 * Layer A deterministic checks, Layer B live route crawl (for UI projects with boot/browser ports),
 * and Layer C sharded LLM audit via `ShardedFinalProjectAuditor`, persisting all results to `FinalAuditStore`.
 */
export async function completionAudit(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  git: GitWorkspace,
  integrationCommits: Readonly<Record<string, string>>,
  rawProjectKind: string | null,
  options: BuildRunOptions,
): Promise<FinalAuditSummary> {
  const integrationSha =
    Object.values(integrationCommits).at(-1) ??
    (await self.gitRevParse(runtime.workspaceDir, "harness/integration"));
  if (!integrationSha) {
    return {
      ran: false,
      runId: null,
      reason: "completion wave did not run: no integration commit on harness/integration",
    };
  }

  const slotPath = await git.checkout(integrationSha, `final-audit-${randomHex(4)}`);
  self.syncKnowledgeGraphLastRev(runtime.stateDb);
  const store = FinalAuditStore.fromState(runtime.stateDb);
  const controller = new CompletionWaveController({ stateDb: runtime.stateDb, store });
  try {
    const runId = store.beginRun(runtime.projectId);
    const snapshot = await self.readCheckoutSnapshot(slotPath);
    const catalog = self.readCanonicalCatalog(runtime.stateDb);
    const shardInputs = await self.buildShardInputs(runtime.stateDb, slotPath, integrationSha, snapshot);

    const layerA = await self.runLayerAAudit(runtime, store, runId, slotPath, snapshot);
    const layerBResult = await self.runLayerBAudit(store, runId, rawProjectKind, options);
    const layerCResult = await self.runLayerCAudit(
      runtime,
      store,
      runId,
      snapshot,
      catalog,
      shardInputs,
      layerA,
    );

    store.completeRun(runId, 0);

    const allFindings: ConfirmedFinding[] = [
      ...layerA.findings,
      ...layerBResult.findings,
      ...layerCResult.findings,
    ];
    const blocking = allFindings.filter(
      (finding) =>
        !finding.advisory && (finding.severity === "critical" || finding.severity === "high"),
    );

    return {
      ran: true,
      runId,
      passed: blocking.length === 0 && layerA.passed,
      blockingFindingCount: blocking.length,
      ...(blocking.length > 0
        ? {
            blockingFindings: blocking.map((item) => ({
              id: item.id,
              severity: item.severity,
              filePath: item.filePath,
              detail: item.detail,
            })),
          }
        : {}),
      layerA: { passed: layerA.passed, findingCount: layerA.findings.length },
      layerB: layerBResult.summary,
      layerC: layerCResult.summary,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ran: false,
      runId: null,
      reason: `completion wave failed: ${message}`,
    };
  } finally {
    controller.close();
    store.close();
    git.removeSlot(slotPath);
  }
}

export function syncKnowledgeGraphLastRev(self: BuildCoordinator, db: ProjectStateDb): void {
  const maxRow = db.writer
    .prepare("SELECT COALESCE(MAX(rev), 0) AS max_rev FROM change_sets")
    .get([]) as { max_rev?: unknown } | undefined;
  const maxRev = Number(maxRow?.max_rev ?? 0);
  const metaRow = db.writer.prepare("SELECT value FROM meta WHERE key = 'last_rev'").get([]) as
    { value?: unknown } | undefined;
  const currentLastRev = Number(metaRow?.value ?? 0);
  if (maxRev > currentLastRev) {
    db.writer
      .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('last_rev', ?)")
      .run([String(maxRev)]);
  }
}

export async function gitRevParse(self: BuildCoordinator, cwd: string, ref: string): Promise<string | null> {
  const res = await runCommandAsync("git", ["-C", cwd, "rev-parse", "--verify", ref]);
  if (res.status !== 0) return null;
  const sha = res.stdout.trim();
  return sha.length > 0 ? sha : null;
}

/** The first root commit reachable from `sha`, or null when git fails or times out (same shape as a failed rev-parse). */
async function firstRootCommit(slotPath: string, sha: string): Promise<string | null> {
  const root = await runCommandAsync("git", ["-C", slotPath, "rev-list", "--max-parents=0", sha]);
  return root.status === 0 ? (root.stdout.trim().split(/\r?\n/)[0] ?? null) : null;
}

export async function readCheckoutSnapshot(self: BuildCoordinator, slotPath: string): Promise<RepoSnapshot> {
  const listed = await runCommandAsync("git", ["-C", slotPath, "ls-files", "-z"]);
  const relPaths: string[] = [];
  if (listed.status === 0 && listed.stdout) {
    for (const raw of listed.stdout.split("\0")) {
      if (raw.length > 0) relPaths.push(raw.replaceAll("\\", "/"));
    }
  }
  const files: RepoFile[] = [];
  for (const relPath of relPaths) {
    const absPath = path.join(slotPath, relPath);
    if (!fs.existsSync(absPath)) continue;
    const stat = fs.statSync(absPath);
    if (!stat.isFile() || stat.size > 512 * 1024) continue;
    files.push({ path: relPath, content: fs.readFileSync(absPath, "utf8") });
  }
  const entryFile =
    files.find((file) => file.path === "src/index.ts")?.path ?? files[0]?.path ?? "src/index.ts";
  return { files, entryFile };
}

export function readCanonicalCatalog(self: BuildCoordinator, db: ProjectStateDb): CanonicalCatalog {
  const reqRows = sqlAll(
    db,
    `SELECT id FROM nodes WHERE kind IN ('requirement','spec_item') AND status = 'active'`,
  ) as Array<{
    id?: unknown;
  }>;
  const ruleRows = sqlAll(
    db,
    `SELECT id FROM nodes WHERE kind = 'rule' AND status = 'active'`,
  ) as Array<{
    id?: unknown;
  }>;
  const checkNodeRows = sqlAll(
    db,
    `SELECT id FROM nodes WHERE kind IN ('check','contract','acceptance_check') AND status = 'active'`,
  ) as Array<{ id?: unknown }>;
  const checkResultRows = sqlAll(db, `SELECT DISTINCT check_id FROM check_results`) as Array<{
    check_id?: unknown;
  }>;
  const acceptanceRows = (() => {
    try {
      return sqlAll(db, `SELECT DISTINCT check_id FROM acceptance_checks`) as Array<{
        check_id?: unknown;
      }>;
    } catch {
      return [];
    }
  })();

  const requirementIds = reqRows
    .map((row) => row.id)
    .filter((id): id is string => typeof id === "string");
  const ruleIds = ruleRows
    .map((row) => row.id)
    .filter((id): id is string => typeof id === "string");
  const checkIds = Array.from(
    new Set([
      ...checkNodeRows.map((row) => row.id).filter((id): id is string => typeof id === "string"),
      ...checkResultRows
        .map((row) => row.check_id)
        .filter((id): id is string => typeof id === "string"),
      ...acceptanceRows
        .map((row) => row.check_id)
        .filter((id): id is string => typeof id === "string"),
    ]),
  );
  return { requirementIds, ruleIds, checkIds };
}

export async function buildShardInputs(
  self: BuildCoordinator,
  db: ProjectStateDb,
  slotPath: string,
  integrationSha: string,
  snapshot: RepoSnapshot,
): Promise<ShardInputs> {
  const featureRows = sqlAll(
    db,
    `SELECT id, title FROM nodes WHERE kind = 'feature' AND status = 'active' ORDER BY id ASC`,
  ) as Array<{ id?: unknown; title?: unknown }>;
  const reqRows = sqlAll(
    db,
    `SELECT id, title, text, fields FROM nodes WHERE kind IN ('requirement','spec_item') AND status = 'active' ORDER BY id ASC`,
  ) as Array<{ id?: unknown; title?: unknown; text?: unknown; fields?: unknown }>;
  const ruleRows = sqlAll(
    db,
    `SELECT id, title, text FROM nodes WHERE kind = 'rule' AND status = 'active' ORDER BY id ASC`,
  ) as Array<{ id?: unknown; title?: unknown; text?: unknown }>;

  const baseSha =
    (await self.gitRevParse(slotPath, `${integrationSha}~1`)) ??
    (await firstRootCommit(slotPath, integrationSha));

  const tasks = self.loadWaveTasks(db);
  const reqsByFeature = new Map<string, RequirementRef[]>();
  for (const row of reqRows) {
    if (typeof row.id !== "string") continue;
    const fields = self.parseJsonValue<Record<string, unknown>>(row.fields, {});
    const featureId = typeof fields.feature === "string" ? fields.feature : "";
    const text =
      (typeof fields.text === "string" && fields.text.trim()) ||
      (typeof row.text === "string" && row.text.trim()) ||
      (typeof row.title === "string" ? row.title : row.id);
    const list = reqsByFeature.get(featureId) ?? [];
    list.push({ id: row.id, text });
    reqsByFeature.set(featureId, list);
  }

  const features: ShardSlice[] = [];
  for (const row of featureRows) {
    if (typeof row.id !== "string") continue;
    const featureId = row.id;
    const featureTasks = tasks.filter((task) => task.featureId === featureId);
    const scopes = new Set(featureTasks.flatMap((task) => task.writeScope));
    const featureFiles =
      scopes.size > 0 ? snapshot.files.filter((file) => scopes.has(file.path)) : snapshot.files;
    const reqIdsFromTasks = new Set(featureTasks.flatMap((task) => task.implementsRequirementIds));
    const directReqs = reqsByFeature.get(featureId) ?? [];
    const seenReq = new Set(directReqs.map((r) => r.id));
    const requirements = [...directReqs];
    for (const reqRow of reqRows) {
      if (
        typeof reqRow.id === "string" &&
        reqIdsFromTasks.has(reqRow.id) &&
        !seenReq.has(reqRow.id)
      ) {
        seenReq.add(reqRow.id);
        const fields = self.parseJsonValue<Record<string, unknown>>(reqRow.fields, {});
        const text =
          (typeof fields.text === "string" && fields.text.trim()) ||
          (typeof reqRow.title === "string" ? reqRow.title : reqRow.id);
        requirements.push({ id: reqRow.id, text });
      }
    }
    const diffPaths = featureFiles.map((file) => file.path);
    const diff = baseSha ? await self.gitDiffForPaths(slotPath, baseSha, integrationSha, diffPaths) : "";
    features.push({
      id: featureId,
      requirements,
      files: featureFiles.length > 0 ? featureFiles : snapshot.files,
      diff,
    });
  }

  const rules: ShardSlice[] = [];
  for (const row of ruleRows) {
    if (typeof row.id !== "string") continue;
    const text =
      (typeof row.text === "string" && row.text.trim()) ||
      (typeof row.title === "string" ? row.title : row.id);
    rules.push({
      id: row.id,
      requirements: [{ id: row.id, text }],
      files: snapshot.files,
      diff: "",
      active: true,
    });
  }

  return { features, seams: [], rules };
}

export function parseJsonValue<T>(self: BuildCoordinator, raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw.trim().length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function gitDiffForPaths(
  self: BuildCoordinator,
  slotPath: string,
  baseSha: string,
  headSha: string,
  paths: readonly string[],
): Promise<string> {
  const args = ["-C", slotPath, "diff", `${baseSha}..${headSha}`];
  if (paths.length > 0) {
    args.push("--", ...paths);
  }
  const res = await runCommandAsync("git", args);
  return res.status === 0 ? res.stdout : "";
}

export async function runLayerAAudit(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  store: FinalAuditStore,
  runId: string,
  slotPath: string,
  snapshot: RepoSnapshot,
): Promise<LayerAReport> {
  const brownfield = brownfieldGateInput(runtime);
  const auditor = new DeterministicRepoAuditor({
    fixCostUnits: 1n,
    staticAudit: bindCompletenessGateStaticAudit(createCompletenessGateRunner(), {
      fixCostUnits: 1n,
      entryPoints: [snapshot.entryFile],
      ...(brownfield
        ? {
            baseline: {
              debt: brownfield.baselineDebt,
              textAtBaseline: brownfield.textAtBaseline,
              registry: brownfield.registry,
              registeredAssets: brownfield.registeredAssets,
              publicFiles: brownfield.publicFiles,
            },
          }
        : {}),
    }),
  });
  const sandbox = await self.createCheckSandbox(runtime);
  const pkgJsonPath = path.join(slotPath, "package.json");
  const pkgScripts: Record<string, string> = fs.existsSync(pkgJsonPath)
    ? (self.parseJsonValue<{ scripts?: Record<string, string> }>(
        fs.readFileSync(pkgJsonPath, "utf8"),
        {},
      ).scripts ?? {})
    : {};

  const scriptNameFor = (kind: "production_build" | "typecheck" | "lint"): string | null => {
    if (kind === "production_build") return typeof pkgScripts.build === "string" ? "build" : null;
    if (kind === "typecheck") return typeof pkgScripts.typecheck === "string" ? "typecheck" : null;
    return typeof pkgScripts.lint === "string" ? "lint" : null;
  };

  const checkRunner: CheckRunnerPort = {
    async run(kind) {
      const script = scriptNameFor(kind);
      if (!script && kind === "typecheck") {
        const errors = await typeErrors(slotPath, null, commandIn(sandbox, slotPath, `final-audit-${kind}-${randomHex(2)}`));
        return { passed: errors === "", detail: errors === "" ? "no type errors" : errors };
      }
      if (!script) {
        return { passed: true, detail: `no ${kind} script configured in package.json` };
      }
      const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
      const execResult = await sandbox.engine.executeSandboxedCommand({
        attemptId: `final-audit-${kind}-${randomHex(2)}`,
        worktreePath: slotPath,
        command: [pnpmCmd, "run", script],
        timeoutMs: 60_000,
        priority: "verifier",
      });
      return {
        passed: execResult.exitCode === 0,
        detail: execResult.stdoutSummary || `${script} exited with ${execResult.exitCode}`,
      };
    },
  };

  const checks = [
    await auditor.staticAuditCheck(snapshot),
    await auditor.secretScanCheck(snapshot),
    auditor.migrationCheck(snapshot),
    auditor.envExampleCheck(snapshot),
    await auditor.commandCheck("production_build", checkRunner),
    await auditor.commandCheck("typecheck", checkRunner),
    await auditor.commandCheck("lint", checkRunner),
  ];
  for (const check of checks) {
    store.saveCheck(runId, check);
  }
  return combineLayerA(checks);
}

export async function runLayerBAudit(
  self: BuildCoordinator,
  store: FinalAuditStore,
  runId: string,
  rawProjectKind: string | null,
  options: BuildRunOptions,
): Promise<{
  readonly summary: { readonly ran: boolean; readonly skipped: boolean; readonly reason: string };
  readonly findings: readonly ConfirmedFinding[];
}> {
  const kind = toProjectKind(rawProjectKind);
  if (!isUiProjectKind(kind)) {
    return {
      summary: { ran: false, skipped: true, reason: "non-UI project" },
      findings: [],
    };
  }
  const boot = options.finalAuditPorts?.boot;
  const browser = options.finalAuditPorts?.browser;
  if (!boot || !browser) {
    return {
      summary: {
        ran: false,
        skipped: true,
        reason: "no boot or browser port configured for Layer B",
      },
      findings: [],
    };
  }
  const crawler = new LiveRouteCrawler();
  const report = await crawler.crawl({
    kind,
    routes: options.finalAuditPorts?.routes ?? [{ path: "/" }],
    commands: [],
    operations: [],
    boot,
    browser,
    commandsExec: {
      async exec(argv) {
        void argv;
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    },
    fixCostUnits: 1n,
    onCheck: (check) => store.saveCheck(runId, check),
  });
  return {
    summary: {
      ran: true,
      skipped: false,
      reason: report.passed ? "all routes clean" : `${report.findings.length} route finding(s)`,
    },
    findings: report.findings,
  };
}

export function createFinalAuditBudgetLedgerPort(
  self: BuildCoordinator,
  localLedger: LocalBudgetLedger,
  modelId: string,
): BudgetLedgerPort {
  const delegate = new InMemoryBudgetLedger();
  const reservations = new Map<
    string,
    { readonly scopeId: string; readonly units: bigint; readonly purpose: string }
  >();
  return {
    ensureCompletionScopes: (input) => delegate.ensureCompletionScopes(input),
    getBudgetRemaining: (scopeId) => delegate.getBudgetRemaining(scopeId),
    getScopeSnapshot: (scopeKind, scopeId) => delegate.getScopeSnapshot(scopeKind, scopeId),
    reserveAcrossScopes: (input) => {
      const res = delegate.reserveAcrossScopes(input);
      if (res) {
        reservations.set(res.reservationId, {
          scopeId: input.scopeId,
          units: input.units,
          purpose: input.purpose,
        });
      }
      return res;
    },
    settleReservation: (reservationId) => {
      delegate.settleReservation(reservationId);
      const meta = reservations.get(reservationId);
      if (meta) {
        localLedger.record({
          entryId: localLedger.nextId(),
          connectionId: null,
          modelId,
          priceTableVersion: "final-audit-v1",
          pricingSource: "estimated",
          pricingStatus: "estimated",
          estimated: true,
          label: `${meta.purpose}:${meta.scopeId}`,
          costMicroUsd: meta.units,
          inputTokens: meta.units,
          outputTokens: 0n,
          cachedReadTokens: 0n,
          cacheWriteTokens: 0n,
          reasoningTokens: 0n,
        });
      }
    },
    releaseReservation: (reservationId) => {
      delegate.releaseReservation(reservationId);
      reservations.delete(reservationId);
    },
  };
}

export async function runLayerCAudit(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  store: FinalAuditStore,
  runId: string,
  snapshot: RepoSnapshot,
  catalog: CanonicalCatalog,
  shardInputs: ShardInputs,
  layerA: LayerAReport,
): Promise<{
  readonly summary: NonNullable<FinalAuditSummary["layerC"]>;
  readonly findings: readonly ConfirmedFinding[];
}> {
  const sharded = new ShardedFinalProjectAuditor();
  const plannedShards = sharded.plan(shardInputs);
  if (plannedShards.length === 0) {
    return {
      summary: {
        ran: false,
        reason: "no shards planned for Layer C audit",
        shardCount: 0,
        confirmedFindings: 0,
        discardedFindings: 0,
        llmTokens: 0,
      },
      findings: [],
    };
  }

  const localLedger = new LocalBudgetLedger();
  const modelId = self.opts.modelGateway.routingSummary().roles.discoveryStrongerReviewer;
  const budgetLedger = self.createFinalAuditBudgetLedgerPort(localLedger, modelId);
  const scopes = await budgetLedger.ensureCompletionScopes({
    projectId: runtime.projectId,
    projectLimitUnits: RUNTIME_LIMITS.finalAuditProjectLimitUnits,
  });
  const receiptSummary = layerA.checks
    .map((check) => `${check.id}=${check.passed ? "pass" : "fail"}`)
    .join("\n");
  const roleAdapter = self.opts.modelGateway.adapterForRole("discoveryStrongerReviewer");
  const auditorModel: FinalProjectAuditorModel = {
    async audit(input) {
      const isCriticalShard =
        /\b(auth|payment|stripe|money|secret|security|injection|rls|permission|tenant)\b/i.test(
          input.prompt,
        );
      const response = await roleAdapter.completeTurn({
        zone2:
          "Return strictly one valid JSON object matching the final project audit shard schema.",
        messages: [{ role: "user", text: input.prompt }],
        expectJson: true,
        allowUnparsedJson: true,
        feature: "final-audit",
        taskProfile: { kind: "final_audit", criticality: isCriticalShard ? "critical" : "high" },
      });
      if (response.parsed) return response.parsed;
      try {
        return JSON.parse(response.text) as unknown;
      } catch {
        return response.text;
      }
    },
  };

  let shardRuns: ShardRun[];
  try {
    shardRuns = await sharded.run(
      {
        projectId: runtime.projectId,
        inputs: shardInputs,
        catalog,
        files: snapshot.files,
        receiptSummary,
        model: auditorModel,
        ledger: budgetLedger,
        auditScopeId: scopes.auditScopeId,
        costPerShardUnits: RUNTIME_LIMITS.finalAuditCostPerShardUnits,
        fixCostUnits: 1n,
        onShard: (run) => {
          store.saveShard(runId, run);
        },
      },
      plannedShards,
    );
  } catch (error) {
    if (error instanceof ModelGatewayError && error.code === "no_provider_key") {
      return {
        summary: {
          ran: false,
          reason: "no model connection for Layer C sharded audit",
          shardCount: plannedShards.length,
          confirmedFindings: 0,
          discardedFindings: 0,
          llmTokens: 0,
        },
        findings: [],
      };
    }
    throw error;
  }

  const findings = shardRuns.flatMap((run) => run.findings);
  const discarded = shardRuns.reduce((sum, run) => sum + run.discarded, 0);
  const llmTokens = shardRuns.reduce((sum, run) => sum + run.llmTokens, 0);
  return {
    summary: {
      ran: true,
      shardCount: shardRuns.length,
      confirmedFindings: findings.length,
      discardedFindings: discarded,
      llmTokens,
    },
    findings,
  };
}
