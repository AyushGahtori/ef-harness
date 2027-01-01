import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type ChangedFile,
  type WorkspaceFile,
} from "@ef-harness/completeness-gate";
import { openProjectStateDb, type ProjectStateDb } from "@ef-harness/db";
import {
  CombinedRegressionGate,
  DeterministicRepoAuditor,
  FinalAuditStore,
  bindCompletenessGateStaticAudit,
  combineLayerA,
  type CheckRunnerPort,
  type ConfirmedFinding,
  type FinalAuditStore as FinalAuditStoreType,
} from "@ef-harness/integrator";
import { FeaturePlanDatabase, HiddenCheckPoolStore, type HeldBackCase } from "@ef-harness/planner";
import { WorktreeIsolationSelector } from "@ef-harness/sandbox";
import {
  ACCEPTANCE_CROSS_CUTTING_RULE_IDS,
  CROSS_CUTTING_RULE_IDS,
  CleanVerifierRunner,
  bindCompletenessGate,
  canonicalJson,
  sealExpectationDocument,
  sha256Hex,
  verifierLeafAudit,
  type AttemptLeaseView,
  type CasBlobStorePort,
  type CheckResultsPort,
  type DispatchFingerprint,
  type ExpectationDocument,
  type HarnessRunEnginePort,
  type RequiredCheckRef,
  type SurfaceVerifierAdapter,
  type TestEnvOrchestratorPort,
  type WorktreeSlotManagerPort,
} from "@ef-harness/verifier";
import {
  classifyEntryPoint,
  collectAcceptancePlan,
  createCheckSandbox,
  isScreenCheck,
  proveRedBeforeGreen,
  removeContractStubs,
  type AcceptanceCheckSpec,
  type CheckSandbox,
} from "../../apps/daemon/src/execution/acceptance-checks.js";
import { createBuildAuditRunner, createFinalAuditRunner } from "../../apps/daemon/src/execution/audit-blocking.js";
import { discountProblems } from "../../apps/daemon/src/execution/discount-check.js";
import { exampleInputs } from "../../apps/daemon/src/execution/build-coordinator-verify.js";
import {
  readCheckoutSnapshot,
  runLayerBAudit,
} from "../../apps/daemon/src/execution/build-coordinator-final-audit.js";
import type { BuildCoordinator } from "../../apps/daemon/src/execution/build-coordinator.js";
import type { PlannedTaskRow } from "../../apps/daemon/src/execution/build-coordinator-support.js";
import { commandIn } from "../../apps/daemon/src/execution/build-coordinator-verify.js";
import type { UiCheckSpec } from "../../apps/daemon/src/execution/browser-check.js";
import { withPlannedJourneys } from "./planned-journeys.js";
import {
  behaviourReport,
  contractOnlyTasks,
  readFeatureJourneys,
  runJourneys,
} from "../../apps/daemon/src/execution/journey-check.js";
import {
  createPlaywrightBrowserPort,
  launchAuditBrowser,
  type AuditBrowser,
} from "../../apps/daemon/src/execution/playwright-browser-port.js";
import { typeErrors } from "../../apps/daemon/src/execution/project-setup.js";
import { staticRuleViolations } from "../../apps/daemon/src/execution/rule-static-checks.js";
import { readBuildSummary } from "../../apps/opencode-plugin/src/server/ready-land-flow.js";
import type {
  BenchmarkApp,
  BenchmarkCheck,
  BenchmarkTask,
  BenchmarkVariant,
  StageVerdict,
  VariantPatch,
  VariantRunRecord,
} from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MONOREPO_ROOT = path.resolve(__dirname, "..", "..");
const PNPM_STORE_DIR = path.join(MONOREPO_ROOT, "node_modules", ".pnpm");
const NO_COORDINATOR = {} as BuildCoordinator;

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

let pnpmEntriesCache: readonly string[] | null = null;

function pnpmEntries(): readonly string[] {
  if (pnpmEntriesCache === null) {
    pnpmEntriesCache = fs.existsSync(PNPM_STORE_DIR) ? fs.readdirSync(PNPM_STORE_DIR) : [];
  }
  return pnpmEntriesCache;
}

function resolvePnpmPackageDir(pkgName: string, versionSpec?: string): string | null {
  const pnpmPrefix = pkgName.startsWith("@") ? pkgName.replace("/", "+") : pkgName;
  const matches = pnpmEntries().filter((entry) => entry.startsWith(`${pnpmPrefix}@`));
  if (matches.length === 0) return null;
  let chosen = matches[0]!;
  if (versionSpec) {
    const majorMatch = /(\d+)/.exec(versionSpec);
    if (majorMatch) {
      const preferred = matches.find((entry) => entry.startsWith(`${pnpmPrefix}@${majorMatch[1]!}.`));
      if (preferred) chosen = preferred;
    }
  }
  const target = path.join(PNPM_STORE_DIR, chosen, "node_modules", ...pkgName.split("/"));
  return fs.existsSync(target) ? target : null;
}

