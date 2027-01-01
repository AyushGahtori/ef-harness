/** BuildCoordinator: the completion audit (final audit layers A, B and C). */

import { readWalkFixes } from "../pipeline/plan-walk.js";
import { createHash } from "node:crypto";
import { leftOutScope, readLeftOut } from "./held-tasks.js";
import { inScope } from "./audit-repair.js";
import { RUNTIME_LIMITS } from "../config/runtime-limits.js";
import { runCommandAsync } from "../bootstrap/exec-file-async.js";
import { buildStamp } from "../bootstrap/paths.js";
import fs from "node:fs";
import path from "node:path";
import { brownfieldGateInput } from "../brownfield/brownfield-gate-input.js";
import { repoProfile } from "@ef-harness/brownfield";
import type { ProjectStateDb } from "@ef-harness/db";
import {
  CompletionWaveController,
  DeterministicRepoAuditor,
  FinalAuditStore,
  InMemoryBudgetLedger,
  isCrossCuttingRuleId,
  LiveRouteCrawler,
  ShardedFinalProjectAuditor,
  bindCompletenessGateStaticAudit,
  makeFinding,
  combineLayerA,
  type BootedApp,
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
import { APP_FILES, isUntouchedAppFile, GitWorkspace } from "@ef-harness/planner";
import { LocalBudgetLedger } from "@ef-harness/providers";
import { isUiProjectKind } from "@ef-harness/shared-contracts";
import { ModelGatewayError } from "../models/model-gateway.js";
import type { ActiveProjectRuntime } from "../project/project-runtime.js";
import { browserProblems } from "./browser-split.js";
import { META_PACKAGE_INSTALL, typeErrors } from "./project-setup.js";
import { knownFailing } from "./known-failing.js";
import { firstDayData } from "./first-day-data.js";
import { FINAL_AUDIT_REVIEW_PROMPT } from "../prompts/final-audit.js";
import { createFinalAuditRunner } from "./audit-blocking.js";
import { staticRuleViolations } from "./rule-static-checks.js";
import { closeCheckSandbox, commandIn } from "./build-coordinator-verify.js";
import type { BuildCoordinator, BuildRunOptions, FinalAuditSummary } from "./build-coordinator.js";
import { projectDataDirOf, randomHex, sqlAll, toProjectKind } from "./build-coordinator-support.js";
import { classifyEntryPoint, type CheckSandbox } from "./acceptance-checks.js";
import { pagesNobodyFinds } from "./page-links.js";
import { discountProblems } from "./discount-check.js";
import { stuckChoices } from "./stuck-choice-check.js";
import { behaviourReport, contractOnlyTasks, readFeatureJourneys, runJourneys, unprovenBehaviours } from "./journey-check.js";
import { exposureProblems, plannedExposure, type Exposure } from "./exposure-check.js";
import { createProjectAppBootPort, runScriptsOf, staticRootOf } from "./app-boot-port.js";
import { describeLocator, expectedWords, needsSteps, packagesMissing, problemsOnPage, routeOf, uiLocators, type UiCheckSpec } from "./browser-check.js";
import { BrowserUnavailableError, createPlaywrightBrowserPort, launchAuditBrowser, type AuditScreenshot } from "./playwright-browser-port.js";

/** Enough of what the app printed for the last few errors with their traces. */
export const SERVER_OUTPUT_KEPT = 3_000;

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

  // Nothing changed since a check that passed: the app is not built, started, photographed or read a second time.
  // Injected ports stand for another app than the commit, so their runs are never reused.
  const unchanged = options.finalAuditPorts === undefined ? await auditKey(self, runtime, integrationSha, rawProjectKind) : null;
  const passedBefore = unchanged === null ? null : self.parseJsonValue<{ key?: string; summary?: FinalAuditSummary } | null>(runtime.stateDb.getMeta(META_PASSED_AUDIT), null);
  if (passedBefore?.summary !== undefined && passedBefore.key === unchanged) return passedBefore.summary;

  const slotPath = await git.checkout(integrationSha, `final-audit-${randomHex(4)}`);
  self.syncKnowledgeGraphLastRev(runtime.stateDb);
  const store = FinalAuditStore.fromState(runtime.stateDb);
  const controller = new CompletionWaveController({ stateDb: runtime.stateDb, store });
  try {
    const runId = store.beginRun(runtime.projectId);
    self.auditNotChecked = [];
    self.auditServerOutput = "";
    const snapshot = await self.readCheckoutSnapshot(slotPath);
    const catalog = self.readCanonicalCatalog(runtime.stateDb);
    const shardInputs = await self.buildShardInputs(runtime.stateDb, slotPath, integrationSha, snapshot);

    const layerA = await self.runLayerAAudit(runtime, store, runId, slotPath, snapshot);
    // The app that started, looked right and could be used is not started again for the same files, even when another
    // part of the check failed.
    const seen = unchanged === null ? null : self.parseJsonValue<PassedInBrowser | null>(runtime.stateDb.getMeta(META_PASSED_BROWSER), null);
    const browsed = seen !== null && seen.key === unchanged ? seen : null;
    const firstDay = browsed === null ? firstDayData(slotPath) : undefined;
    const layerBResult = browsed !== null
      ? { summary: browsed.layerB, findings: [] }
      : await self.runLayerBAudit(store, runId, rawProjectKind, options, {
          checkoutPath: slotPath,
          dataDir: projectDataDirOf(runtime),
          checks: plannedUiChecks(runtime.stateDb),
          journeys: readFeatureJourneys(runtime.stateDb),
          exposure: plannedExposure(runtime.stateDb),
        });
    const layerCResult = await self.runLayerCAudit(
      runtime,
      store,
      runId,
      snapshot,
      catalog,
      shardInputs,
      layerA,
    );

    // Every feature is used again on the finished app.
    // A journey that something stopped from running is named, and nothing is remembered as passed.
    const journeys = readFeatureJourneys(runtime.stateDb);
    const journeyResults = browsed?.journeys ?? (await runJourneys({
      journeys,
      checkoutPath: slotPath,
      stateDir: path.join(projectDataDirOf(runtime), "journey-jobs"),
      ports: options.finalAuditPorts,
      firstDay,
      onOutput: (text) => (self.auditServerOutput = `${self.auditServerOutput}\n${text}`.trim().slice(-SERVER_OUTPUT_KEPT)),
    }));
    const journeyFeature = new Map<string, string>();
    const journeyFindings: ConfirmedFinding[] = [];
    for (const journey of journeyResults) {
      if (journey.status === "not_tested") continue;
      const found = journey.status === "failed" ? [layerBFinding(`journey:${journey.featureId}`, `Using "${journey.title}" failed at ${journey.detail}`)] : [];
      for (const finding of found) journeyFeature.set(finding.id, journey.featureId);
      store.saveCheck(runId, { id: `B:journey:${journey.featureId}`, passed: found.length === 0, llmTokens: 0, findings: found });
      journeyFindings.push(...found);
    }
    const unrun = journeyResults.filter((journey) => journey.couldNotRun === true);
    if (unrun.length > 0) self.auditNotChecked.push(`using ${unrun.map((journey) => `"${journey.title}"`).join(", ")}`);
    const behaviour = behaviourReport(
      journeys,
      new Map(journeyResults.map((journey) => [journey.featureId, journey])),
      contractOnlyTasks(runtime.stateDb, self.loadWaveTasks(runtime.stateDb)),
    );

    // What the app was never seen to do is said, so "it passed" is not read as "all of it works".
    const unproven = [
      ...knownFailing(runtime.stateDb).map((name) => `that ${name} behaves as planned (one of its hidden examples fails)`),
      ...unprovenBehaviours(runtime.stateDb, journeys, journeyResults),
      ...unseenAfterSteps(plannedUiChecks(runtime.stateDb), journeys, journeyResults),
    ];

    // The general rules that can be read off the code. A broken one blocks and goes to the repair rounds.
    // A rule check that cannot run must not take the rest of the final check down with it. It is named to the person.
    let rulesRan = true;
    const violations = await staticRuleViolations({ stateDb: runtime.stateDb, repo: runtime.workspaceDir, checkout: slotPath, head: integrationSha }).catch(() => {
      rulesRan = false;
      self.auditNotChecked.push("the general code rules");
      return [];
    });
    const discounted = await discountCheck(self, runtime, slotPath).catch(() => {
      self.auditNotChecked.push("whether a discount lowers the price");
      return [];
    });
    const ruleFindings = violations.map(
      (violation) =>
        makeFinding({
          code: `rule:${violation.ruleId}`,
          kind: "layer_a",
          severity: "high",
          ruleId: violation.ruleId,
          filePath: violation.file,
          lineStart: violation.line,
          detail: `${violation.file}:${violation.line} (rule ${violation.ruleId}): ${violation.problem}`,
          fixCostUnits: 1n,
        }),
    );
    for (const found of discounted) {
      ruleFindings.push(makeFinding({ code: "discount-raises-total", kind: "layer_a", severity: "high", filePath: found.file, detail: `${found.file}: ${found.problem}`, fixCostUnits: 1n }));
    }
    if (!repoProfile.isExistingRepo(repoProfile.readRepoProfile(runtime.stateDb))) {
      const pages = auditRoutes(slotPath, plannedUiChecks(runtime.stateDb)).map((route) => route.path);
      for (const page of pagesNobodyFinds(slotPath, pages)) {
        ruleFindings.push(layerBFinding("page-without-a-way-in", `Nothing in the app leads to the page ${page}: a person who opens the app cannot find it. Add a link with clear words where the people it is for already are, for example on the front page or, for a page after sign-in, on the page shown after signing in.`));
      }
    }
    if (rulesRan) store.saveCheck(runId, { id: "B:rules", passed: ruleFindings.length === 0, llmTokens: 0, findings: ruleFindings });

    // What was seen in the browser is kept only when the rest of the check ran to the end as well.
    const complete = rulesRan && unrun.length === 0 && (layerCResult.summary.incompleteShards ?? 0) === 0;
    if (unchanged !== null && complete && layerBResult.summary.ran && layerBResult.findings.length === 0 && journeyFindings.length === 0) {
      const passed: PassedInBrowser = { key: unchanged, layerB: layerBResult.summary, journeys: journeyResults };
      runtime.stateDb.setMeta(META_PASSED_BROWSER, JSON.stringify(passed));
    }

    store.completeRun(runId, 0);

    const allFindings: ConfirmedFinding[] = [
      ...ruleFindings,
      ...journeyFindings,
      ...layerA.findings,
      ...layerBResult.findings,
      ...layerCResult.findings,
    ];
    const blocking = allFindings.filter(
      (finding) =>
        !finding.advisory && (finding.severity === "critical" || finding.severity === "high"),
    );

    // Too small to hold the app back, but real: the person hears of them.
    const small = [...new Set(allFindings.filter((finding) => !finding.advisory && !blocking.includes(finding)).map((finding) => finding.detail.trim()))].slice(0, SMALL_PROBLEMS_SHOWN);

    const summary: FinalAuditSummary = {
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
              ...(journeyFeature.has(item.id) ? { featureId: journeyFeature.get(item.id)! } : {}),
            })),
          }
        : {}),
      ...(small.length > 0 ? { smallProblems: small } : {}),
      behaviour,
      ...(self.auditNotChecked.length + unproven.length === 0 ? {} : { notChecked: [...self.auditNotChecked, ...unproven] }),
      layerA: { passed: layerA.passed, findingCount: layerA.findings.length },
      layerB: layerBResult.summary,
      ...(layerBResult.summary.screenshots === undefined ? {} : { screenshots: layerBResult.summary.screenshots }),
      ...(layerBResult.summary.routesChecked === undefined ? {} : { routesChecked: layerBResult.summary.routesChecked }),
      layerC: layerCResult.summary,
    };
    // Only a check that passed and looked at everything is worth keeping.
    const lookedAtAll = self.auditNotChecked.length === 0 && layerCResult.summary.ran && (layerBResult.summary.ran || layerBResult.summary.reason === "non-UI project");
    if (unchanged !== null && summary.passed === true && lookedAtAll) runtime.stateDb.setMeta(META_PASSED_AUDIT, JSON.stringify({ key: unchanged, summary }));
    return summary;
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

