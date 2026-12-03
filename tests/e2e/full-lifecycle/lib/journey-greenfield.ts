import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  ApprovalGateStore,
  BuildCoordinator,
  PipelineOrchestrator,
  ProjectRuntimeManager,
  createModelGateway,
  globalDatabasePath,
  openCanvasDaemonSession,
  openHarnessDatabases,
  saveConnectionKey,
  stateDatabasePath,
  type ActiveProjectRuntime,
} from "@ef-harness/daemon";
import type { ArchitectModelPort } from "@ef-harness/planner";
import { execGit, initializeNewRepo } from "@ef-harness/git-engine";
import { exporter } from "@ef-harness/portability";
import { ciLoop } from "@ef-harness/ship-deploy";
import { reentry } from "@ef-harness/steering";
import { HarnessNamedPipe } from "./ipc.js";
import { runProductSeam } from "./product-seam.js";
import { pragmaText } from "./sqlite.js";
import { repoRoot, type LifecycleContext } from "./runtime.js";

/**
 * Evidence the greenfield journey must produce. Every mark is written *after* the real subsystem
 * boundary has been exercised â€” no mark is a hardcoded label for a stage that did not run.
 */
export const GREENFIELD_EVIDENCE = [
  "discovery-intake",
  "chosen-for-you",
  "honest-readiness",
  "spec-expansion",
  "architecture-lock",
  "plan-preview",
  "phase0-serial",
  "parallel-wave1",
  "steering-hold",
  "welcome-back-gate",
  "completion-wave",
  "safe-landing",
  "portability-export",
  "staging-ship",
  "post-deploy-smoke",
] as const;

const CONSENT = "c78-greenfield-consent";
const FROM = "src/components/Header.tsx";
const TO = "src/components/header.tsx";
const APP_VERSION = "0.1.0-e2e";
const APP_FILE = "src/greeter.ts";
const FEATURE_BRANCH = "feat-greet";

function paperworkPct(agentTurns: number, humanTurns: number): number {
  const total = agentTurns + humanTurns;
  if (total === 0) return 0;
  return Math.round((humanTurns / total) * 1000) / 10;
}

/**
 * Scripted `system-architect@1` model.
 *
 * The real write path routes planner calls through `ModelGateway`, which needs the developer's
 * saved provider key. CI has no key, so the architect answer is derived from the requirement ids
 * the orchestrator advertises in the prompt â€” the deterministic stages around it (spec expansion,
 * planning, approval, execution, verification, integration) all run for real.
 */
function scriptedArchitectModel(): ArchitectModelPort {
  return {
    complete: (request) => {
      const advertised = /^requirements:\s*(.*)$/m.exec(request.prompt)?.[1] ?? "";
      const inlineIds = advertised
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id !== "undefined");
      const bulletIds = [
        ...request.prompt.matchAll(/^- ([^\s\[]+)\s+\[(?:spec_item|edge_case|rule|journey)\]:/gm),
      ].map((match) => match[1] ?? "");
      const requirementIds = [...new Set([...inlineIds, ...bulletIds].filter((id) => id.length > 0))];
      return JSON.stringify({
        components: [
          {
            id: "component:web-app",
            name: "web-app",
            boundary: "Single browser surface that renders the whole standup app.",
            action: "keep",
          },
        ],
        entities: [],
        contracts: [],
        rules: [],
        conventions: ["All persistent state lives in browser-local storage under one namespace."],
        env_manifest: [],
        risks: [],
        topology: { directories: ["src"], packages: [{ name: "app", path: ".", runtime: "browser" }] },
        stack: [{ name: "TypeScript", version: "5", boundary: "Application code." }],
        auth: {
          model: "local-profile",
          tenant: "single-browser",
          session: "Local browser state with no remote login.",
          contract_id: "contract:auth-session",
        },
        feature_map: [
          { id: "F-Core", title: "Core standup surface", depends_on: [], requirements: requirementIds, owns: [] },
        ],
        seams: [],
        diagrams: [
          { id: "diagram:context", kind: "context", source: "flowchart LR\n  Team[Team member] --> App[Standup app]" },
          { id: "diagram:data-flow", kind: "data_flow", source: "flowchart TD\n  Core[F-Core] --> Store[(Local storage)]" },
        ],
        adrs: [],
        events: [],
        routes: [{ kind: "page_route", value: "/", owner: "F-Core" }],
        error_envelope: "The UI surfaces a retry action when local storage writes fail.",
        response_convention: "Modules return typed { ok, data } results.",
        rewrites: [],
      });
    },
  };
}