/** Links offline packages from the monorepo .pnpm store into a temp checkout's node_modules. */
function linkOfflineDependencies(checkoutDir: string, appDeps: readonly string[], files: Readonly<Record<string, string>>): void {
  const wanted = new Map<string, string | undefined>();
  for (const dep of appDeps) wanted.set(dep, undefined);
  const pkgRaw = files["package.json"];
  if (typeof pkgRaw === "string") {
    try {
      const pkg = JSON.parse(pkgRaw) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      for (const [name, ver] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
        wanted.set(name, ver);
      }
    } catch {
      // Invalid package.json is itself a valid broken variant; let checks see it.
    }
  }
  if (wanted.size === 0) return;

  const nodeModulesDir = path.join(checkoutDir, "node_modules");
  fs.mkdirSync(nodeModulesDir, { recursive: true });
  for (const [pkgName, versionSpec] of wanted) {
    const target = resolvePnpmPackageDir(pkgName, versionSpec);
    if (!target) continue;
    const linkPath = path.join(nodeModulesDir, ...pkgName.split("/"));
    if (fs.existsSync(linkPath)) continue;
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    if (pkgName === "vite" && fs.existsSync(path.join(target, "bin", "vite.js"))) {
      // Keep vite's bin entrypoint as a real file inside the worktree (matching pnpm install),
      // while junctioning its subdirectories so realpathSync stays inside the worktree for command policy.
      fs.mkdirSync(path.join(linkPath, "bin"), { recursive: true });
      fs.copyFileSync(path.join(target, "package.json"), path.join(linkPath, "package.json"));
      fs.copyFileSync(path.join(target, "bin", "vite.js"), path.join(linkPath, "bin", "vite.js"));
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        if (entry.name === "package.json" || entry.name === "bin") continue;
        const src = path.join(target, entry.name);
        const dst = path.join(linkPath, entry.name);
        if (entry.isDirectory()) {
          fs.symlinkSync(src, dst, process.platform === "win32" ? "junction" : "dir");
        } else {
          fs.copyFileSync(src, dst);
        }
      }
      continue;
    }
    fs.symlinkSync(target, linkPath, process.platform === "win32" ? "junction" : "dir");
  }
}

function writeFilesTree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(root, ...relPath.split("/"));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
}

function cleanFilesTree(root: string): void {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
  }
}

function gitSync(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "EF Benchmark",
      GIT_AUTHOR_EMAIL: "bench@local.invalid",
      GIT_COMMITTER_NAME: "EF Benchmark",
      GIT_COMMITTER_EMAIL: "bench@local.invalid",
    },
  }).trim();
}

function applyVariantPatch(
  app: BenchmarkApp,
  patch: VariantPatch | null,
): {
  readonly files: Record<string, string>;
  readonly tasks: BenchmarkTask[];
  readonly checks: BenchmarkCheck[];
} {
  const files: Record<string, string> = { ...app.files };
  if (patch?.files) {
    for (const [rel, content] of Object.entries(patch.files)) {
      if (content === null) delete files[rel];
      else files[rel] = content;
    }
  }

  let tasks: BenchmarkTask[] = (patch?.replaceTasks ? [...patch.replaceTasks] : app.tasks.map((t) => ({ ...t, writeScope: [...t.writeScope] })));

  // If a variant legitimately adds a helper module file (e.g., harmless file split), assign it
  // to the task owning sibling modified files so we test real verification rather than artificial scope drift.
  if (patch?.files && !patch.replaceTasks) {
    const knownScopes = new Set(tasks.flatMap((t) => t.writeScope));
    const touchedExisting = Object.keys(patch.files).filter((p) => knownScopes.has(p));
    const addedFiles = Object.keys(patch.files).filter(
      (p) => patch.files![p] !== null && !knownScopes.has(p) && !(p in app.baseFiles),
    );
    if (addedFiles.length > 0 && tasks.length > 0) {
      const ownerIndex = tasks.findIndex((t) => t.writeScope.some((s) => touchedExisting.includes(s)));
      const targetIndex = ownerIndex >= 0 ? ownerIndex : tasks.length - 1;
      tasks = tasks.map((t, idx) =>
        idx === targetIndex ? { ...t, writeScope: [...t.writeScope, ...addedFiles] } : t,
      );
    }
  }

  const checks: BenchmarkCheck[] = patch?.replaceChecks ? [...patch.replaceChecks] : [...app.checks];
  return { files, tasks, checks };
}

function nodeHash(id: string, title: string, text: string, fieldsJson: string): string {
  return crypto.createHash("sha256").update(`${id}\0${title}\0${text}\0${fieldsJson}`).digest("hex");
}

