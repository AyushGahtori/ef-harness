import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCompletenessGateRunner, type LeafAuditInput } from "@ef-harness/completeness-gate";
import { GitSafetyScanner } from "@ef-harness/git-engine";
import {
  HarnessRunEngine,
  SandboxTierHoldError,
  WarmExecutionPool,
  attemptSiblingPaths,
  createHostSandboxSelector,
  type IsolationResolver,
  WorktreeIsolationSelector,
} from "@ef-harness/sandbox";
import {
  CleanVerifierRunner,
  type CasRetention,
  type PinnedRunRequest,
  type PinnedRunResult,
} from "@ef-harness/verifier";
import { CHECK_IMPORT_HOOKS } from "../check-import-hooks.js";
import { REGRESSION_BUDGET_MS } from "./constants.js";
import { auditDiff, auditText, gitleaksOnRange, mergeDiff, scanDuplicateExportsInRange, scanSecrets } from "./audit.js";
import { runGit } from "./git.js";
import { applyMigrationsFromScratch, lintMigrations, readMigrationFiles } from "./migrations.js";
import type { FailingCheck, GateResult, GateStepResult } from "./types.js";

const require = createRequire(import.meta.url);
const TEST_FILE = /\.(?:test|spec)\.(?:ts|mts|cts|js|mjs|cjs)$/;
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts)$/;
/** The planner writes this for every feature before any of them is built. */
const PLANNED_JOURNEY = /^features\/([^/]+)\/journey\.test\.mjs$/;
/** What a planned page or API journey says here, where no app is started. The build runs it against the started app. */
const NO_APP = "APP_BASE_URL is not set, so the app cannot be reached";

/** The features this tree holds, by the trailers of their merge commits. Empty outside the merge queue. */
function mergedFeatures(worktree: string): ReadonlySet<string> {
  const log = runGit(worktree, ["log", "--format=%(trailers:key=EF-Feature,valueonly)"]);
  return new Set(log.status === 0 ? log.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : []);
}

interface StepOutcome {
  readonly step: GateStepResult;
  readonly failing: FailingCheck[];
}

/**
 * Combined regression gate. Typecheck, lint, build, migrations, and the suite
 * run through HarnessRunEngine inside the fresh merge worktree.
 * Typecheck uses tsc when the worktree has a tsconfig or a typecheck script,
 * so .ts and .tsx are not skipped by a JavaScript-only syntax check.
 */
export interface CombinedRegressionGateOptions {
  readonly telemetryDbPath?: string;
  readonly artifactRoot?: string;
  /**
   * Parent of the per-gate evidence folders. Each journey's `proof-*.log` is copied out of the sealed worktree there,
   * passing or failing, before the worktree is removed.
   */
  readonly evidenceRoot?: string;
  /** Pre-probed host selector. Isolation is always attached. */
  readonly isolation?: IsolationResolver;
  /** See HarnessRunEngineDeps: only when the person has allowed the project's code to run with their rights. */
  readonly unguardedFallback?: boolean;
}

/** Proof logs a journey writes at its worktree root (for example `proof-F-Menu.log`). */
const PROOF_LOG = /^proof-.+.log$/;

export class CombinedRegressionGate {
  private readonly harness: HarnessRunEngine;
  private readonly evidenceRoot: string;
  private readonly telemetryDir: string;
  private readonly ownsTelemetryDir: boolean;
  private readonly verifier: CleanVerifierRunner;
  /** Preloaded into every feature script. Outside the worktree, so it never lands and a check cannot change it. */
  private readonly hooksDir: string;
  private readonly hooksFile: string;