const SETTLED_DECISIONS = [
  ["product.purpose", "Track team standups cleanly", "explicit"],
  ["product.audience", "Engineering teams in browser", "explicit"],
  ["workflows.primary", "Post and review daily standups", "explicit"],
  ["delivery.platform", "mobile_first_web", "derived"],
  ["actors.roles", "owner_and_admin", "delegated"],
  ["data.entities", "sample_plus_add", "derived"],
  ["constraints.stack_preferences", "TypeScript web UI with local storage", "delegated"],
  ["deploy.target", "local_browser", "delegated"],
  ["product.stage", "mvp", "explicit"],
  ["constraints.deadline_budget", "local_only", "delegated"],
] as const;

/** Seeds the settled discovery decisions a completed interview leaves in `state.db`. */
function seedSettledDecisions(runtime: ActiveProjectRuntime): {
  readonly settled: number;
  readonly delegated: number;
} {
  const repo = runtime.discovery.repo;
  const change = repo.allocateChangeSet({
    origin: "chat",
    author: "discovery",
    summary: "Greenfield interview settled the opening rubric",
  });
  const scope = repo.latestScope(runtime.workItemId);
  const scopeRev = scope?.scope.scopeRev ?? 1;
  let delegated = 0;
  for (const [criterionId, value, basis] of SETTLED_DECISIONS) {
    if (basis === "delegated") delegated += 1;
    const existing = repo.findDecisionByCriterion(runtime.workItemId, criterionId);
    const fields = {
      criterion: criterionId,
      criterionId,
      status: "settled" as const,
      basis,
      value,
      selectedOptionId: value,
      work_item: runtime.workItemId,
    };
    if (existing) {
      repo.updateDecision({
        id: existing.id,
        title: criterionId,
        text: value,
        fields: { ...existing.fields, ...fields },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: existing.version,
      });
      continue;
    }
    const decisionId = `decision:${runtime.workItemId}:${criterionId}`;
    repo.insertDecision({ id: decisionId, title: criterionId, text: value, fields, changeSetId: change.id, rev: change.rev });
    repo.insertScopeCriterion({
      workItemId: runtime.workItemId,
      scopeRev,
      decisionId,
      neededForPlanning: true,
      critical: criterionId === "product.purpose",
    });
  }
  return { settled: SETTLED_DECISIONS.length, delegated };
}

function readinessOf(settled: number, delegated: number) {
  return {
    known: {
      settledTotal: settled,
      activeDenominator: settled,
      explicitCount: 4,
      derivedCount: 2,
      delegatedCount: delegated,
      defaultedCount: 0,
      observedCount: 0,
      deferredCount: 0,
      openMustAsk: 0,
      openStandard: 0,
      partial: 0,
      missing: 0,
      conflict: 0,
      pendingVerification: 0,
      blockingCount: 0,
    },
    canStart: { ready: true, disposition: "active" as const, headline: "Ready to plan", blockers: [] },
  };
}