function seedStateDb(
  db: ProjectStateDb,
  app: BenchmarkApp,
  tasks: readonly BenchmarkTask[],
  checks: readonly BenchmarkCheck[],
): void {
  const now = Date.now();
  const csId = "cs-bench-seed";
  db.writer.run(
    `INSERT OR REPLACE INTO change_sets(id, rev, origin, author, created_at, summary)
     VALUES (?, 1, 'kernel', 'benchmark', ?, 'seed benchmark plan')`,
    [csId, now],
  );
  db.writer.run(`INSERT OR REPLACE INTO meta(key, value) VALUES ('last_rev', '1')`, []);

  const insertNode = (id: string, kind: string, title: string, text: string, fields: Record<string, unknown>): void => {
    const fieldsJson = JSON.stringify(fields);
    db.writer.run(
      `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES (?, ?, 1, ?, ?, ?, ?, 'active', ?, 1, 1)`,
      [id, kind, nodeHash(id, title, text, fieldsJson), title, text, fieldsJson, csId],
    );
  };

  const insertEdge = (src: string, type: string, dst: string): void => {
    db.writer.run(
      `INSERT OR IGNORE INTO edges(src, type, dst, change_set) VALUES (?, ?, ?, ?)`,
      [src, type, dst, csId],
    );
  };

  for (const ruleId of ACCEPTANCE_CROSS_CUTTING_RULE_IDS) {
    insertNode(ruleId, "rule", `Rule ${ruleId}`, `Cross-cutting rule ${ruleId}`, { rule_id: ruleId });
  }

  for (const feature of app.features) {
    insertNode(feature.id, "feature", feature.title, feature.title, { feature: feature.id });
    for (const req of feature.requirements) {
      insertNode(req.id, "spec_item", req.title, req.text, {
        feature: feature.id,
        text: req.text,
        ...(req.ruleId ? { rule_id: req.ruleId } : {}),
      });
      insertEdge(req.id, "belongs_to", feature.id);
    }
    if (feature.journey && feature.journey.length > 0) {
      const journeyCheckId = `journey-${feature.id}`;
      const existingJourneyCheck = checks.find((c) => c.featureId === feature.id && c.gate === "feature_journey" && c.journeySteps);
      if (!existingJourneyCheck) {
        insertNode(journeyCheckId, "check", `Journey ${feature.title}`, `Feature journey for ${feature.id}`, {
          feature: feature.id,
          kind: "ui",
          visibility: "visible",
          gate: "feature_journey",
          entry_point: "/",
          input: "",
          expected: "",
          assertion: "feature journey",
          journey_steps: feature.journey,
          verifies: feature.requirements.map((r) => r.id),
        });
        for (const req of feature.requirements) insertEdge(journeyCheckId, "verifies", req.id);
      }
    }
  }

  for (const task of tasks) {
    insertNode(task.id, "task", task.title, task.title, {
      feature: task.featureId,
      write_scope: [...task.writeScope],
      touches: [...task.touches],
      exports: [...task.exports],
      implements: [...task.requirementIds],
      depends_on: [...(task.dependsOn ?? [])],
      task_type: task.taskType ?? "leaf",
    });
  }
  for (const task of tasks) {
    for (const reqId of task.requirementIds) insertEdge(task.id, "implements", reqId);
    for (const dep of task.dependsOn ?? []) insertEdge(task.id, "depends_on", dep);
  }

  const heldBackByFeature = new Map<string, HeldBackCase[]>();
  for (const check of checks) {
    if (check.visibility === "held_back") {
      const list = heldBackByFeature.get(check.featureId) ?? [];
      list.push({
        checkId: check.id,
        requirementIds: [...check.requirementIds],
        input: check.input,
        expected: check.expected,
        ruleId: check.ruleId ?? null,
        diversity: check.diversity ?? "boundary",
        kind: check.kind,
        entryPoint: check.entryPoint,
        ...(check.exportName ? { exportName: check.exportName } : {}),
        assertion: check.assertion,
      });
      heldBackByFeature.set(check.featureId, list);
      continue;
    }
    const matchingFeature = app.features.find((f) => f.id === check.featureId);
    insertNode(check.id, "check", `Check ${check.id}`, check.assertion, {
      feature: check.featureId,
      kind: check.kind,
      visibility: "visible",
      entry_point: check.entryPoint,
      ...(check.exportName ? { export: check.exportName } : {}),
      input: check.input,
      expected: check.expected,
      assertion: check.assertion,
      verifies: [...check.requirementIds],
      ...(check.gate ? { gate: check.gate } : {}),
      ...(check.journeySteps
        ? { journey_steps: check.journeySteps }
        : check.gate === "feature_journey" && matchingFeature?.journey
          ? { journey_steps: matchingFeature.journey }
          : {}),
    });
    for (const reqId of check.requirementIds) insertEdge(check.id, "verifies", reqId);
  }

  if (heldBackByFeature.size > 0) {
    const store = new HiddenCheckPoolStore(FeaturePlanDatabase.fromState(db));
    for (const [featureId, cases] of heldBackByFeature) {
      store.commit(cases, featureId, now);
    }
  }
}

function plannedUiChecksFromDb(db: ProjectStateDb): UiCheckSpec[] {
  const rows = db.writer
    .prepare("SELECT fields FROM nodes WHERE kind = 'check' AND status = 'active'")
    .all([]) as Array<{ fields?: unknown }>;
  const checks: UiCheckSpec[] = [];
  for (const row of rows) {
    let fields: Record<string, unknown>;
    try {
      fields = (typeof row.fields === "string" ? JSON.parse(row.fields) : (row.fields ?? {})) as Record<string, unknown>;
    } catch {
      continue;
    }
    const entryPoint = typeof fields.entry_point === "string" ? fields.entry_point : "";
    if (
      fields.kind !== "ui" ||
      fields.sealed === true ||
      fields.visibility === "held_back" ||
      classifyEntryPoint(entryPoint, "browser") !== "ui_selector" ||
      entryPoint === "" ||
      // Journey-only synthetic checks (with journey_steps and no assertion/expected) are run by runJourneys, not screen checks.
      (fields.gate === "feature_journey" && fields.assertion === "feature journey")
    ) {
      continue;
    }
    checks.push({
      entryPoint,
      assertion: typeof fields.assertion === "string" ? fields.assertion : "",
      ...(typeof fields.expected === "string" ? { expected: fields.expected } : {}),
    });
  }
  return checks;
}

function toPlannedTaskRows(tasks: readonly BenchmarkTask[]): PlannedTaskRow[] {
  return tasks.map((task) => ({
    taskId: task.id,
    featureId: task.featureId,
    title: task.title,
    text: task.title,
    writeScope: [...task.writeScope],
    touches: [...task.touches],
    exports: [...task.exports],
    implementsRequirementIds: [...task.requirementIds],
    dependsOn: [...(task.dependsOn ?? [])],
    state: "ACCEPTED",
    taskType: task.taskType ?? "leaf",
  }));
}

function isHelpfulForRepair(messages: readonly string[]): boolean {
  const combined = messages.join("\n").trim();
  if (combined.length < 15) return false;
  // Helpful if it names a file/line, HTTP/JS/TS/SQL error, assertion/expected mismatch, journey step, selector, or rule id.
  return (
    /(?:\.[mc]?[jt]sx?|\.html|\.css|\.sql|package\.json)(?::\d+)?/i.test(combined) ||
    /\b(?:step \d+ of \d+|HTTP [45]\d\d|error TS\d+|rule X-\d+|check\d+\.|ast\.|SyntaxError|ReferenceError|TypeError|AssertionError|expected|observed|not on \/|never appeared|did not start|broken image|SQL|migration|secret|console error|uncaught|failed|missing)\b/i.test(
      combined,
    )
  );
}

/** Shared non-closing wrapper around a single real Chromium instance so 97 cases do not churn browser processes. */
export interface BenchmarkBrowserSession {
  readonly browser: AuditBrowser;
  close(): Promise<void>;
}

export async function openBenchmarkBrowserSession(): Promise<BenchmarkBrowserSession> {
  const real = await launchAuditBrowser();
  const nonClosing: AuditBrowser = {
    newContext: (opts) => real.newContext(opts),
    close: async () => undefined,
  };
  return {
    browser: nonClosing,
    close: () => real.close(),
  };
}