const SMALL_PROBLEMS_SHOWN = 5;
const META_PASSED_AUDIT = "final_audit_passed";
const META_PASSED_BROWSER = "final_audit_browser_passed";
interface PassedInBrowser {
  readonly key: string;
  readonly layerB: LayerBSummary;
  readonly journeys: Awaited<ReturnType<typeof runJourneys>>;
}

/** One id for everything the final check judges: the files, and what the plan says they should do. Null when unknown. */
async function auditKey(self: BuildCoordinator, runtime: ActiveProjectRuntime, sha: string, projectKind: string | null): Promise<string | null> {
  const tree = await self.gitRevParse(runtime.workspaceDir, `${sha}^{tree}`);
  if (tree === null) return null;
  // Another reviewer model, or a newer EF with other checks, has not passed these files.
  let reviewer: string;
  try {
    reviewer = self.opts.modelGateway.routingSummary().roles.discoveryStrongerReviewer;
  } catch {
    return null;
  }
  const plan = sqlAll(runtime.stateDb, "SELECT id, kind, title, text, fields FROM nodes WHERE kind IN ('feature','requirement','spec_item','rule','check','contract','journey') AND status = 'active' ORDER BY id");
  const inputs = [buildStamp(), reviewer, tree, projectKind, plan, [...readLeftOut(runtime.stateDb)].sort(), runtime.stateDb.getMeta(META_PACKAGE_INSTALL)];
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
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
    const content = fs.readFileSync(absPath, "utf8");
    // EF's own start files are not the plan's work: nothing in them is reviewed or repaired.
    if (APP_FILES.includes(relPath) && isUntouchedAppFile(content)) continue;
    files.push({ path: relPath, content });
  }
  const entryFile =
    files.find((file) => file.path === "src/index.ts")?.path ?? files[0]?.path ?? "src/index.ts";
  return { files, entryFile };
}