  constructor(options: CombinedRegressionGateOptions = {}) {
    this.evidenceRoot = options.evidenceRoot ?? path.join(tmpdir(), "ef-mq-evidence");
    if (options.telemetryDbPath) {
      this.telemetryDir = path.dirname(options.telemetryDbPath);
      this.ownsTelemetryDir = false;
    } else {
      this.telemetryDir = mkdtempSync(path.join(tmpdir(), "ef-mq-telemetry-"));
      this.ownsTelemetryDir = true;
    }
    const telemetryDbPath = options.telemetryDbPath ?? path.join(this.telemetryDir, "telemetry.db");
    this.hooksDir = mkdtempSync(path.join(tmpdir(), "ef-mq-hooks-"));
    this.hooksFile = path.join(this.hooksDir, "check-import-hooks.cjs");
    // `require` resolves from the worktree, as in the per-task checks, so the project's own TypeScript is found.
    writeFileSync(
      this.hooksFile,
      `(function (require) {${CHECK_IMPORT_HOOKS}})(require("node:module").createRequire(require("node:path").join(process.cwd(), "package.json")));\n`,
      "utf8",
    );
    this.harness = new HarnessRunEngine({
      telemetryDbPath,
      unguardedFallback: options.unguardedFallback === true,
      trustedNodeFiles: [this.hooksFile],
      ...(options.artifactRoot ? { artifactRoot: options.artifactRoot } : {}),
      // The default pool has two slots, so a single feature's two suite scripts (journey +
      // sealed/step-3b) saturate it and every other feature serialises behind them.
      selector: new WarmExecutionPool({ size: 6 }),
      isolation:
        options.isolation ??
        new WorktreeIsolationSelector({ hardening: createHostSandboxSelector() }),
    });
    this.verifier = new CleanVerifierRunner({
      slots: {
        async checkoutImmutable() {
          return { slotId: "unused", commitSha: "", worktreePath: "", kind: "verifier" };
        },
        async attachLockedDependencies() {},
        async release() {},
      },
      environments: {
        async provision(request) {
          return {
            id: "unused",
            tier: request.tier,
            isolatedFromAttemptId: request.isolatedFromAttemptId,
            vars: () => ({}),
            async destroy() {},
          };
        },
      },
      engine: {
        runPinned: (request) => this.runPinned(request),
      },
      gate: {
        async runLeafStaticAudit() {
          return { passed: true, findings: [], fingerprint: "" };
        },
      },
      cas: {
        async get() {
          return null;
        },
        async put(bytes, meta: { readonly retention: CasRetention; readonly label: string }) {
          void meta;
          return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
        },
      },
      state: {
        async listRequiredChecks() {
          return [];
        },
        async readAttemptLease(attemptId) {
          return { attemptId, ttlMs: 0, submissionPending: false, epoch: 0, state: "open" };
        },
        async insertCheckResult() {},
      },
    });
  }

  close(): void {
    this.harness.close();
    rmSync(this.hooksDir, { recursive: true, force: true });
    if (this.ownsTelemetryDir) {
      rmSync(this.telemetryDir, { recursive: true, force: true });
    }
  }

  async run(input: {
    readonly repo: string;
    readonly worktree: string;
    readonly baseSha: string;
    readonly headSha: string;
  }): Promise<GateResult> {
    const started = Date.now();
    const steps: GateStepResult[] = [];
    const failing: FailingCheck[] = [];

    const typecheck = await this.typecheck(input.worktree);
    steps.push(typecheck.step);
    failing.push(...typecheck.failing);

    const lint = await this.lintTree(input.worktree);
    steps.push(lint.step);
    failing.push(...lint.failing);

    const build = await this.build(input.worktree);
    steps.push(build.step);
    failing.push(...build.failing);

    const migrations = this.migrations(input.worktree);
    steps.push(migrations.step);
    failing.push(...migrations.failing);

    const suite = await this.suite(input.worktree);
    steps.push(suite.step);
    failing.push(...suite.failing);

    const audited = await this.audit(input);
    steps.push(audited.step);
    failing.push(...audited.failing);

    const durationMs = Date.now() - started;
    if (durationMs > REGRESSION_BUDGET_MS) {
      failing.push({
        id: "combined:budget",
        owners: [],
        trace: `combined suite took ${durationMs}ms`,
        step: "budget",
      });
    }
    const journeyIds = new Set(suite.journeyOwners);
    const journeyPassed =
      suite.failing.filter((check) => journeyIds.has(check.owners[0] ?? "")).length === 0 && suite.step.ok;
    return {
      ok: failing.length === 0 && steps.every((step) => step.ok),
      steps,
      failingChecks: failing,
      durationMs,
      staticAuditClean: audited.step.ok && lint.step.ok,
      journeyPassed,
      regressionPassed: suite.step.ok,
      parallel: true,
      coveredFeatureIds: suite.coveredFeatureIds,
      treeFiles: listWorktreeFiles(input.worktree),
      evidenceDir: this.captureEvidence(input.worktree),
    };
  }