/** Runs EF's real verification stages against one base app or variant inside a temp workspace. */
export async function runBenchmarkCase(input: {
  readonly app: BenchmarkApp;
  readonly variant: BenchmarkVariant | null;
  readonly browserSession: BenchmarkBrowserSession;
}): Promise<VariantRunRecord> {
  const startedAll = Date.now();
  const { variant, browserSession } = input;
  // `planned`: the journeys the current planner rules ask for (planned-journeys.ts) instead of the old ones.
  const app = process.env.EF_BENCH_JOURNEYS === "planned" ? withPlannedJourneys(input.app) : input.app;
  const caseId = variant?.id ?? `base-${app.id}`;
  const split = variant?.split ?? "base";
  const category = variant?.category ?? "base";
  const title = variant?.title ?? `Clean baseline: ${app.name}`;
  const patch = variant ? variant.patch(app) : null;
  const { files: finalFiles, tasks, checks } = applyVariantPatch(app, patch);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `ef-vp-${caseId.replace(/[^A-Za-z0-9_-]/g, "")}-`));
  const repoDir = path.join(tmpRoot, "repo");
  const baseSlot = path.join(tmpRoot, "base-slot");
  const checkoutDir = path.join(tmpRoot, "checkout");
  const dataDir = path.join(tmpRoot, "data");
  const sandboxDir = path.join(tmpRoot, "sandbox");
  const mergeSlotDirs: string[] = [];

  let stateDb: ProjectStateDb | null = null;
  let sandbox: CheckSandbox | null = null;
  let gate: CombinedRegressionGate | null = null;

  const stages: StageVerdict[] = [];

  try {
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(baseSlot, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(sandboxDir, { recursive: true });

    // 1. Initialize real git repo: main = baseFiles (baseSha), harness/integration = finalFiles (headSha).
    gitSync(repoDir, ["init", "-q", "-b", "main"]);
    gitSync(repoDir, ["config", "core.autocrlf", "false"]);
    fs.appendFileSync(path.join(repoDir, ".git", "info", "exclude"), "\nnode_modules/\ndist/\n", "utf8");
    writeFilesTree(repoDir, app.baseFiles);
    gitSync(repoDir, ["add", "-A"]);
    gitSync(repoDir, ["commit", "-q", "-m", "base"]);
    const baseSha = gitSync(repoDir, ["rev-parse", "HEAD"]);

    gitSync(repoDir, ["checkout", "-q", "-b", "harness/integration"]);
    cleanFilesTree(repoDir);
    writeFilesTree(repoDir, finalFiles);
    gitSync(repoDir, ["add", "-A"]);
    gitSync(repoDir, ["commit", "-q", "--allow-empty", "-m", `candidate ${caseId}`]);
    const headSha = gitSync(repoDir, ["rev-parse", "HEAD"]);
    // Keep repo HEAD on main (baseSha) so staticRuleViolations merge-base(HEAD, headSha) equals baseSha.
    gitSync(repoDir, ["checkout", "-q", "main"]);

    // Checkout worktree at headSha + copy baseFiles into baseSlot.
    gitSync(repoDir, ["worktree", "add", "--detach", "-q", checkoutDir, headSha]);
    writeFilesTree(baseSlot, app.baseFiles);
    linkOfflineDependencies(checkoutDir, app.deps, finalFiles);
    linkOfflineDependencies(baseSlot, app.deps, app.baseFiles);

    // Optional isolated feature checkouts for mergeScenario variants.
    const isolatedFeatureCheckouts = new Map<string, string>();
    if (patch?.mergeScenario) {
      for (const [featureId, overrideFiles] of [
        [patch.mergeScenario.earlierFeatureId, patch.mergeScenario.earlierFiles],
        [patch.mergeScenario.laterFeatureId, patch.mergeScenario.laterFiles],
      ] as const) {
        const dir = path.join(tmpRoot, `iso-${featureId}`);
        fs.mkdirSync(dir, { recursive: true });
        const isoFiles = { ...app.files, ...overrideFiles };
        writeFilesTree(dir, isoFiles);
        linkOfflineDependencies(dir, app.deps, isoFiles);
        isolatedFeatureCheckouts.set(featureId, dir);
        mergeSlotDirs.push(dir);
      }
    }

    // 2. Open and seed real ProjectStateDb.
    stateDb = openProjectStateDb({
      projectId: caseId,
      rootDir: dataDir,
      appVersion: "0.1.0",
      logger: silentLogger,
    });
    seedStateDb(stateDb, app, tasks, checks);

    const fastIsolation = new WorktreeIsolationSelector({ hardening: null, guard: null });
    sandbox = createCheckSandbox({
      dataDir: sandboxDir,
      projectId: caseId,
      isolation: fastIsolation,
      tierProvider: "worktree",
    });

    const workspaceFiles: WorkspaceFile[] = Object.entries(finalFiles).map(([p, content]) => ({
      path: p,
      content,
    }));

    // =========================================================================
    // STAGE 1: task_static_audit (createBuildAuditRunner + verifierLeafAudit)
    // =========================================================================
    {
      const t0 = Date.now();
      const auditRunner = createBuildAuditRunner();
      const messages: string[] = [];
      let passed = true;
      for (const task of tasks) {
        const changedFiles: ChangedFile[] = [];
        for (const rel of task.writeScope) {
          const beforeText = app.baseFiles[rel] ?? "";
          const afterText = finalFiles[rel] ?? "";
          const existedBefore = rel in app.baseFiles;
          const existsAfter = rel in finalFiles;
          if (!existedBefore && !existsAfter) continue;
          changedFiles.push({
            path: rel,
            status: !existedBefore ? "added" : !existsAfter ? "deleted" : "modified",
            beforeText,
            afterText,
          });
        }
        const report = auditRunner.runLeafStaticAudit(
          verifierLeafAudit({
            taskId: task.id,
            featureId: task.featureId,
            candidateRef: headSha,
            writeScope: [...task.writeScope],
            files: changedFiles,
            workspaceFiles,
            vaultSecrets: [],
            visibleExampleLiterals: exampleInputs(checks.filter((check) => check.featureId === task.featureId)),
          }),
        );
        if (!report.passed) {
          passed = false;
          for (const finding of report.findings.filter((f) => f.severity === "hard")) {
            messages.push(`[${task.id}] ${finding.ruleId} ${finding.file}:${String(finding.line)} ${finding.message}`);
          }
        }
      }
      stages.push({
        stage: "task_static_audit",
        ran: true,
        passed,
        messages,
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // STAGE 2: task_red_before_green (collectAcceptancePlan + proveRedBeforeGreen)
    // =========================================================================
    const taskPlans = new Map<string, ReturnType<typeof collectAcceptancePlan>>();
    {
      const t0 = Date.now();
      const messages: string[] = [];
      let passed = true;
      for (const task of tasks) {
        const plan = collectAcceptancePlan({
          stateDb,
          taskId: task.id,
          featureId: task.featureId,
          requirementIds: [...task.requirementIds],
          writeScope: [...task.writeScope],
          taskType: task.taskType ?? "leaf",
          phase: "task",
        });
        taskPlans.set(task.id, plan);
        const rbg = await proveRedBeforeGreen({
          checks: plan.checks,
          runner: sandbox.runner,
          baseCheckoutPath: baseSlot,
          attemptId: `rbg-${task.id}`,
        });
        removeContractStubs(baseSlot, rbg.stubs);
        if (!rbg.ok) {
          passed = false;
          messages.push(`[${task.id}] red-before-green ${rbg.reason} (${rbg.checkId ?? "none"}): ${rbg.detail}`);
        }
      }
      stages.push({
        stage: "task_red_before_green",
        ran: true,
        passed,
        messages,
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // STAGE 3: task_clean_verify (typeErrors + CleanVerifierRunner)
    // =========================================================================
    {
      const t0 = Date.now();
      const messages: string[] = [];
      let passed = true;
      for (const task of tasks) {
        const plan = taskPlans.get(task.id)!;
        const taskCheckout = isolatedFeatureCheckouts.get(task.featureId) ?? checkoutDir;
        const taskFiles: Record<string, string> =
          patch?.mergeScenario && task.featureId === patch.mergeScenario.earlierFeatureId
            ? { ...app.files, ...patch.mergeScenario.earlierFiles }
            : patch?.mergeScenario && task.featureId === patch.mergeScenario.laterFeatureId
              ? { ...app.files, ...patch.mergeScenario.laterFiles }
              : finalFiles;
        const changedFiles: ChangedFile[] = [];
        for (const rel of task.writeScope) {
          const beforeText = app.baseFiles[rel] ?? "";
          const afterText = taskFiles[rel] ?? "";
          const existedBefore = rel in app.baseFiles;
          const existsAfter = rel in taskFiles;
          if (!existedBefore && !existsAfter) continue;
          changedFiles.push({
            path: rel,
            status: !existedBefore ? "added" : !existsAfter ? "deleted" : "modified",
            beforeText,
            afterText,
          });
        }
        const taskWorkspaceFiles: WorkspaceFile[] = Object.entries(taskFiles).map(([p, content]) => ({
          path: p,
          content,
        }));

        const blobs = new Map<string, Uint8Array>();
        const cas: CasBlobStorePort = {
          async get(digest) {
            return blobs.get(digest) ?? null;
          },
          async put(bytes) {
            const digest = sha256Hex(bytes);
            blobs.set(digest, bytes);
            return digest;
          },
        };
        const runnerBytes = Buffer.from("clean-verifier-runner@1", "utf8");
        const runnerDigest = await cas.put(runnerBytes, { retention: "evidence", label: "runner" });
        const configBytes = Buffer.from(canonicalJson({ taskId: task.id }), "utf8");
        const configDigest = await cas.put(configBytes, { retention: "evidence", label: "config" });
        const verificationChecks: readonly AcceptanceCheckSpec[] = plan.checks;
        const expectationDoc: ExpectationDocument = {
          checks: verificationChecks.map((spec) => ({
            checkId: spec.checkId,
            checkVersion: spec.checkVersion,
            input: { taskId: task.id },
            expected: spec.legacy === true ? { ok: true } : spec.expected,
          })),
          binders: [],
        };
        const sealedBytes = sealExpectationDocument(expectationDoc);
        const expectationDigest = await cas.put(sealedBytes, {
          retention: "evidence",
          label: `expectation:${task.id}`,
        });
        const dispatch: DispatchFingerprint = {
          runnerSha256: sha256Hex(runnerBytes),
          commandSha256: sha256Hex(canonicalJson([])),
          configSha256: sha256Hex(configBytes),
          expectationsSha256: sha256Hex(sealedBytes),
          pinnedCommand: [],
          runnerDigest,
          configDigest,
          expectationDigest,
        };
        const requiredChecks: RequiredCheckRef[] = verificationChecks.map((spec) => ({
          checkId: spec.checkId,
          checkVersion: spec.checkVersion,
          requirementId: spec.requirementId,
          visibility: spec.visibility === "sealed" ? "held_back" : "visible",
          ruleId: null,
          surface: "unit",
          flaky: false,
        }));
        const statePort: CheckResultsPort = {
          async readAttemptLease(id): Promise<AttemptLeaseView> {
            return { attemptId: id, ttlMs: 30 * 60_000, submissionPending: true, epoch: 1, state: "CLEAN_VERIFY" };
          },
          async listRequiredChecks() {
            return requiredChecks;
          },
          async insertCheckResult() {
            return undefined;
          },
        };
        const slots: WorktreeSlotManagerPort = {
          async checkoutImmutable(req) {
            return {
              slotId: `verify-${task.id}`,
              commitSha: req.commitSha,
              worktreePath: taskCheckout,
              kind: "verifier",
            };
          },
          async attachLockedDependencies() {
            return undefined;
          },
          async release() {
            return undefined;
          },
        };
        const environments: TestEnvOrchestratorPort = {
          async provision(req) {
            return {
              id: `env-${task.id}-${req.replay ? "replay" : "primary"}`,
              tier: req.tier,
              isolatedFromAttemptId: req.isolatedFromAttemptId,
              vars: () => ({}),
              destroy: async () => undefined,
            };
          },
        };
        const enginePort: HarnessRunEnginePort = {
          async runPinned(req) {
            const raw = await sandbox!.engine.executeSandboxedCommand({
              attemptId: `pinned-${req.attemptId}`.replace(/[^A-Za-z0-9._-]+/g, "-"),
              worktreePath: req.cwd,
              command: req.command,
              timeoutMs: 30_000,
              priority: "verifier",
            });
            return {
              exitCode: raw.exitCode,
              reporterBody: raw.stdoutSummary,
              trace: Buffer.from(raw.stdoutSummary, "utf8"),
              log: Buffer.from(raw.stderrSummary, "utf8"),
            };
          },
        };
        const completenessGate = bindCompletenessGate(createBuildAuditRunner(), (req) =>
          verifierLeafAudit({
            taskId: req.taskId,
            featureId: task.featureId,
            candidateRef: req.commitSha,
            writeScope: [...task.writeScope],
            files: changedFiles,
            workspaceFiles: taskWorkspaceFiles,
            vaultSecrets: [],
            visibleExampleLiterals: exampleInputs(checks.filter((check) => check.featureId === task.featureId)),
          }),
        );
        const runner = new CleanVerifierRunner({
          slots,
          environments,
          engine: enginePort,
          gate: completenessGate,
          cas,
          state: statePort,
          now: () => Date.now(),
        });
        const specsById = new Map(verificationChecks.map((spec) => [spec.checkId, spec]));
        const checkDiagnostics: string[] = [];
        const unitAdapter: SurfaceVerifierAdapter = {
          id: "oracle-surface",
          supports: () => true,
          collect: async (collectInput) => {
            const results = [];
            const typed = await typeErrors(
              collectInput.checkoutPath,
              changedFiles.map((f) => f.path),
              commandIn(sandbox!, collectInput.checkoutPath, `typecheck-${task.id}`),
            );
            if (typed !== "") {
              checkDiagnostics.push(`[${task.id}] typecheck: ${typed}`);
            }
            for (const chk of collectInput.checks) {
              const spec = specsById.get(chk.checkId);
              if (!spec) continue;
              const executed = await sandbox!.runner.run({
                attemptId: `verify-${task.id}`,
                checkoutPath: collectInput.checkoutPath,
                spec,
              });
              const pass = executed.status === "pass" && typed === "";
              if (!pass) {
                checkDiagnostics.push(
                  `[${task.id}] check ${executed.checkId} (${spec.entryPoint}) failed: ${String(executed.failure ?? "assertion")} ${executed.detail ?? ""} (expected=${JSON.stringify(executed.expected)}, observed=${JSON.stringify(executed.observed)})`,
                );
              }
              results.push({
                checkId: chk.checkId,
                observed:
                  spec.legacy === true
                    ? { ok: pass }
                    : pass || executed.status !== "pass"
                      ? executed.observed
                      : { ok: false },
                hasObserved: true,
                reporterStatus: pass ? ("pass" as const) : ("fail" as const),
                signals: null,
                trace: Buffer.from(executed.stdout, "utf8"),
                log: Buffer.from(`${executed.stderr}\n${executed.detail ?? ""}`, "utf8"),
              });
            }
            return results;
          },
        };
        runner.registerSurfaceVerifier(unitAdapter);

        const outcome = await runner.verifyCandidate({
          taskId: task.id,
          attemptId: `attempt-${task.id}`,
          commitSha: headSha,
          artifactDigest: `sha256:${sha256Hex(headSha)}`,
          workerWorktreePath: path.join(tmpRoot, "worker-unused"),
          workerWorktreeId: `worker-${task.id}`,
          dependencyLockDigest: `lock:${sha256Hex("none")}`,
          elapsedMs: 100,
          sandboxTier: 0,
          workerLocalCheckIds: [],
          inScopeRuleIds: CROSS_CUTTING_RULE_IDS.filter(() => false),
          dispatch,
        });
        if (!outcome.accepted) {
          passed = false;
          if (checkDiagnostics.length > 0) {
            messages.push(...checkDiagnostics);
          } else {
            const failedChecks = outcome.checks
              .filter((c) => c.status !== "pass")
              .map((c) => `${c.checkId}:${c.status}`);
            const summary =
              outcome.workerFacing.summary ||
              failedChecks.join(", ") ||
              (!outcome.staticAuditPassed ? "static audit failed" : String(outcome.attribution ?? "rejected"));
            messages.push(`[${task.id}] clean-verify rejected: ${summary}`);
          }
        }
      }
      stages.push({
        stage: "task_clean_verify",
        ran: true,
        passed,
        messages,
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // STAGE 4: merge_regression_gate (feature landing checks + CombinedRegressionGate)
    // =========================================================================
    {
      const t0 = Date.now();
      const messages: string[] = [];
      let passed = true;

      // Feature landing non-browser checks on the merged checkout (matches build-coordinator-merge.ts).
      for (const feature of app.features) {
        const featureTasks = tasks.filter((t) => t.featureId === feature.id);
        const first = featureTasks[0];
        if (!first) continue;
        const plan = collectAcceptancePlan({
          stateDb,
          taskId: first.id,
          featureId: feature.id,
          requirementIds: [...new Set(featureTasks.flatMap((t) => t.requirementIds))],
          phase: "feature_landing",
        });
        for (const spec of plan.checks) {
          if (isScreenCheck(spec)) continue;
          const run = await sandbox.runner.run({
            attemptId: `land-${feature.id}`,
            checkoutPath: checkoutDir,
            spec,
          });
          if (run.status !== "pass") {
            passed = false;
            messages.push(
              `[${feature.id}] landing check ${spec.checkId} (${spec.entryPoint}) failed: ${String(run.failure ?? "assertion")} ${run.detail ?? ""}`,
            );
          }
        }
      }

      // Real CombinedRegressionGate (typecheck, lintTree/auditText, build, migrations, *.test.* suite, auditDiff/secrets/gitleaks/safety).
      gate = new CombinedRegressionGate({
        telemetryDbPath: path.join(sandboxDir, "mq-telemetry.db"),
        artifactRoot: path.join(sandboxDir, "mq-artifacts"),
        evidenceRoot: path.join(sandboxDir, "mq-evidence"),
        isolation: fastIsolation,
      });
      const gateResult = await gate.run({
        repo: repoDir,
        worktree: checkoutDir,
        baseSha,
        headSha,
      });
      if (!gateResult.ok) {
        passed = false;
        for (const fail of gateResult.failingChecks) {
          messages.push(`[merge-gate:${fail.step}] ${fail.id}: ${fail.trace.slice(0, 400)}`);
        }
      }
      stages.push({
        stage: "merge_regression_gate",
        ran: true,
        passed,
        messages,
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // STAGE 5: final_layer_a (DeterministicRepoAuditor matching build-coordinator-final-audit.ts)
    // =========================================================================
    let layerAFindings: ConfirmedFinding[] = [];
    let layerAPassed = true;
    {
      const t0 = Date.now();
      const snapshot = await readCheckoutSnapshot(NO_COORDINATOR, checkoutDir);
      const auditor = new DeterministicRepoAuditor({
        fixCostUnits: 1n,
        staticAudit: bindCompletenessGateStaticAudit(createFinalAuditRunner(false), {
          fixCostUnits: 1n,
          entryPoints: [snapshot.entryFile],
        }),
      });
      const pkgJsonPath = path.join(checkoutDir, "package.json");
      let pkgScripts: Record<string, string> = {};
      if (fs.existsSync(pkgJsonPath)) {
        try {
          pkgScripts = (JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
        } catch {
          pkgScripts = {};
        }
      }
      const scriptNameFor = (kind: "production_build" | "typecheck" | "lint"): string | null => {
        if (kind === "production_build") return typeof pkgScripts.build === "string" ? "build" : null;
        if (kind === "typecheck") return typeof pkgScripts.typecheck === "string" ? "typecheck" : null;
        return typeof pkgScripts.lint === "string" ? "lint" : null;
      };
      const checkRunner: CheckRunnerPort = {
        async run(kind) {
          const script = scriptNameFor(kind);
          if (!script && kind === "typecheck") {
            const errors = await typeErrors(checkoutDir, null, commandIn(sandbox!, checkoutDir, `final-audit-typecheck`));
            return { passed: errors === "", detail: errors === "" ? "no type errors" : errors };
          }
          if (!script) {
            return { passed: true, detail: `no ${kind} script configured in package.json` };
          }
          const pnpmCmd = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
          const execResult = await new Promise<{ readonly exitCode: number; readonly output: string }>((resolve) => {
            const child = spawn(pnpmCmd, ["run", script], {
              cwd: checkoutDir,
              shell: process.platform === "win32",
              windowsHide: true,
              stdio: ["ignore", "pipe", "pipe"],
              timeout: 60_000,
            });
            let out = "";
            const keep = (chunk: Buffer) => {
              out = `${out}${chunk.toString("utf8")}`.slice(-4000);
            };
            child.stdout?.on("data", keep);
            child.stderr?.on("data", keep);
            child.on("error", (err) => resolve({ exitCode: 1, output: err.message }));
            child.on("close", (code) => resolve({ exitCode: code ?? 1, output: out.trim() }));
          });
          return {
            passed: execResult.exitCode === 0,
            detail: execResult.output || `${script} exited with ${execResult.exitCode}`,
          };
        },
      };
      const layerAChecks = [
        await auditor.staticAuditCheck(snapshot),
        await auditor.secretScanCheck(snapshot),
        auditor.migrationCheck(snapshot),
        auditor.envExampleCheck(snapshot),
        await auditor.commandCheck("production_build", checkRunner),
        await auditor.commandCheck("typecheck", checkRunner),
        await auditor.commandCheck("lint", checkRunner),
      ];
      const report = combineLayerA(layerAChecks);
      layerAPassed = report.passed;
      layerAFindings = [...report.findings];
      const blockingA = layerAFindings.filter(
        (f) => !f.advisory && (f.severity === "critical" || f.severity === "high"),
      );
      const passed = layerAPassed && blockingA.length === 0;
      const messages = passed
        ? []
        : blockingA.map(
            (f) => `[layer-a:${f.code}] ${f.filePath ?? ""}${f.lineStart ? `:${String(f.lineStart)}` : ""} ${f.detail}`,
          );
      stages.push({
        stage: "final_layer_a",
        ran: true,
        passed,
        messages,
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // STAGE 6: final_layer_b (REAL runLayerBAudit with real Playwright browser)
    // =========================================================================
    let layerBFindings: ConfirmedFinding[] = [];
    let layerBSummary: {
      readonly ran: boolean;
      readonly skipped: boolean;
      readonly reason: string;
      readonly screenshots?: readonly { readonly route: string; readonly viewport: number; readonly path: string; readonly ok: boolean }[];
      readonly routesChecked?: number;
    } = { ran: false, skipped: true, reason: "not run" };
    {
      const t0 = Date.now();
      const store = FinalAuditStore.fromState(stateDb);
      const runId = store.beginRun(caseId);
      const screenshotDir = path.join(dataDir, "audit-screenshots", runId);
      const sharedPort = createPlaywrightBrowserPort({
        screenshotDir,
        launch: async () => browserSession.browser,
      });
      try {
        const uiChecks = plannedUiChecksFromDb(stateDb);
        const layerBResult = await runLayerBAudit(
          NO_COORDINATOR,
          store as FinalAuditStoreType,
          runId,
          app.projectKind,
          { finalAuditPorts: { browser: sharedPort } },
          { checkoutPath: checkoutDir, dataDir, checks: uiChecks },
        );
        layerBFindings = [...layerBResult.findings];
        layerBSummary = {
          ...layerBResult.summary,
          screenshots: sharedPort.screenshots(),
        };
      } finally {
        await sharedPort.dispose();
        store.close();
      }
      const blockingB = layerBFindings.filter(
        (f) => !f.advisory && (f.severity === "critical" || f.severity === "high"),
      );
      stages.push({
        stage: "final_layer_b",
        ran: layerBSummary.ran,
        passed: blockingB.length === 0,
        ...(layerBSummary.skipped ? { skippedReason: layerBSummary.reason } : {}),
        messages: blockingB.map((f) => `[layer-b:${f.code}] ${f.detail}`),
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // STAGE 7: final_journeys (REAL readFeatureJourneys + runJourneys + behaviourReport)
    // =========================================================================
    let journeyResults: Awaited<ReturnType<typeof runJourneys>> = [];
    let behaviour: ReturnType<typeof behaviourReport>;
    {
      const t0 = Date.now();
      const journeys = readFeatureJourneys(stateDb);
      journeyResults = await runJourneys({
        journeys,
        checkoutPath: checkoutDir,
        stateDir: path.join(dataDir, "journey-jobs"),
        ports: { launch: async () => browserSession.browser },
      });
      behaviour = behaviourReport(
        journeys,
        new Map(journeyResults.map((j) => [j.featureId, j])),
        contractOnlyTasks(stateDb, toPlannedTaskRows(tasks)),
      );
      const failed = journeyResults.filter((j) => j.status === "failed");
      const tested = journeyResults.filter((j) => j.status !== "not_tested");
      const notTested = journeyResults.filter((j) => j.status === "not_tested");
      stages.push({
        stage: "final_journeys",
        ran: tested.length > 0,
        passed: failed.length === 0,
        ...(tested.length === 0 && notTested.length > 0
          ? { skippedReason: notTested.map((j) => `${j.featureId}: ${j.detail}`).join("; ") }
          : {}),
        messages: failed.map((j) => `[journey:${j.featureId}] Using "${j.title}" failed at ${j.detail}`),
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // STAGE 8: final_static_rules (REAL staticRuleViolations)
    // =========================================================================
    let ruleViolations: Awaited<ReturnType<typeof staticRuleViolations>> = [];
    let discounted: Awaited<ReturnType<typeof discountProblems>> = [];
    {
      const t0 = Date.now();
      ruleViolations = await staticRuleViolations({
        stateDb,
        repo: repoDir,
        checkout: checkoutDir,
        head: headSha,
      });
      discounted = await discountProblems({ stateDb, checkoutPath: checkoutDir, sandbox });
      stages.push({
        stage: "final_static_rules",
        ran: true,
        passed: ruleViolations.length === 0 && discounted.length === 0,
        messages: [
          ...ruleViolations.map((v) => `[rule:${v.ruleId}] ${v.file}:${String(v.line)} ${v.problem}`),
          ...discounted.map((d) => `[discount] ${d.file}: ${d.problem}`),
        ],
        durationMs: Date.now() - t0,
      });
    }

    // =========================================================================
    // Aggregate Verdict + Real User-Facing Summary (readBuildSummary)
    // =========================================================================
    const failingStages = stages.filter((s) => !s.passed);
    const caught = failingStages.length > 0;
    const caughtBy = failingStages.map((s) => s.stage);
    const allMessages = failingStages.flatMap((s) => s.messages);
    const message = allMessages.join("\n");

    const blockingAuditCount =
      layerAFindings.filter((f) => !f.advisory && (f.severity === "critical" || f.severity === "high")).length +
      layerBFindings.filter((f) => !f.advisory && (f.severity === "critical" || f.severity === "high")).length +
      journeyResults.filter((j) => j.status === "failed").length +
      ruleViolations.length +
      discounted.length;

    const buildSummary = readBuildSummary({
      status: caught ? "failed" : "completed",
      acceptedTaskIds: caught ? [] : tasks.map((t) => t.id),
      failedTaskIds: [],
      unlandedFeatures: {},
      needsInstall: false,
      hasRunCommand: app.projectKind !== "cli_tool",
      behaviour,
      finalAudit: {
        ran: true,
        blockingFindingCount: blockingAuditCount,
        layerA: { passed: layerAPassed, findingCount: layerAFindings.length },
        layerB: layerBSummary,
        screenshots: layerBSummary.screenshots,
        routesChecked: layerBSummary.routesChecked,
      },
    });
    const hasIssues =
      buildSummary.status !== "completed" ||
      buildSummary.failed.length > 0 ||
      buildSummary.notIncluded.length > 0;
    const userFacingTitle = hasIssues
      ? "Build finished with issues"
      : buildSummary.notTried
        ? "Code written, app not tried"
        : "Your app is ready";

    return {
      id: caseId,
      appId: app.id,
      split,
      category,
      title,
      caught,
      caughtBy,
      message,
      helpfulForRepair: caught ? isHelpfulForRepair(allMessages) : false,
      durationMs: Date.now() - startedAll,
      userFacingTitle,
      userFacingAuditLine: buildSummary.audit,
      notTestedFeatures: behaviour.notTested.length,
      contractOnlyTasks: behaviour.contractOnlyTasks,
      stages,
    };
  } finally {
    gate?.close();
    sandbox?.engine.close();
    stateDb?.close();
    try {
      gitSync(repoDir, ["worktree", "remove", "--force", checkoutDir]);
    } catch {
      // Fall through to recursive cleanup.
    }
    for (const dir of mergeSlotDirs) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