/** The part of the code review that holds them (a feature id is never this short). */
const WALK_PART = "walk";

/** What the plan's walk-through left to a task's coder, as requirements of that task; none for a task left out. */
function walkRequirements(db: ProjectStateDb): RequirementRef[] {
  const out = readLeftOut(db);
  return Object.entries(readWalkFixes(db))
    .filter(([taskId]) => !out.has(taskId))
    .flatMap(([taskId, lines]) => lines.map((text, index) => ({ id: `walk-${taskId}-${String(index + 1)}`, text })));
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

  const askedInChat = sqlAll(db, "SELECT id FROM nodes WHERE kind = 'feature' AND status = 'active' AND fields LIKE '%mid_build_steering%'") as Array<{ id?: unknown }>;
  const requirementIds = [...reqRows, ...askedInChat, ...walkRequirements(db)]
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
    `SELECT id, title, text, fields FROM nodes WHERE kind = 'feature' AND status = 'active' ORDER BY id ASC`,
  ) as Array<{ id?: unknown; title?: unknown; text?: unknown; fields?: unknown }>;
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
  // What the person left out is not missing from the app.
  const leftOut = leftOutScope(db);
  const reqsByFeature = new Map<string, RequirementRef[]>();
  for (const row of reqRows) {
    if (typeof row.id !== "string" || leftOut.requirementIds.has(row.id)) continue;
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
    if (typeof row.id !== "string" || leftOut.featureIds.has(row.id)) continue;
    const featureId = row.id;
    const featureTasks = tasks.filter((task) => task.featureId === featureId);
    const scopes = [...new Set(featureTasks.flatMap((task) => task.writeScope))];
    // A scope may name a folder or a pattern: matched as written only, the whole project was sent instead.
    const featureFiles = scopes.length > 0 ? snapshot.files.filter((file) => inScope(file.path, scopes)) : snapshot.files;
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
    // A feature asked for in chat has no requirement of its own: the person's words are it.
    if (requirements.length === 0 && String(row.fields ?? "").includes("mid_build_steering")) {
      requirements.push({ id: featureId, text: String(row.text || row.title || featureId) });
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

  // All the general rules are judged against the same files, so they are asked about together: one call, not one each.
  const general: { id: string; text: string }[] = ruleRows.flatMap((row) =>
    typeof row.id === "string" && isCrossCuttingRuleId(row.id)
      ? [{ id: row.id, text: (typeof row.text === "string" && row.text.trim()) || (typeof row.title === "string" ? row.title : row.id) }]
      : [],
  );
  // What the plan's walk-through left to the coder is reviewed as well, in a part of its own.
  const walk = walkRequirements(db);
  if (walk.length > 0) features.push({ id: WALK_PART, requirements: walk, files: snapshot.files, diff: "" });
  const rules: ShardSlice[] =
    general.length === 0 ? [] : [{ id: general[0]!.id, requirements: general, files: snapshot.files, diff: "", active: true }];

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

async function discountCheck(self: BuildCoordinator, runtime: ActiveProjectRuntime, slotPath: string) {
  const sandbox = await self.createCheckSandbox(runtime);
  try {
    return await discountProblems({ stateDb: runtime.stateDb, checkoutPath: slotPath, sandbox });
  } finally {
    closeCheckSandbox(self, sandbox);
  }
}

export async function runLayerAAudit(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  store: FinalAuditStore,
  runId: string,
  slotPath: string,
  snapshot: RepoSnapshot,
): Promise<LayerAReport> {
  const sandbox = await self.createCheckSandbox(runtime);
  try {
    return await layerAChecks(self, runtime, sandbox, store, runId, slotPath, snapshot);
  } finally {
    // The sandbox keeps a telemetry database open inside the project folder. Close it here, as the build ends the audit,
    // so a Windows profile folder can be removed afterwards.
    closeCheckSandbox(self, sandbox);
  }
}

async function layerAChecks(
  self: BuildCoordinator,
  runtime: ActiveProjectRuntime,
  sandbox: CheckSandbox,
  store: FinalAuditStore,
  runId: string,
  slotPath: string,
  snapshot: RepoSnapshot,
): Promise<LayerAReport> {
  const brownfield = brownfieldGateInput(runtime);
  const auditor = new DeterministicRepoAuditor({
    fixCostUnits: 1n,
    staticAudit: bindCompletenessGateStaticAudit(createFinalAuditRunner(Boolean(brownfield)), {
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
      if (kind === "typecheck") {
        const leaks = browserProblems(runtime.stateDb, slotPath);
        if (leaks !== "") return { passed: false, detail: leaks };
      }
      if (!script && kind === "typecheck") {
        const errors = await typeErrors(slotPath, null, commandIn(sandbox, slotPath, `final-audit-${kind}-${randomHex(2)}`));
        // Nothing to report is not the same as checked: TypeScript files nobody compiled are named.
        const compiles = fs.existsSync(path.join(slotPath, "tsconfig.json")) && fs.existsSync(path.join(slotPath, "node_modules", "typescript"));
        if (errors === "" && !compiles && snapshot.files.some((file) => /\.tsx?$/i.test(file.path) && !file.path.endsWith(".d.ts"))) {
          self.auditNotChecked.push("the types (TypeScript is not set up)");
        }
        return { passed: errors === "", detail: errors === "" ? "no type errors" : errors };
      }
      if (!script) {
        // An app that has to be built and says nowhere how was not built.
        if (kind === "production_build" && /"(?:next|vite|react-scripts|@angular\/cli|nuxt|astro)"\s*:/.test(snapshot.files.find((file) => file.path === "package.json")?.content ?? "")) {
          self.auditNotChecked.push("a production build (there is no build script)");
        }
        return { passed: true, detail: `no ${kind} script configured in package.json` };
      }
      // By name: the engine starts it through the shell, or under the guard with the manager's own script.
      const execResult = await sandbox.engine.executeSandboxedCommand({
        attemptId: `final-audit-${kind}-${randomHex(2)}`,
        worktreePath: slotPath,
        command: ["pnpm", "run", script],
        timeoutMs: 60_000,
        priority: "verifier",
      });
      return {
        passed: execResult.exitCode === 0,
        detail: `${execResult.stdoutSummary || `${script} exited with ${execResult.exitCode}`}${execResult.unguarded === undefined ? "" : " (ran outside the sandbox)"}`,
      };
    },
  };

  // One check that cannot run must not take the whole final check down with it. It is named to the person instead.
  const named = { production_build: "the build script", typecheck: "the type check", lint: "the lint script" } as const;
  const surviving: CheckRunnerPort = {
    async run(kind, ref) {
      try {
        return await checkRunner.run(kind, ref);
      } catch (error) {
        self.auditNotChecked.push(named[kind]);
        return { passed: true, detail: `${kind}: could not run: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };

  const checks = [
    await auditor.staticAuditCheck(snapshot),
    await auditor.secretScanCheck(snapshot),
    auditor.migrationCheck(snapshot),
    auditor.envExampleCheck(snapshot),
    await auditor.commandCheck("production_build", surviving),
    await auditor.commandCheck("typecheck", surviving),
    await auditor.commandCheck("lint", surviving),
  ];
  for (const check of checks) {
    store.saveCheck(runId, check);
  }
  return combineLayerA(checks);
}

export interface LayerBContext {
  /** The clean checkout of the finished build. */
  readonly checkoutPath: string;
  /** The project's data folder: screenshots are kept there. */
  readonly dataDir: string;
  /** The planned screen checks, run again on the finished app. */
  readonly checks: readonly UiCheckSpec[];
  /** How the features are used: they sign in, which a screen check cannot. */
  readonly journeys?: readonly { readonly steps: readonly unknown[] | null }[];
  /** What a stranger must not get from the running app. */
  readonly exposure?: Exposure;
}

export interface LayerBSummary {
  readonly ran: boolean;
  readonly skipped: boolean;
  readonly reason: string;
  readonly screenshots?: readonly AuditScreenshot[];
  readonly routesChecked?: number;
}

const skipped = (reason: string): { readonly summary: LayerBSummary; readonly findings: readonly ConfirmedFinding[] } => ({
  summary: { ran: false, skipped: true, reason },
  findings: [],
});

const layerBFinding = (code: string, detail: string): ConfirmedFinding =>
  makeFinding({ code, kind: "layer_b", severity: "high", detail, fixCostUnits: 1n });

export async function runLayerBAudit(
  self: BuildCoordinator,
  store: FinalAuditStore,
  runId: string,
  rawProjectKind: string | null,
  options: BuildRunOptions,
  context?: LayerBContext,
): Promise<{ readonly summary: LayerBSummary; readonly findings: readonly ConfirmedFinding[] }> {
  const kind = toProjectKind(rawProjectKind);
  if (!isUiProjectKind(kind)) return skipped("non-UI project");
  const given = options.finalAuditPorts;
  if (context === undefined && (!given?.boot || !given.browser)) return skipped("no checkout to start the app from");
  if (context !== undefined && !given?.boot) {
    const scripts = runScriptsOf(context.checkoutPath);
    const runnable = scripts.dev !== null || scripts.start !== null || staticRootOf(context.checkoutPath) !== null;
    // A desktop app opens its own window; with no server to start there is no page to visit.
    if (!runnable && rawProjectKind === "desktop_electron") return skipped("a desktop app with no web server to open");
    // With screens planned and nothing to run, the boot below fails the build. With neither, there is nothing to look at.
    if (!runnable && context.checks.length === 0) return skipped("the project has nothing that can be run, so no page was opened");
    if (packagesMissing(context.checkoutPath)) return skipped("the app's packages are not installed, so it could not be started. Allow them with /build install");
  }

  const port = given?.browser === undefined && context !== undefined ? createPlaywrightBrowserPort({ screenshotDir: path.join(context.dataDir, "audit-screenshots", runId) }) : null;
  const browser = given?.browser ?? port!;
  const boot = given?.boot ?? createProjectAppBootPort({ worktreePath: context!.checkoutPath, stateDir: path.join(context!.dataDir, "audit-jobs") });
  const routes = given?.routes ?? auditRoutes(context?.checkoutPath, context?.checks ?? []);
  const findings: ConfirmedFinding[] = [];
  try {
    let app: BootedApp;
    try {
      app = await boot.boot();
    } catch (error) {
      const finding = layerBFinding("app-boot", `The app did not start: ${error instanceof Error ? error.message : String(error)}`);
      store.saveCheck(runId, { id: "B:boot", passed: false, llmTokens: 0, findings: [finding] });
      return { summary: { ran: true, skipped: false, reason: "the app did not start", routesChecked: 0, screenshots: [] }, findings: [finding] };
    }
    // The crawler stops what it boots; the screen checks still need the server, so it only gets to let go of it.
    let released = false;
    try {
      const crawler = new LiveRouteCrawler();
      const report = await crawler.crawl({
        kind,
        routes,
        commands: [],
        operations: [],
        // One server serves the crawl and the screen checks, so the crawl must not stop it.
        boot: {
          boot: async () => ({
            ...app,
            stop: async () => {
              released = true;
            },
            alive: () => !released && app.alive(),
          }),
        },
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
      findings.push(...report.findings);
      findings.push(...(await screenCheckFindings(self, store, runId, app.baseUrl, context?.checks ?? [], context?.journeys ?? [])));
      // Only an app started from a real checkout has pages to click.
      if (context !== undefined && app.baseUrl !== null) {
        const stuck = await stuckChoices(app.baseUrl, routes.map((route) => route.path)).then(
          (problems) => problems.map((problem) => layerBFinding("stuck-choice", problem)),
          () => {
            self.auditNotChecked?.push("whether the choices on the screens can be made");
            return null;
          },
        );
        if (stuck !== null) {
          store.saveCheck(runId, { id: "B:choices", passed: stuck.length === 0, llmTokens: 0, findings: stuck });
          findings.push(...stuck);
        }
      }
      if (context?.exposure && app.baseUrl !== null) {
        const open = (await exposureProblems(app.baseUrl, context.checkoutPath, context.exposure)).map((item) => layerBFinding(item.code, item.detail));
        store.saveCheck(runId, { id: "B:exposure", passed: open.length === 0, llmTokens: 0, findings: open });
        findings.push(...open);
      }
    } finally {
      self.auditServerOutput = (app.output?.() ?? "").slice(-SERVER_OUTPUT_KEPT);
      await app.stop();
    }
    if (app.alive()) findings.push(layerBFinding("leaked-process", `Leaked process ${String(app.pid)} after teardown`));
  } catch (error) {
    // Not being able to check is a finding too: a build nobody could look at is never reported as looked at.
    const missing = error instanceof BrowserUnavailableError;
    const finding = layerBFinding(missing ? "missing_playwright_chromium" : "browser-audit", error instanceof Error ? error.message : String(error));
    store.saveCheck(runId, { id: "B:browser", passed: false, llmTokens: 0, findings: [finding] });
    findings.push(finding);
  } finally {
    await port?.dispose();
  }
  return {
    summary: {
      ran: true,
      skipped: false,
      reason: findings.length === 0 ? "all routes clean" : `${findings.length} route finding(s)`,
      routesChecked: routes.length,
      screenshots: port?.screenshots() ?? [],
    },
    findings,
  };
}

/** Looks on the running app for what each planned screen check names. */
async function screenCheckFindings(
  self: BuildCoordinator,
  store: FinalAuditStore,
  runId: string,
  baseUrl: string | null,
  checks: readonly UiCheckSpec[],
  journeys: readonly { readonly steps: readonly unknown[] | null }[],
): Promise<ConfirmedFinding[]> {
  if (checks.length === 0 || baseUrl === null) return [];
  const browser = await launchAuditBrowser();
  const findings: ConfirmedFinding[] = [];
  try {
    for (const check of checks.slice(0, 30)) {
      const route = routeOf(check.entryPoint);
      const locators = uiLocators(check);
      const signedIn = stepsSignedInOn(route, journeys);
      const problems = await problemsOnPage(browser, baseUrl, route, locators, {
        unseen: (what) => self.auditNotChecked.push(`${what} (the check does not say what comes first)`),
        behindSignIn: () => {
          if (signedIn === null) return false;
          const unseen = locators.filter((locator) => !signedIn.includes((locator.name ?? locator.value).toLowerCase()));
          self.auditNotChecked.push(...unseen.map((locator) => `${describeLocator(locator)} on ${route}, which needs a sign-in`));
          return true;
        },
      });
      const own = problems.length === 0 ? [] : [layerBFinding("screen-check", `${check.entryPoint}: ${problems.join("; ")}`)];
      store.saveCheck(runId, { id: `B:screen:${check.entryPoint}`, passed: own.length === 0, llmTokens: 0, findings: own });
      findings.push(...own);
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  return findings;
}

type JourneyStep = { readonly do?: string; readonly path?: string; readonly target?: string; readonly text?: string };

/** What a step shows was there: the control it clicks or expects, or the words it expects. In lower case; "" for other steps. */
function shownBy(step: JourneyStep): string {
  if (step.do === "expectText") return (step.text ?? "").toLowerCase();
  if (step.do !== "click" && step.do !== "expect") return "";
  const target = step.target ?? "";
  return (/\[name=(["']?)(.*?)\1\]/.exec(target)?.[2] ?? target.replace(/^[a-z-]+=/, "")).toLowerCase();
}

/** What journeys saw on `route` after signing in, one part a line; null when none opens it signed in. */
export function stepsSignedInOn(route: string, journeys: readonly { readonly steps: readonly unknown[] | null }[]): string | null {
  let visited = false;
  const shown: string[] = [];
  for (const journey of journeys) {
    let signedIn = false;
    let there = false;
    for (const step of (journey.steps ?? []) as readonly JourneyStep[]) {
      if (step.do === "fill" && /pass(?:word|code|phrase)|\bpin\b/i.test(step.target ?? "")) signedIn = true;
      if (step.do === "goto") {
        there = signedIn && (step.path ?? "").replace(/[?].*$/, "") === route;
        visited ||= there;
      }
      if (!there) continue;
      shown.push(shownBy(step));
      // A followed link leaves the page.
      if (step.do === "click" && /role=link\b/.test(step.target ?? "")) there = false;
    }
  }
  return visited ? shown.filter(Boolean).join("\n") : null;
}

/** The pages the plan's UI checks name and the pages the code has, always with the front page. */
export function auditRoutes(checkoutPath: string | undefined, checks: readonly UiCheckSpec[]): { path: string }[] {
  const routes = new Set<string>(["/", ...checks.map((check) => routeOf(check.entryPoint))]);
  if (checkoutPath !== undefined) for (const route of pageRoutesIn(checkoutPath)) routes.add(route);
  // A route with a placeholder has no address to visit.
  return [...routes].filter((route) => !/[[\]{}:*]/.test(route)).slice(0, 20).map((route) => ({ path: route }));
}

/** Next.js pages on disk: `app/**\/page.tsx` and `pages/**`. Other stacks are reached through the checks. */
function pageRoutesIn(root: string): string[] {
  const found: string[] = [];
  const walk = (dir: string, segments: readonly string[], appRouter: boolean): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (entry.name === "api" || entry.name === "node_modules" || entry.name.startsWith("_") || entry.name.includes("[")) continue;
        walk(path.join(dir, entry.name), /^\(.*\)$/.test(entry.name) ? segments : [...segments, entry.name], appRouter);
        continue;
      }
      const name = /^(.*)\.(?:tsx|jsx|ts|js)$/.exec(entry.name)?.[1];
      if (name === undefined) continue;
      if (appRouter) {
        if (name === "page") found.push(`/${segments.join("/")}`);
      } else if (!name.startsWith("_") && !name.includes("[") && !/\.(?:test|spec)$/.test(name)) {
        found.push(`/${[...segments, ...(name === "index" ? [] : [name])].join("/")}`);
      }
    }
  };
  for (const dir of ["app", "src/app"]) walk(path.join(root, dir), [], true);
  for (const dir of ["pages", "src/pages"]) walk(path.join(root, dir), [], false);
  return found;
}

/** What a planned check expects after some steps, and no journey that passed looked for. */
export function unseenAfterSteps(
  checks: readonly UiCheckSpec[],
  journeys: readonly { readonly featureId: string; readonly steps: readonly unknown[] | null }[],
  results: readonly { readonly featureId: string; readonly status: string }[],
): string[] {
  const passed = new Set(results.filter((result) => result.status === "passed").map((result) => result.featureId));
  const looked = journeys.filter((journey) => passed.has(journey.featureId)).flatMap((journey) => ((journey.steps ?? []) as readonly JourneyStep[]).map(shownBy)).join("\n");
  const unseen = checks.flatMap((check) => {
    const words = expectedWords(check);
    if (!needsSteps(check) || words === "") return [];
    return looked.includes(words.toLowerCase()) ? [] : [`that "${words}" is shown (${String(check.input)})`];
  });
  return [...new Set(unseen)];
}

/** The screen checks the planner wrote (visible `check` nodes whose entry point is a page or an element). */
function plannedUiChecks(db: ProjectStateDb): UiCheckSpec[] {
  const checks: UiCheckSpec[] = [];
  for (const row of sqlAll(db, "SELECT fields FROM nodes WHERE kind = 'check' AND status = 'active'")) {
    let fields: Record<string, unknown>;
    try {
      fields = (typeof row.fields === "string" ? JSON.parse(row.fields) : (row.fields ?? {})) as Record<string, unknown>;
    } catch {
      continue;
    }
    const entryPoint = typeof fields.entry_point === "string" ? fields.entry_point : "";
    if (fields.kind !== "ui" || fields.sealed === true || fields.visibility === "held_back" || classifyEntryPoint(entryPoint, "browser") !== "ui_selector" || entryPoint === "") continue;
    // What appears only after typing and clicking is tried by the feature's journey; here the page is only opened.
    const tried = Array.isArray(fields.journey_steps) && fields.journey_steps.length > 0;
    checks.push({
      entryPoint,
      assertion: !tried && typeof fields.assertion === "string" ? fields.assertion : "",
      ...(!tried && typeof fields.expected === "string" ? { expected: fields.expected } : {}),
      ...(!tried && typeof fields.input === "string" ? { input: fields.input } : {}),
    });
  }
  return checks;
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
    self.auditNotChecked.push("the code review (the plan has nothing to review against)");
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
  const askedKey = (prompt: string): string => createHash("sha256").update(`${modelId}\n${prompt}`).digest("hex");
  const auditorModel: FinalProjectAuditorModel = {
    async audit(input) {
      // The same question about the same code: a check run again after a repair asks only about what changed.
      const asked = askedKey(input.prompt);
      const answered = self.auditAnswers.get(asked);
      if (answered !== undefined) return answered;
      const keep = (answer: unknown): unknown => {
        self.auditAnswers.set(asked, answer);
        return answer;
      };
      const isCriticalShard =
        /\b(auth|payment|stripe|money|secret|security|injection|rls|permission|tenant)\b/i.test(
          input.prompt,
        );
      const response = await roleAdapter.completeTurn({
        zone2: FINAL_AUDIT_REVIEW_PROMPT.text,
        messages: [{ role: "user", text: input.prompt }],
        expectJson: true,
        allowUnparsedJson: true,
        feature: "final-audit",
        taskProfile: { kind: "final_audit", criticality: isCriticalShard ? "critical" : "high" },
      });
      if (response.parsed) return keep(response.parsed);
      try {
        return keep(JSON.parse(response.text) as unknown);
      } catch {
        return response.text;
      }
    },
  };

  let shardRuns: ShardRun[];
  try {
    const request = {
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
      onShard: (run: ShardRun) => {
        store.saveShard(runId, run);
      },
    };
    shardRuns = await sharded.run(request, plannedShards);
    // A reply that was cut off or refused is not kept, and that part is asked once more.
    const unread = (run: ShardRun): boolean => run.status === "invalid_output" || run.status === "blocked";
    const forget = (): void => shardRuns.filter(unread).forEach((run) => self.auditAnswers.delete(askedKey(run.prompt)));
    const retry = shardRuns.filter(unread).map((run) => run.shard.id);
    if (retry.length > 0) {
      forget();
      const again = await sharded.run({ ...request, forceShardIds: retry }, plannedShards);
      shardRuns = shardRuns.map((run) => again.find((other) => other.shard.id === run.shard.id) ?? run);
      forget();
    }
  } catch (error) {
    if (error instanceof ModelGatewayError && error.code === "no_provider_key") {
      self.auditNotChecked.push("the code review (no model is connected)");
      return {
        summary: {
          ran: false,
          reason: "no model connection for Layer C sharded audit",
          shardCount: plannedShards.length,
          incompleteShards: plannedShards.length,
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
  const incomplete = shardRuns.filter((run) => run.status !== "complete");
  if (incomplete.length > 0) {
    const titles = new Map(sqlAll(runtime.stateDb, "SELECT id, title FROM nodes WHERE kind = 'feature' AND status = 'active'").map((row) => [String(row.id), String(row.title || row.id)]));
    const names = incomplete.map((run) => (run.shard.kind === "rule" ? "the general rules" : run.shard.subjectId === WALK_PART ? "what the plan left to be solved while building" : `"${titles.get(run.shard.subjectId) ?? run.shard.subjectId}"`));
    self.auditNotChecked.push(`the code review of ${names.join(", ")}`);
  }
  return {
    summary: {
      ran: true,
      shardCount: shardRuns.length,
      ...(incomplete.length === 0 ? {} : { incompleteShards: incomplete.length }),
      confirmedFindings: findings.length,
      discardedFindings: discarded,
      llmTokens,
    },
    findings,
  };
}