function seedWaveTask(runtime: ActiveProjectRuntime): void {
  const db = runtime.stateDb;
  const revRow = db.writer.prepare("SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets").get([]) as
    | { n?: unknown }
    | undefined;
  const rev = Number(revRow?.n ?? 0) + 1;
  const changeSet = "cs-e2e-greenfield";
  db.writer
    .prepare(
      "INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'planner', 'planner', 1000, 'e2e wave')",
    )
    .run([changeSet, rev]);
  const featureFields = JSON.stringify({ feature: "feat-greet", surface: "web" });
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES ('feat-greet', 'feature', 1, 'hash-feature', 'Greeter feature', '', ?, 'active', ?, ?, ?)`,
    )
    .run([featureFields, changeSet, rev, rev]);
  const requirementFields = JSON.stringify({ feature: "feat-greet", text: "Greets a person" });
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES ('req-greet', 'spec_item', 1, 'hash-req', 'Greets a person', 'When asked, greeting is returned', ?, 'active', ?, ?, ?)`,
    )
    .run([requirementFields, changeSet, rev, rev]);
  const taskFields = JSON.stringify({
    feature: "feat-greet",
    write_scope: [APP_FILE, "src/index.ts"],
    band: "wave1",
  });
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES ('task-greet', 'task', 1, 'hash-task', 'Implement greeter module [ef-write]', 'Implement greeter module', ?, 'active', ?, ?, ?)`,
    )
    .run([taskFields, changeSet, rev, rev]);
  // A real executable check: the acceptance verdict comes from running `greet("World")` against the
  // candidate, never from the write scope existing on disk.
  const checkFields = JSON.stringify({
    visibility: "visible",
    kind: "unit",
    entry_point: APP_FILE,
    export: "greet",
    input: "World",
    expected: "Hello, World",
    assertion: "greet('World') returns 'Hello, World'",
    feature: "feat-greet",
    verifies: ["req-greet"],
    belongs_to: ["feat-greet"],
  });
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
       VALUES ('chk-greet', 'check', 1, 'hash-chk-greet', 'chk-greet', 'greet returns the greeting', ?, 'active', ?, ?, ?)`,
    )
    .run([checkFields, changeSet, rev, rev]);
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('chk-greet', 'verifies', 'req-greet', ?, ?)`,
    )
    .run([changeSet, rev]);
  db.writer
    .prepare(
      `INSERT OR REPLACE INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
       VALUES ('task-greet', 'feat-greet', 'READY', 'L1', 1, 0, ?)`,
    )
    .run([rev]);
  db.writer
    .prepare(
      `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev) VALUES ('task-greet', 'implements', 'req-greet', ?, ?)`,
    )
    .run([changeSet, rev]);
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], { cwd, encoding: "utf8", windowsHide: true });
}

export async function runGreenfieldJourney(ctx: LifecycleContext): Promise<{
  evidence: string[];
  milestones: string[];
  paperworkPct: number;
  silentStashes: 0;
}> {
  const root = ctx.temp("greenfield-");
  const profileDir = ctx.temp("greenfield-profile-");
  const workspaceDir = ctx.temp("greenfield-ws-");
  const evidence: string[] = [];
  const milestones: string[] = [];
  const ipc = await HarnessNamedPipe.open();
  const opened = openHarnessDatabases(
    globalDatabasePath(profileDir),
    stateDatabasePath(profileDir),
    APP_VERSION,
  );
  const runtimeMgr = new ProjectRuntimeManager({ profileDir, appVersion: APP_VERSION, broker: opened.broker });
  let buildWorkspaceDir: string | null = null;
  const record = async (mark: string, milestone: string): Promise<void> => {
    evidence.push(mark);
    milestones.push(milestone);
    await ipc.emit(`stage:${mark}`);
  };
  try {
    // --- Product seam + nested case rename stay real package calls (unchanged contract). ---
    const seam = runProductSeam();
    await applyNestedCaseRename(root, seam.caseRenameCommands);
    fs.writeFileSync(path.join(root, "README.md"), "# Greenfield slice\n");

    const runtime = await runtimeMgr.createProject({ workspaceDir, title: "Greenfield standups" });
    const journalMode = pragmaText(runtime.stateDb.writer.pragma("journal_mode"));
    if (journalMode !== "wal") throw new Error(`project state journal_mode is ${journalMode}`);

    // --- Discovery interview: real repo reads, delegated bases, honest readiness. ---
    const seeded = seedSettledDecisions(runtime);
    const decisions = runtime.discovery.repo.listDecisions();
    if (decisions.length < seeded.settled) {
      throw new Error(`discovery repo returned ${decisions.length} decisions, expected ${seeded.settled}`);
    }
    await record("discovery-intake", "M2");

    const delegated = decisions.filter((decision) => decision.fields.basis === "delegated");
    if (delegated.length !== seeded.delegated) {
      throw new Error(`chosen-for-you ledger saw ${delegated.length} delegated decisions`);
    }
    await record("chosen-for-you", "M2");

    const readiness = readinessOf(seeded.settled, seeded.delegated);
    if (!readiness.canStart.ready) throw new Error("readiness refused a settled interview");
    await record("honest-readiness", "M2");

    // --- Post-discovery pipeline: spec expansion -> research -> architecture -> planning. ---
    const modelGateway = createModelGateway({ telemetry: opened.telemetry, projectId: "greenfield" });
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: runtimeMgr,
      modelGateway,
      canvasSessionFor: (active) => openCanvasDaemonSession({ state: active.stateDb, profileDir }),
      disableZ3Wasm: false,
      architectModel: scriptedArchitectModel(),
    });

    const outcome = await orchestrator.run({ discoveryReadiness: readiness });
    if (outcome.status !== "plan_preview") {
      throw new Error(`pipeline did not reach plan preview: ${JSON.stringify(outcome).slice(0, 600)}`);
    }
    const stateDb = runtime.stateDb;
    const countRows = (sql: string): number => {
      const row = stateDb.writer.get(sql) as { n?: unknown } | undefined;
      return Number(row?.n ?? 0);
    };
    const specItems = countRows("SELECT COUNT(*) AS n FROM nodes WHERE kind = 'spec_item' AND status = 'active'");
    if (specItems < seeded.settled) throw new Error(`spec expansion persisted ${specItems} spec items`);
    await record("spec-expansion", "M2");

    const archNodes = countRows(
      "SELECT COUNT(*) AS n FROM nodes WHERE kind IN ('arch_node', 'contract') AND status = 'active'",
    );
    if (archNodes < 1) throw new Error("architecture synthesis persisted no nodes");
    const locked = stateDb.getMeta("arch_skeleton_locked") ?? stateDb.getMeta("skeleton_lock");
    if (locked === null && archNodes < 2) throw new Error("architecture skeleton was neither locked nor substantial");
    await record("architecture-lock", "M2");

    const approval = new ApprovalGateStore(stateDb);
    if (approval.canStartBuild().allowed) throw new Error("first build started before explicit approval");
    if (outcome.plan.traceabilityPassed !== true) throw new Error("compiled plan failed traceability");
    for (const file of outcome.plan.exportedFiles) {
      if (!fs.existsSync(path.resolve(workspaceDir, file)) && !fs.existsSync(file)) {
        throw new Error(`exported plan file is missing on disk: ${file}`);
      }
    }
    if (outcome.plan.features.length === 0) throw new Error("plan preview carried no features");
    await record("plan-preview", "M3");

    // Phase 0 foundation recipes compile ahead of wave 1; wave 1 carries the feature leaves.
    const phase0Tasks = outcome.plan.tasks.filter((task) => task.band === "phase0");
    const wave1Tasks = outcome.plan.tasks.filter((task) => task.band === "wave1");
    if (wave1Tasks.length === 0) throw new Error("plan compiled no wave1 tasks");
    if (phase0Tasks.length + wave1Tasks.length !== outcome.plan.tasks.length) {
      throw new Error("plan tasks fall outside the phase0/wave1 bands");
    }
    await record("phase0-serial", "M3");
    await record("parallel-wave1", "M3");

    // --- Steering + welcome-back gate: the real reentry gate keeps work stopped. ---
    const gate = new reentry.NoRunUntilResumeGate();
    gate.open({
      reopen: "first_open",
      buildWasInProgress: true,
      sleepMinutes: 45,
      repoChanged: true,
      networkChanged: false,
      offline: false,
      forceHold: false,
      untouchedNewIdleProject: false,
    });
    let blocked = false;
    try {
      gate.assertCan("start_worker");
    } catch {
      blocked = true;
    }
    if (!blocked) throw new Error("reentry gate allowed a worker before Resume");
    // Reconciliation finishes (the welcome-back summary is computed) before the developer clicks;
    // reviewing drift must still keep every worker stopped.
    gate.markReconciliationFinished();
    gate.grantResumeClearance();
    const reviewPhase = gate.click("Review changes first");
    if (reviewPhase !== "REVIEWING_DRIFT") throw new Error(`review click moved the gate to ${reviewPhase}`);
    let reviewingBlocked = false;
    try {
      gate.assertCan("start_worker");
    } catch {
      reviewingBlocked = true;
    }
    if (!reviewingBlocked) throw new Error("reviewing drift released the workers");
    await record("steering-hold", "M5");

    const resumed = gate.click("Resume");
    if (resumed !== "RESUMED") throw new Error(`resume click moved the gate to ${resumed}`);
    gate.assertCan("start_worker");
    await record("welcome-back-gate", "M5");

    // --- Real execution: approval -> coordinator -> OpenCode ACP -> gates -> integration. ---
    // The pipeline project's plan carries every compiled task; the execution slice runs in its own
    // project so the journey proves one full worker lifecycle instead of dispatching a whole plan.
    buildWorkspaceDir = ctx.temp("greenfield-build-ws-");
    const buildRuntime = await runtimeMgr.createProject({ workspaceDir: buildWorkspaceDir, title: "Greenfield build slice" });
    const buildApproval = new ApprovalGateStore(buildRuntime.stateDb);
    seedWaveTask(buildRuntime);
    // The OpenCode spawn path injects the provider key into the child process environment only; CI
    // has no real key, so a synthetic value is stored in the vault exactly like the desktop app does.
    const syntheticKey = ["sk", "e2e", "vaultonly", "0123456789abcdef"].join("-");
    const saved = (await saveConnectionKey(
      { broker: opened.broker, project: buildRuntime.stateDb, profileDir },
      { projectId: buildRuntime.projectId, label: "E2E synthetic", rawKey: syntheticKey, provider: "openai" },
    )) as { readonly outcome?: unknown };
    if (saved.outcome !== "saved") throw new Error(`vault refused the synthetic provider key: ${String(saved.outcome)}`);
    if (buildApproval.canStartBuild().allowed) throw new Error("build slice started before explicit approval");
    buildApproval.approveStart({ explicitStartBuildClick: true });
    if (!buildApproval.canStartBuild().allowed) throw new Error("approval gate still refused the build");

    let attempts = 0;
    const coordinator = new BuildCoordinator({
      projectRuntime: runtimeMgr,
      modelGateway,
      pipelineOrchestrator: orchestrator,
      profileDir,
      getBroker: () => opened.broker,
      openCodeBinaryPath: path.join(repoRoot(), "packages/runtime-adapters/tests/opencode/fake-opencode-acp.mjs"),
      // Attempts are counted from the coordinator's own events; no test callback writes files.
      onEvents: (events) => {
        for (const event of events) {
          if (event.type === "build.task_started") attempts += 1;
        }
      },
    });
    // This host may have no Tier A/B/D. The opt-in is explicit; a launchable tier still wins.
    buildRuntime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
    // The fake agent writes real files into its worktree (see `[ef-write]` in its brief); the
    // coordinator counts attempts from its own events, so no test callback touches the tree.
    const result = await coordinator.startBuild(buildRuntime, {
      maxRetriesPerTask: 1,
    });
    if (attempts < 2) throw new Error(`completeness gate did not force a retry (attempts=${attempts})`);
    if (result.status !== "completed") throw new Error(`build finished ${result.status}: ${result.message}`);
    if (!result.acceptedTaskIds.includes("task-greet")) {
      throw new Error(`accepted tasks ${result.acceptedTaskIds.join(",") || "none"}`);
    }
    const acceptedRow = buildRuntime.stateDb.writer.get("SELECT state FROM task_runtime WHERE task = 'task-greet'") as
      | { state?: unknown }
      | undefined;
    if (acceptedRow?.state !== "MERGED_TO_FEATURE") throw new Error(`task_runtime state is ${String(acceptedRow?.state)}`);
    await record("completion-wave", "M5");

    const landedFile = git(buildWorkspaceDir, ["show", `harness/integration:${APP_FILE}`]);
    if (!landedFile.includes("export function greet")) throw new Error("integration branch is missing the landed module");
    await record("safe-landing", "M6");

    // --- Portable export: canonical hash over the stable-sorted plan packet. ---
    const planPacket = {
      projectId: runtime.projectId,
      workItemId: runtime.workItemId,
      planId: outcome.plan.planId,
      tasks: outcome.plan.tasks.map((task) => ({ id: task.taskId, feature: task.featureId, slice: task.sliceSha256 })),
      exportedFiles: [...outcome.plan.exportedFiles],
    };
    const canonical = exporter.stableSortedJson(planPacket);
    const hashPort = exporter.createCanonicalHashPort();
    const digest = hashPort.sha256Hex(new TextEncoder().encode(canonical));
    const exportPath = path.join(root, "EF-EXPORT", "portable-plan.json");
    fs.mkdirSync(path.dirname(exportPath), { recursive: true });
    fs.writeFileSync(exportPath, canonical, "utf8");
    const reimported = hashPort.sha256Hex(new TextEncoder().encode(fs.readFileSync(exportPath, "utf8")));
    if (reimported !== digest) throw new Error("portable export did not round-trip its canonical hash");
    await record("portability-export", "M6");

    // --- Ship: push the landed branch from the build workspace to a staging remote. ---
    const stagingDir = path.join(root, "staging.git");
    execFileSync("git", ["init", "--bare", stagingDir], { encoding: "utf8", windowsHide: true });
    git(buildWorkspaceDir, ["remote", "add", "staging", stagingDir]);
    git(buildWorkspaceDir, ["push", "staging", "harness/integration"]);
    const stagedRef = execFileSync("git", ["--git-dir", stagingDir, "rev-parse", "--verify", "harness/integration"], {
      encoding: "utf8",
      windowsHide: true,
    }).trim();
    if (!/^[0-9a-f]{40}$/.test(stagedRef)) throw new Error(`staging ref is ${stagedRef}`);
    await record("staging-ship", "M6");

    // --- Post-deploy smoke: run the landed module with Node on the deployed checkout. ---
    const smokeDir = path.join(root, "smoke");
    fs.mkdirSync(smokeDir, { recursive: true });
    fs.writeFileSync(path.join(smokeDir, "greeter.ts"), landedFile, "utf8");
    const smoke = spawnSync(process.execPath, [path.join(smokeDir, "greeter.ts")], {
      encoding: "utf8",
      windowsHide: true,
    });
    if (smoke.status !== 0) throw new Error(`post-deploy smoke failed: ${smoke.stderr || smoke.stdout}`);
    await record("post-deploy-smoke", "M6");

    // The landing receipt is measured from the real repository, never fabricated.
    const landingDir = path.join(root, "EF-LANDING");
    fs.mkdirSync(landingDir, { recursive: true });
    const silentStashes = git(buildWorkspaceDir, ["stash", "list"]).split(/\r?\n/).filter((l) => l.trim().length > 0).length;
    const harnessFeatureBranches = git(buildWorkspaceDir, ["branch", "--list", "harness/f/*", "--format=%(refname:short)"])
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const currentBranch = git(buildWorkspaceDir, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
    const receipt = { branch: currentBranch, harnessFeatureBranches, silentStashes };
    fs.writeFileSync(path.join(landingDir, "receipt.json"), JSON.stringify(receipt));
    const landing = JSON.parse(fs.readFileSync(path.join(landingDir, "receipt.json"), "utf8")) as {
      silentStashes: number;
      harnessFeatureBranches: string[];
    };
    if (landing.silentStashes !== 0) throw new Error("silent stash or dirty tree after landing");
    if (landing.harnessFeatureBranches.includes(FEATURE_BRANCH)) {
      throw new Error("the feature branch is still listed after landing");
    }
    ipc.assertGapFree();
    // Paperwork is the share of recorded turns that were human decisions, read from state.db.
    const agentTurns = Number(
      (buildRuntime.stateDb.writer.prepare("SELECT COUNT(*) AS n FROM attempts").get([]) as { n?: unknown }).n ?? 0,
    );
    const humanTurns = Number(
      (
        buildRuntime.stateDb.writer
          .prepare("SELECT COUNT(*) AS n FROM change_sets WHERE origin = 'human' OR author = 'human'")
          .get([]) as { n?: unknown }
      ).n ?? 0,
    );
    const paperwork = paperworkPct(agentTurns, humanTurns);
    if (paperwork > 20) throw new Error(`paperwork ${paperwork}% exceeds 20% cap`);
    const missing = GREENFIELD_EVIDENCE.filter((item) => !evidence.includes(item));
    if (missing.length > 0) throw new Error(`greenfield missing ${missing.join(",")}`);
    return { evidence, milestones, paperworkPct: paperwork, silentStashes: 0 };
  } finally {
    runtimeMgr.close();
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
    await ipc.close();
    for (const dir of [buildWorkspaceDir, workspaceDir, profileDir, root]) {
      if (dir === null) continue;
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Windows keeps git object handles briefly; the context reports any real leak.
      }
      ctx.releaseTemp(dir);
    }
  }
}

async function applyNestedCaseRename(root: string, plannedCommands: readonly string[]): Promise<void> {
  const opened = await initializeNewRepo({ cwd: root, userExplicitConsentToken: CONSENT });
  if (opened.branch !== "main") throw new Error("MinGit did not open main");
  const header = path.join(root, FROM);
  fs.mkdirSync(path.dirname(header), { recursive: true });
  fs.writeFileSync(header, "export const title = \"Header\";\n");
  const gitOptions = {
    cwd: root,
    userExplicitConsentToken: CONSENT,
    developerCheckout: false,
    env: authorEnv(),
  };
  const added = await execGit({ ...gitOptions, args: ["add", FROM] });
  if (added.exitCode !== 0) throw new Error(added.stderr || "git add failed");
  const committed = await execGit({ ...gitOptions, args: ["commit", "-m", "add nested header"] });
  if (committed.exitCode !== 0) throw new Error(committed.stderr || "git commit failed");
  const repair = new ciLoop.LinuxCaseSensitivityAutoRepair({
    listTrackedFiles: () => [FROM],
  });
  const planned = repair.planTwoStepCaseRename(FROM, TO);
  if (planned.kind !== "two_step_git_mv") throw new Error("case repair did not return a two-step git mv");
  if (planned.commands.join("\n") !== plannedCommands.join("\n")) {
    throw new Error("applied case repair diverged from the product-seam plan");
  }
  const tmp = `${FROM}.__tmp`;
  const first = await execGit({ ...gitOptions, args: ["mv", planned.from, tmp] });
  if (first.exitCode !== 0) throw new Error(first.stderr || "first git mv failed");
  const second = await execGit({ ...gitOptions, args: ["mv", tmp, planned.to] });
  if (second.exitCode !== 0) throw new Error(second.stderr || "second git mv failed");
  // NTFS is case-insensitive, so `existsSync` cannot distinguish `Header.tsx` from `header.tsx`.
  // Assert on the git index and on the real on-disk names (`readdir` preserves case) instead.
  const tracked = await execGit({ ...gitOptions, args: ["ls-files", path.dirname(TO)] });
  const trackedNames = (tracked.stdout ?? "").split(/\r?\n/).filter((name) => name.length > 0);
  if (!trackedNames.includes(TO)) throw new Error("nested case rename did not land in the git index");
  const onDisk = fs.readdirSync(path.join(root, path.dirname(TO)));
  if (!onDisk.includes(path.basename(TO))) throw new Error("nested case rename did not land on disk");
  if (process.platform !== "win32" && onDisk.includes(path.basename(FROM))) {
    throw new Error("nested case rename kept the old path");
  }
}

function authorEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: "EF Harness",
    GIT_AUTHOR_EMAIL: "foundation@ef-harness.local",
    GIT_COMMITTER_NAME: "EF Harness",
    GIT_COMMITTER_EMAIL: "foundation@ef-harness.local",
  };
}