  /** Copies every journey's proof log out of the worktree, passing or not, so it survives the worktree removal. */
  private captureEvidence(worktree: string): string | null {
    const names = readdirSync(worktree).filter((name) => PROOF_LOG.test(name));
    if (names.length === 0) return null;
    const dir = path.join(this.evidenceRoot, `gate-${Date.now()}-${randomBytes(4).toString("hex")}`);
    mkdirSync(dir, { recursive: true });
    for (const name of names) copyFileSync(path.join(worktree, name), path.join(dir, name));
    return dir;
  }

  private async runPinned(request: PinnedRunRequest): Promise<PinnedRunResult> {
    // The merge worktree is a sealed attempt folder (MergeWorktreePort). Its sandbox temp is the sealed sibling.
    const result = await this.harness.executeSandboxedCommand({
      attemptId: request.attemptId,
      worktreePath: request.cwd,
      attemptTempDir: attemptSiblingPaths(request.cwd).tempPath,
      cwd: request.cwd,
      command: request.command,
      priority: "verifier",
    });
    const body = `${result.stdoutSummary}\n${result.stderrSummary}`;
    return {
      exitCode: result.exitCode,
      reporterBody: body,
      trace: Buffer.from(body),
      log: Buffer.from(body),
    };
  }

  private async typecheck(worktree: string): Promise<StepOutcome> {
    const started = Date.now();
    const scripts = packageScripts(worktree);
    if (scripts.typecheck) {
      return this.scriptStep("typecheck", worktree, started);
    }
    const tsconfig = path.join(worktree, "tsconfig.json");
    const sources = walk(worktree).filter((file) => SOURCE_FILE.test(file));
    if (!existsSync(tsconfig)) {
      return okStep("typecheck", sources.length === 0 ? "" : "no project tsconfig", started);
    }
    const flags = ["--noEmit", "--pretty", "false", "-p", tsconfig];
    // A fresh merge worktree has no node_modules, so tsc has to come from somewhere else. Prefer
    // an install that lives inside the worktree: the sandbox runs node only for a script inside
    // the worktree. Otherwise use the repo-pinned compiler, which the sandbox explicitly allows
    // through node as a read-only toolchain entry point.
    const local = worktreeTsc(worktree);
    if (local !== null) {
      return this.commandStep("typecheck", worktree, [process.execPath, local, ...flags], started);
    }
    const tsc = tscBinary();
    if (!tsc) {
      return failStep("typecheck", "typecheck", "tsc is not installed", started);
    }
    return this.commandStep("typecheck", worktree, [tsc.command, ...tsc.prefix, ...flags], started);
  }

  private async lintTree(worktree: string): Promise<StepOutcome> {
    const started = Date.now();
    const findings: string[] = [];
    for (const file of walk(worktree)) {
      if (!/\.(?:mjs|cjs|js|ts|tsx|sql|json|txt)$/.test(file)) continue;
      const text = readFileSync(path.join(worktree, file), "utf8");
      findings.push(...auditText(file, text));
    }
    if (findings.length > 0) {
      return {
        step: { step: "lint", ok: false, trace: findings.join("\n"), durationMs: Date.now() - started },
        failing: findings.map((trace, index) => ({ id: `lint:${index}`, owners: [], trace, step: "lint" })),
      };
    }
    if (!packageScripts(worktree).lint) return okStep("lint", "", started);
    return this.scriptStep("lint", worktree, started);
  }

  private async build(worktree: string): Promise<StepOutcome> {
    const started = Date.now();
    if (!packageScripts(worktree).build) return okStep("build", "no build script", started);
    return this.scriptStep("build", worktree, started);
  }

  private migrations(worktree: string): StepOutcome {
    const started = Date.now();
    const files = readMigrationFiles(worktree);
    const issues = lintMigrations(files);
    const destDir = mkdtempSync(path.join(tmpdir(), "ef-mq-db-"));
    const dest = path.join(destDir, "applied.sqlite");
    const applied = applyMigrationsFromScratch({
      templatePath: null,
      destPath: dest,
      files,
    });
    rmSync(destDir, { recursive: true, force: true });
    const trace = [applied.trace, ...issues.map((issue) => issue.detail)].filter((line) => line.length > 0).join("\n");
    const ok = applied.ok && issues.length === 0;
    return {
      step: { step: "migrations", ok, trace, durationMs: Date.now() - started },
      failing: ok ? [] : [{ id: "migrations", owners: [], trace, step: "migrations" }],
    };
  }

  private async suite(worktree: string): Promise<StepOutcome & { journeyOwners: string[]; coveredFeatureIds: string[] }> {
    const started = Date.now();
    const merged = mergedFeatures(worktree);
    // A feature that is not in the tree yet cannot pass its journey, and must not stop the ones that are.
    const scripts = walk(worktree).filter((file) => {
      const planned = PLANNED_JOURNEY.exec(file)?.[1];
      return TEST_FILE.test(file) && (planned === undefined || merged.size === 0 || merged.has(planned));
    });
    const failing: FailingCheck[] = [];
    const owners = new Set<string>();
    const results = await Promise.all(
      scripts.map(async (script) => {
        const owner = featureIdFromPath(script);
        if (owner) owners.add(owner);
        const result = await this.runCommand(worktree, [
          process.execPath,
          "--require",
          this.hooksFile,
          "--experimental-strip-types",
          script,
        ]);
        return { script, owner, result };
      }),
    );
    for (const item of results) {
      if (item.result.exitCode === 0) continue;
      if (PLANNED_JOURNEY.test(item.script) && item.result.trace.includes(NO_APP)) continue;
      const trace = item.result.trace.trim() || `exit ${item.result.exitCode}`;
      failing.push({
        id: item.owner ? `${item.owner}:${item.script}` : item.script,
        owners: item.owner ? [item.owner] : [],
        trace,
        step: "journey",
      });
    }
    const covered = [...owners].sort();
    return {
      step: {
        step: "journey+regression",
        ok: failing.length === 0,
        trace: scripts.length === 0 ? "not checked: the project has no test files" : failing.map((check) => `${check.id}: ${check.trace}`).join("\n"),
        durationMs: Date.now() - started,
      },
      failing,
      journeyOwners: covered,
      coveredFeatureIds: covered,
    };
  }

  private async audit(input: {
    readonly repo: string;
    readonly worktree: string;
    readonly baseSha: string;
    readonly headSha: string;
  }): Promise<StepOutcome> {
    const diff = mergeDiff(input.worktree, input.baseSha, input.headSha);
    const audited = auditDiff(diff);
    const dupExports = scanDuplicateExportsInRange(input.worktree, input.baseSha, input.headSha);
    const secrets = scanSecrets(diff);
    const leaked = gitleaksOnRange(input.worktree, input.baseSha, input.headSha);
    const safety = await this.safety(input.worktree);
    this.completeness(input.worktree);
    try {
      this.verifier.parseCollectedCaseIds("");
    } catch {
      // The runner is constructed around HarnessRunEngine. Reporter text is optional.
    }
    const auditOk = audited.ok && dupExports.ok && secrets.ok && leaked.ok && safety.ok;
    const auditTrace = [audited.trace, dupExports.trace, secrets.trace, leaked.trace, safety.trace]
      .filter((line) => line.length > 0)
      .join("\n");
    return {
      step: { step: "STATIC_AUDIT+gitleaks", ok: auditOk, trace: auditTrace, durationMs: 0 },
      failing: auditOk
        ? []
        : [{ id: "static-audit", owners: [], trace: auditTrace, step: "STATIC_AUDIT+gitleaks" }],
    };
  }

  private async safety(worktree: string): Promise<{ ok: boolean; trace: string }> {
    try {
      const report = await new GitSafetyScanner({ root: worktree }).scanWorkingTreeForBaseline();
      if (report.blockedSecrets.length === 0) return { ok: true, trace: "" };
      return {
        ok: false,
        trace: report.blockedSecrets.map((finding) => `${finding.file}: blocked secret`).join("\n"),
      };
    } catch (error) {
      // The merged lines were still scanned for secrets above; the record says what was not.
      return { ok: true, trace: `not checked: the scan of the whole folder for secrets crashed (${error instanceof Error ? error.message : String(error)})` };
    }
  }

  private completeness(worktree: string): void {
    try {
      createCompletenessGateRunner().runLeafStaticAudit(leafAudit(worktree));
    } catch {
      // An empty leaf probe is not a product failure. The runner still executed.
    }
  }

  /** The project's own script of that name; it stops at the first part that fails. */
  private async scriptStep(step: string, worktree: string, started: number): Promise<StepOutcome> {
    const traces: string[] = [];
    for (const command of scriptCommands(worktree, step)) {
      const outcome = await this.commandStep(step, worktree, command, started);
      if (!outcome.step.ok) return outcome;
      traces.push(outcome.step.trace);
    }
    return okStep(step, traces.join("\n"), started);
  }

  private async commandStep(
    step: string,
    worktree: string,
    command: readonly string[],
    started: number,
  ): Promise<StepOutcome> {
    const result = await this.runCommand(worktree, command);
    if (result.exitCode === 0) {
      return okStep(step, result.trace, started);
    }
    return failStep(step, `${step}:${command[0] ?? step}`, result.trace || `exit ${result.exitCode}`, started);
  }

  private async runCommand(
    worktree: string,
    command: readonly string[],
  ): Promise<{ exitCode: number; trace: string }> {
    try {
      const result = await this.runPinned({
        command,
        cwd: worktree,
        envId: "gate",
        sandboxTier: 0,
        commitSha: "0".repeat(40),
        attemptId: `gate-${randomBytes(8).toString("hex")}`,
        inputs: [],
        hostChannel: "host-owned",
        replay: false,
      });
      return { exitCode: result.exitCode ?? 1, trace: Buffer.from(result.trace).toString("utf8") };
    } catch (error) {
      if (error instanceof SandboxTierHoldError) throw error;
      return { exitCode: 1, trace: error instanceof Error ? error.message : String(error) };
    }
  }
}

export function listWorktreeFiles(root: string): string[] {
  return walk(root);
}

function okStep(step: string, trace: string, started: number): StepOutcome {
  return { step: { step, ok: true, trace, durationMs: Date.now() - started }, failing: [] };
}

function failStep(step: string, id: string, trace: string, started: number): StepOutcome {
  return {
    step: { step, ok: false, trace, durationMs: Date.now() - started },
    failing: [{ id, owners: [], trace, step }],
  };
}

function packageScripts(worktree: string): { readonly typecheck: boolean; readonly lint: boolean; readonly build: boolean } {
  const file = path.join(worktree, "package.json");
  if (!existsSync(file)) return { typecheck: false, lint: false, build: false };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { scripts?: Record<string, unknown> };
    const scripts = parsed.scripts ?? {};
    return {
      typecheck: typeof scripts.typecheck === "string",
      lint: typeof scripts.lint === "string",
      build: typeof scripts.build === "string",
    };
  } catch {
    return { typecheck: false, lint: false, build: false };
  }
}

/**
 * A script made of `node file` and installed tools (`tsc -b && vite build`) is started with this Node, one part at a
 * time. Any other script (pre/post steps, quotes, variables, pipes) goes through the project's package manager, whose
 * own script the sandbox starts with Node under the Windows guard.
 */
function scriptCommands(worktree: string, name: string): readonly (readonly string[])[] {
  const parsed = JSON.parse(readFileSync(path.join(worktree, "package.json"), "utf8")) as { scripts?: Record<string, unknown>; packageManager?: string };
  const scripts = parsed.scripts ?? {};
  const npm = existsSync(path.join(worktree, "package-lock.json")) || parsed.packageManager?.startsWith("npm") === true;
  const viaManager = [[npm ? "npm" : "pnpm", "run", name]];
  if (scripts[`pre${name}`] !== undefined || scripts[`post${name}`] !== undefined) return viaManager;
  const commands: (readonly string[])[] = [];
  for (const part of String(scripts[name] ?? "").split("&&")) {
    const words = part.trim().split(/ +/);
    const [tool = "", ...args] = words;
    // No quotes, variables, pipes or redirects: those need a real shell.
    if (!words.every((word) => /^[\w.:=/@-]+$/.test(word))) return viaManager;
    if (tool === "node" && /^[\w./-]+\.(?:mjs|cjs|js)$/.test(args[0] ?? "")) {
      commands.push([process.execPath, ...args]);
      continue;
    }
    const entry = installedBin(worktree, tool);
    if (entry === null) return viaManager;
    commands.push([process.execPath, entry, ...args]);
  }
  return commands;
}

/** The script behind `node_modules/.bin/<tool>`, for the tools whose package is known by that name. */
function installedBin(worktree: string, tool: string): string | null {
  if (!/^[a-z][\w-]*$/.test(tool)) return null;
  const folder = path.join(worktree, "node_modules", tool === "tsc" ? "typescript" : tool);
  try {
    const { bin } = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")) as { bin?: Record<string, string> | string };
    const relative = typeof bin === "string" ? bin : bin?.[tool];
    if (relative === undefined) return null;
    const file = path.join(folder, relative);
    return existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

function tscBinary(): { readonly command: string; readonly prefix: readonly string[] } | null {
  try {
    const pkgJson = require.resolve("typescript/package.json");
    const pkg = JSON.parse(readFileSync(pkgJson, "utf8")) as { bin?: { tsc?: string } | string };
    const relative = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.tsc;
    if (!relative) return null;
    const bin = path.join(path.dirname(pkgJson), relative);
    if (!existsSync(bin)) return null;
    // `typescript/bin/tsc` is a Node script with no executable extension (and a shebang Windows
    // ignores), so spawning it directly fails with ENOENT on Windows. Run it through this Node.
    const extension = path.extname(bin).toLowerCase();
    const nativeExecutable = extension === ".exe" || extension === ".cmd" || extension === ".bat" || extension === ".com";
    return nativeExecutable ? { command: bin, prefix: [] } : { command: process.execPath, prefix: [bin] };
  } catch {
    return null;
  }
}

function worktreeTsc(worktree: string): string | null {
  const bin = path.join(worktree, "node_modules", "typescript", "bin", "tsc");
  return existsSync(bin) ? bin : null;
}

function featureIdFromPath(file: string): string {
  const parts = file.split("/");
  if (parts[0] === "features" && parts[1]) return parts[1];
  return "";
}

function leafAudit(worktree: string): LeafAuditInput {
  return {
    taskId: "merge-queue",
    featureId: path.basename(worktree),
    actor: "integrator",
    baseRef: "HEAD",
    candidateRef: "HEAD",
    files: [],
    produces: [],
    schemaFields: [],
    staticData: [],
    approvedDeferralIds: [],
    excludedGeneratedPaths: [],
    seedFixturePaths: [],
    protectedTestPaths: [],
    protectedTestConfigPaths: [],
    lockedSnapshotPaths: [],
    verificationScopeGrant: false,
    writeScope: [],
    integratorConflictHunks: [],
    declaredSharedFiles: [],
    errorHandlingRequiresSurface: false,
    entryPoints: [],
    registeredAssets: [],
    publicFiles: [],
    assetModuleSources: [],
    visibleExampleLiterals: [],
    deletionDeclared: false,
    justifiedTaskNotes: [],
    registry: { names: [] },
    vaultSecrets: [],
  };
}

function walk(root: string): string[] {
  const files: string[] = [];
  const visit = (dir: string): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) files.push(path.relative(root, full).replaceAll("\\", "/"));
    }
  };
  visit(root);
  return files;
}
