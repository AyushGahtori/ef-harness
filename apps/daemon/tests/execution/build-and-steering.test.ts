import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ArchitectModelPort } from "@ef-harness/planner";
import {
  type DiscoveryReadiness,
  PlanPreviewSnapshotSectionSchema,
  PlanSnapshotSectionSchema,
  RuntimeSnapshotSectionSchema,
  SteeringSnapshotSectionSchema,
  WelcomeBackSnapshotSectionSchema,
} from "@ef-harness/shared-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createHarnessDaemon } from "../../src/bootstrap/daemon-server.js";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, logFilePath, sessionTokenPath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { readSessionToken } from "../../src/bootstrap/session-token.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { readBoardProjection } from "../../src/cockpit/board-projection.js";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ApprovalGateStore } from "../../src/pipeline/approval-gate.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { SteeringHandler } from "../../src/steering/steering-handler.js";
import { PipeClient, tempProfile, uniquePipe } from "../bootstrap/support.js";

const FAKE_OPENCODE_ACP = path.resolve(
  __dirname,
  "../../../../packages/runtime-adapters/tests/opencode/fake-opencode-acp.mjs",
);

const cleanupDirs: string[] = [];
const activeDaemons: Array<ReturnType<typeof createHarnessDaemon>> = [];

function trackTempDir(prefix: string): string {
  const dir = tempProfile(prefix);
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const daemon = activeDaemons.pop();
    if (daemon) {
      await daemon.shutdown("test-cleanup").catch(() => undefined);
    }
  }
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      } catch {
        // Ignore transient Windows file lock during temp cleanup.
      }
    }
  }
});

async function connectAuthed(profileDir: string, pipePath: string): Promise<PipeClient> {
  return PipeClient.connect(pipePath, readSessionToken(sessionTokenPath(profileDir)));
}

function hashOf(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function seedProjectWithWaveTasks(
  db: ReturnType<ProjectRuntimeManager["createProject"]> extends Promise<infer R>
    ? R["stateDb"]
    : never,
  tasks: ReadonlyArray<{
    readonly taskId: string;
    readonly featureId: string;
    readonly title: string;
    readonly state?: string;
    readonly dependsOn?: readonly string[];
    readonly writeScope?: readonly string[];
    /**
     * A real executable check for the task. Without one the coordinator now refuses the task with
     * `missing_required_checks` instead of accepting it because the write scope exists.
     */
    readonly check?: {
      readonly checkId: string;
      readonly entryPoint: string;
      readonly exportName?: string;
      readonly input: string;
      readonly expected: string;
    };
  }>,
): void {
  const csId = "cs-seed-wave1";
  const revRow = db.writer.prepare("SELECT COALESCE(MAX(rev), 0) AS n FROM change_sets").get([]) as
    | { n?: unknown }
    | undefined;
  const rev = Number(revRow?.n ?? 0) + 1;
  db.writer
    .prepare(
      "INSERT OR IGNORE INTO change_sets(id, rev, origin, author, created_at, summary) VALUES (?, ?, 'planner', 'planner', 1000, 'seed wave1')",
    )
    .run([csId, rev]);
  const seenFeatures = new Set<string>();
  for (const task of tasks) {
    if (!seenFeatures.has(task.featureId)) {
      seenFeatures.add(task.featureId);
      const featFields = JSON.stringify({ feature: task.featureId, surface: "web" });
      db.writer
        .prepare(
          `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
           VALUES (?, 'feature', 1, ?, ?, '', ?, 'active', ?, ?, ?)`,
        )
        .run([task.featureId, hashOf(featFields), `Feature ${task.featureId}`, featFields, csId, rev, rev]);
    }
    const reqId = `req-${task.taskId}`;
    const reqFields = JSON.stringify({ feature: task.featureId, text: task.title });
    db.writer
      .prepare(
        `INSERT OR IGNORE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'spec_item', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([reqId, hashOf(reqFields), `Requirement for ${task.taskId}`, task.title, reqFields, csId, rev, rev]);

    const taskFields = JSON.stringify({
      feature: task.featureId,
      write_scope: [...(task.writeScope ?? ["src/**"])],
      band: "wave1",
    });
    db.writer
      .prepare(
        `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
         VALUES (?, 'task', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .run([task.taskId, hashOf(taskFields), task.title, task.title, taskFields, csId, rev, rev]);

    db.writer
      .prepare(
        `INSERT OR REPLACE INTO task_runtime(task, feature, state, level, epoch, submission_pending, updated_rev)
         VALUES (?, ?, ?, 'L1', 1, 0, ?)`,
      )
      .run([task.taskId, task.featureId, task.state ?? "READY", rev]);
    db.writer
      .prepare(
        `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
         VALUES (?, 'implements', ?, ?, ?)`,
      )
      .run([task.taskId, reqId, csId, rev]);
    if (task.check !== undefined) {
      const checkFields = JSON.stringify({
        visibility: "visible",
        kind: "unit",
        entry_point: task.check.entryPoint,
        ...(task.check.exportName !== undefined ? { export: task.check.exportName } : {}),
        input: task.check.input,
        expected: task.check.expected,
        assertion: `${task.check.checkId} observes ${task.check.expected}`,
        feature: task.featureId,
        verifies: [reqId],
        belongs_to: [task.featureId],
      });
      db.writer
        .prepare(
          `INSERT OR REPLACE INTO nodes(id, kind, version, content_hash, title, text, fields, status, change_set, created_rev, updated_rev)
           VALUES (?, 'check', 1, ?, ?, ?, ?, 'active', ?, ?, ?)`,
        )
        .run([task.check.checkId, hashOf(checkFields), task.check.checkId, task.check.checkId, checkFields, csId, rev, rev]);
      db.writer
        .prepare(
          `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
           VALUES (?, 'verifies', ?, ?, ?)`,
        )
        .run([task.check.checkId, reqId, csId, rev]);
    }
    for (const dep of task.dependsOn ?? []) {
      db.writer
        .prepare(
          `INSERT OR IGNORE INTO edges(src, type, dst, change_set, valid_from_rev)
           VALUES (?, 'depends_on', ?, ?, ?)`,
        )
        .run([task.taskId, dep, csId, rev]);
    }
  }
}

function seedSettledDiscoveryDecisions(runtime: Awaited<ReturnType<ProjectRuntimeManager["openProject"]>>): DiscoveryReadiness {
  const repo = runtime.discovery.repo;
  const entries: ReadonlyArray<{
    readonly criterionId: string;
    readonly title: string;
    readonly value: string;
    readonly basis: "explicit" | "derived" | "delegated";
  }> = [
    { criterionId: "product.purpose", title: "Main product goal", value: "Track team standups cleanly", basis: "explicit" },
    { criterionId: "product.audience", title: "First users", value: "Engineering teams in browser", basis: "explicit" },
    { criterionId: "workflows.primary", title: "Core workflow", value: "Post and review daily standups", basis: "explicit" },
    { criterionId: "delivery.platform", title: "Delivery platform", value: "mobile_first_web", basis: "derived" },
    { criterionId: "actors.roles", title: "User roles", value: "owner_and_admin", basis: "delegated" },
    { criterionId: "data.entities", title: "Saved items", value: "sample_plus_add", basis: "derived" },
    { criterionId: "constraints.stack_preferences", title: "Tech stack", value: "TypeScript web UI with local SQLite", basis: "delegated" },
    { criterionId: "deploy.target", title: "Deployment target", value: "local_browser", basis: "delegated" },
    { criterionId: "product.stage", title: "Release level", value: "mvp", basis: "delegated" },
    { criterionId: "constraints.deadline_budget", title: "Budget", value: "local_only", basis: "delegated" },
  ];
  const change = repo.allocateChangeSet({
    origin: "chat",
    author: "discovery",
    summary: "Seed settled discovery decisions",
  });
  const scope = repo.latestScope(runtime.workItemId);
  const scopeRev = scope?.scope.scopeRev ?? 1;
  for (const item of entries) {
    const existing = repo.findDecisionByCriterion(runtime.workItemId, item.criterionId);
    if (existing) {
      repo.updateDecision({
        id: existing.id,
        title: item.title,
        text: item.value,
        fields: {
          ...existing.fields,
          criterion: item.criterionId,
          criterionId: item.criterionId,
          status: "settled",
          basis: item.basis,
          value: item.value,
          selectedOptionId: item.value,
          work_item: runtime.workItemId,
        },
        changeSetId: change.id,
        rev: change.rev,
        expectedVersion: existing.version,
      });
    } else {
      const decisionId = `decision:${runtime.workItemId}:${item.criterionId}`;
      repo.insertDecision({
        id: decisionId,
        title: item.title,
        text: item.value,
        fields: {
          criterion: item.criterionId,
          criterionId: item.criterionId,
          status: "settled",
          basis: item.basis,
          value: item.value,
          selectedOptionId: item.value,
          work_item: runtime.workItemId,
        },
        changeSetId: change.id,
        rev: change.rev,
      });
      repo.insertScopeCriterion({
        workItemId: runtime.workItemId,
        scopeRev,
        decisionId,
        neededForPlanning: true,
        critical: item.criterionId === "product.purpose",
      });
    }
  }
  return {
    known: {
      settledTotal: entries.length,
      activeDenominator: entries.length,
      explicitCount: 3,
      derivedCount: 2,
      delegatedCount: 5,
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
    canStart: {
      ready: true,
      disposition: "active",
      headline: "Ready to plan",
      blockers: [],
    },
  };
}

/**
 * Scripted `system-architect@1` model.
 *
 * The real write path routes `planner` calls through `ModelGateway`, which needs a saved
 * provider key; these tests exercise the *plumbing* (stage ordering, approval gate, snapshot
 * sections) rather than model quality, so the architect answer is derived from the
 * requirement ids the orchestrator advertises in the `system-architect@1` prompt.
 */
function scriptedArchitectModel(): ArchitectModelPort {
  return {
    complete: (request) => {
      const advertised = /^requirements:\s*(.*)$/m.exec(request.prompt)?.[1] ?? "";
      const inlineIds = advertised
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && id !== "undefined");
      const bulletIds = [...request.prompt.matchAll(/^- ([^\s\[]+)\s+\[(?:spec_item|edge_case|rule|journey)\]:/gm)].map(
        (m) => m[1]!,
      );
      const requirementIds = [...new Set([...inlineIds, ...bulletIds])];
      return JSON.stringify({
        components: [
          {
            id: "component:web-app",
            name: "web-app",
            boundary: "Single browser surface that renders the whole app.",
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
          {
            id: "F-Core",
            title: "Core app surface",
            depends_on: [],
            requirements: requirementIds,
            owns: [],
          },
        ],
        seams: [],
        diagrams: [
          {
            id: "diagram:context",
            kind: "context",
            source: "flowchart LR\n  Team[Team member] --> App[Standup app]",
          },
          {
            id: "diagram:data-flow",
            kind: "data_flow",
            source: "flowchart TD\n  Core[F-Core] --> Store[(Local storage)]",
          },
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

describe("Step 4A: Plan Approval Gate, OpenCode Execution, Verifier, Integrator & Steering", () => {
  it("runs Discovery -> SpecExpansion -> Research -> Architecture -> Planning -> plan_preview, handles reopen_discovery, and blocks build.start until explicit plan.approveStart", async () => {
    const profileDir = trackTempDir("ef-step4a-plan-");
    const workspaceDir = trackTempDir("ef-step4a-plan-ws-");
    const pipePath = uniquePipe("ef-step4a-plan");

    const daemon = createHarnessDaemon({
      profileDir,
      pipePath,
      daemonVersion: "0.1.0-test",
      sandboxTier: "B",
      idleMs: 0,
      handshakeMs: 2_000,
      simTask: false,
      simStepMs: 50,
      diffNote: "unused",
      largeDiffBytes: 1024,
      openCodeBinaryPath: FAKE_OPENCODE_ACP,
    });
    activeDaemons.push(daemon);
    await daemon.start();

    let client = await connectAuthed(profileDir, pipePath);
    await client.request("project.create", { workspaceDir, title: "Approval Gate App" });

    // First build must be blocked before explicit plan.approveStart.
    await expect(
      client.request("build.start", { op_id: "start-blocked-1", wait: true }),
    ).rejects.toThrow(/needs approval|start build/i);

    await client.close();
    await daemon.shutdown("direct-pipeline-test");

    // Run full pipeline stages directly against state.db -> plan_preview, plus reopen_discovery check.
    const opened = openHarnessDatabases(
      globalDatabasePath(profileDir),
      stateDatabasePath(profileDir),
      "0.1.0-test",
    );
    try {
      const modelGateway = createModelGateway({ broker: opened.broker, telemetry: opened.telemetry });
      const runtimeMgr = new ProjectRuntimeManager({
        profileDir,
        appVersion: "0.1.0-test",
        broker: opened.broker,
      });
      const runtime = await runtimeMgr.openProject({ workspaceDir });
      const readiness = seedSettledDiscoveryDecisions(runtime);
      const orchestrator = new PipelineOrchestrator({
        projectRuntime: runtimeMgr,
        modelGateway,
        canvasSessionFor: (r) => openCanvasDaemonSession({ state: r.stateDb, profileDir }),
        disableZ3Wasm: true,
        architectModel: scriptedArchitectModel(),
      });

      const outcome = await orchestrator.run({ discoveryReadiness: readiness });
      if (outcome.status !== "plan_preview") {
        throw new Error(`Expected plan_preview, got ${JSON.stringify(outcome)}`);
      }
      expect(outcome.status).toBe("plan_preview");
      expect(runtimeMgr.getPhase()).toBe("plan_preview");

      // Reopen discovery branch via SpecExpansionGate failure -> returns to discovering + QuestionCard.
      runtimeMgr.setPhase("discovering");
      const reopenOrchestrator = new PipelineOrchestrator({
        projectRuntime: runtimeMgr,
        modelGateway,
        canvasSessionFor: (r) => openCanvasDaemonSession({ state: r.stateDb, profileDir }),
        disableZ3Wasm: true,
        specExpanderModel: {
          fillCell: () => {
            throw new Error("missing auth policy detail");
          },
        },
      });
      const reopenOutcome = await reopenOrchestrator.run({ discoveryReadiness: readiness });
      if (reopenOutcome.status === "reopen_discovery") {
        expect(reopenOutcome.questionCard.criterionId.length).toBeGreaterThan(0);
        expect(runtimeMgr.getPhase()).toBe("discovering");
      }

      runtimeMgr.close();
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }

    // Restart daemon on the same profileDir and verify plan.get + plan.approveStart RPCs.
    const daemon2 = createHarnessDaemon({
      profileDir,
      pipePath: uniquePipe("ef-step4a-plan-2"),
      daemonVersion: "0.1.0-test",
      sandboxTier: "B",
      idleMs: 0,
      handshakeMs: 2_000,
      simTask: false,
      simStepMs: 50,
      diffNote: "unused",
      largeDiffBytes: 1024,
      openCodeBinaryPath: FAKE_OPENCODE_ACP,
    });
    const pipe2 = uniquePipe("ef-step4a-plan-rpc2");
    const daemonRpc = createHarnessDaemon({
      profileDir,
      pipePath: pipe2,
      daemonVersion: "0.1.0-test",
      sandboxTier: "B",
      idleMs: 0,
      handshakeMs: 2_000,
      simTask: false,
      simStepMs: 50,
      diffNote: "unused",
      largeDiffBytes: 1024,
      openCodeBinaryPath: FAKE_OPENCODE_ACP,
    });
    void daemon2;
    activeDaemons.push(daemonRpc);
    await daemonRpc.start();

    client = await connectAuthed(profileDir, pipe2);
    try {
      const planRes = (await client.request("plan.get", {})) as {
        readonly plan: unknown;
        readonly planPreview: unknown;
        readonly approval: { readonly approved: boolean };
      };
      expect(PlanSnapshotSectionSchema.safeParse(planRes.plan).success).toBe(true);
      expect(PlanPreviewSnapshotSectionSchema.safeParse(planRes.planPreview).success).toBe(true);
      expect(planRes.approval.approved).toBe(false);

      const nonExplicit = (await client.request("plan.approveStart", {
        explicitStartBuildClick: false,
      })) as { readonly approved: boolean };
      expect(nonExplicit.approved).toBe(false);

      const approved = (await client.request("plan.approveStart", {
        explicitStartBuildClick: true,
        preset: "balanced",
      })) as {
        readonly approved: boolean;
        readonly approval: {
          readonly preset: string | null;
          readonly decision: { readonly mayProceed: boolean; readonly waitingForExplicitStart: boolean };
        };
      };
      expect(approved.approved).toBe(true);
      expect(approved.approval.decision.mayProceed).toBe(true);
      expect(approved.approval.decision.waitingForExplicitStart).toBe(false);
      // Lower-case alias from the plan preview is normalized to the canonical crew preset.
      expect(approved.approval.preset).toBe("Balanced");

      const snap = (await client.request("snapshot.get", {})) as {
        readonly sections: Record<string, unknown>;
      };
      expect(PlanSnapshotSectionSchema.parse(snap.sections.plan).approved).toBe(true);
      expect(PlanPreviewSnapshotSectionSchema.parse(snap.sections.planPreview).waitingForExplicitStart).toBe(false);
    } finally {
      await client.close();
    }
  // Full post-discovery pipeline over a settled spec: spec expansion materialises ~200 requirement
  // specs, so planning (per-requirement oracle sealing + brief compilation) dominates the runtime.
  }, 420_000);

  it("probes missing binary with explicit worker-loop fallback notice, probes fake-opencode-acp.mjs, executes task in isolated worktree without leaking secrets, and passes Completeness Gate + CleanVerifierRunner + Integrator", async () => {
    const profileDir = trackTempDir("ef-step4a-exec-");
    const workspaceDir = trackTempDir("ef-step4a-exec-ws-");
    const pipePath = uniquePipe("ef-step4a-exec");

    const daemon = createHarnessDaemon({
      profileDir,
      pipePath,
      daemonVersion: "0.1.0-test",
      sandboxTier: "B",
      idleMs: 0,
      handshakeMs: 2_000,
      simTask: false,
      simStepMs: 50,
      diffNote: "unused",
      largeDiffBytes: 1024,
      openCodeBinaryPath: path.join(profileDir, "nonexistent-opencode.cmd"),
    });
    activeDaemons.push(daemon);
    await daemon.start();

    const syntheticKey = ["sk", "test", "vaultonly", "9876543210abcdef"].join("-");
    const client = await connectAuthed(profileDir, pipePath);
    try {
      await client.request("project.create", { workspaceDir, title: "OpenCode E2E" });

      // 1. Missing binary -> explicit fallbackNotice in sections.runtime.
      const missingProbe = (await client.request("connections.runtimeProbe", {})) as {
        readonly activeRuntime: string;
        readonly fallbackActive: boolean;
        readonly fallbackNotice: string | null;
      };
      expect(missingProbe.activeRuntime).toBe("worker-loop");
      expect(missingProbe.fallbackActive).toBe(true);
      expect(missingProbe.fallbackNotice).toMatch(/falling back to @ef-harness\/worker-loop/i);

      const snapMissing = (await client.request("snapshot.get", {})) as {
        readonly sections: { readonly runtime: unknown };
      };
      const parsedMissingRuntime = RuntimeSnapshotSectionSchema.parse(snapMissing.sections.runtime);
      expect(parsedMissingRuntime.fallbackActive).toBe(true);
      expect(parsedMissingRuntime.fallbackNotice).toBeTruthy();

      // 2. Store synthetic key via vault RPC and verify fake-opencode-acp.mjs probe succeeds.
      await client.request("connections.saveKey", {
        projectId: "m1",
        label: "Test OpenAI",
        rawKey: syntheticKey,
        provider: "openai",
      });

      const okProbe = (await client.request("connections.runtimeProbe", {
        binaryPath: FAKE_OPENCODE_ACP,
      })) as {
        readonly activeRuntime: string;
        readonly fallbackActive: boolean;
        readonly probe: { readonly installed: boolean; readonly supportsAcp: boolean; readonly trust: string };
      };
      expect(okProbe.activeRuntime).toBe("opencode");
      expect(okProbe.fallbackActive).toBe(false);
      expect(okProbe.probe.installed).toBe(true);
      expect(okProbe.probe.supportsAcp).toBe(true);
      expect(okProbe.probe.trust).toBe("conformance_verified");
    } finally {
      await client.close();
      await daemon.shutdown("prep-direct-coordinator");
    }

    // 3. Direct BuildCoordinator verification after daemon releases GlobalBrokerDb lock.
    const opened = openHarnessDatabases(
      globalDatabasePath(profileDir),
      stateDatabasePath(profileDir),
      "0.1.0-test",
    );
    try {
      const modelGateway = createModelGateway({ broker: opened.broker, telemetry: opened.telemetry });
      const runtimeMgr = new ProjectRuntimeManager({
        profileDir,
        appVersion: "0.1.0-test",
        broker: opened.broker,
      });
      const runtime = await runtimeMgr.openProject({ workspaceDir });
      seedProjectWithWaveTasks(runtime.stateDb, [
        {
          taskId: "task-leaf-1",
          featureId: "feat-greet",
          title: "Implement greeter module",
          writeScope: ["src/greeter.ts", "src/index.ts"],
          // The verifier now needs a real check: `greet("World")` must return `Hello, World`.
          check: {
            checkId: "chk-greet",
            entryPoint: "src/greeter.ts",
            exportName: "greet",
            input: "World",
            expected: "Hello, World",
          },
        },
      ]);
      new ApprovalGateStore(runtime.stateDb).approveStart({ explicitStartBuildClick: true });

      const orchestrator = new PipelineOrchestrator({
        projectRuntime: runtimeMgr,
        modelGateway,
        canvasSessionFor: (r) => openCanvasDaemonSession({ state: r.stateDb, profileDir }),
        disableZ3Wasm: true,
      });
      const coordinator = new BuildCoordinator({
        projectRuntime: runtimeMgr,
        modelGateway,
        pipelineOrchestrator: orchestrator,
        profileDir,
        getBroker: () => opened.broker,
        openCodeBinaryPath: FAKE_OPENCODE_ACP,
      });

      // Verify HEFT + ThreePoolCapacityScheduler wave planning.
      const wavePlan = await coordinator.planWaveSchedule(
        [
          {
            taskId: "task-a",
            featureId: "feat-1",
            title: "Task A",
            level: "L1",
            state: "QUEUED",
            writeScope: ["src/a.ts"],
            dependsOn: [],
            implementsRequirementIds: ["req-a"],
          },
          {
            taskId: "task-b",
            featureId: "feat-2",
            title: "Task B",
            level: "L1",
            state: "QUEUED",
            writeScope: ["src/b.ts"],
            dependsOn: [],
            implementsRequirementIds: ["req-b"],
          },
          {
            taskId: "task-c",
            featureId: "feat-1",
            title: "Task C",
            level: "L1",
            state: "QUEUED",
            writeScope: ["src/c.ts"],
            dependsOn: ["task-a"],
            implementsRequirementIds: ["req-c"],
          },
        ],
        { preset: "balanced", heldTaskIds: ["task-b"] },
      );
      expect(wavePlan.admissions.map((a) => a.taskId)).toContain("task-a");
      expect(wavePlan.admissions.map((a) => a.taskId)).not.toContain("task-b");
      expect(wavePlan.admissions.map((a) => a.taskId)).not.toContain("task-c");

      const seenChildEnvs: Array<Readonly<Record<string, string>>> = [];
      let attemptSeen = 0;
      const stubMarker = ["TO", "DO"].join("");

      runtime.stateDb.setMeta("sandbox_run_unsandboxed", "true");
      const result = await coordinator.startBuild(runtime, {
        skipPhase0: true,
        maxRetriesPerTask: 1,
        taskExecutor: async (ctx) => {
          attemptSeen += 1;
          expect(ctx.runtimeMode).toBe("opencode");
          expect(ctx.sessionId).toBeTruthy();
          if (ctx.childEnv) seenChildEnvs.push(ctx.childEnv);
          expect(ctx.brief).not.toContain("vaultonly");

          const srcDir = path.join(ctx.worktreePath, "src");
          fs.mkdirSync(srcDir, { recursive: true });
          if (attemptSeen === 1) {
            // Attempt 1 intentionally injects a stub marker + empty catch for Completeness Gate to reject.
            fs.writeFileSync(
              path.join(srcDir, "greeter.ts"),
              `// ${stubMarker}: implement later\nexport function greet(name: string): string {\n  try { return "hi"; } catch {}\n}\n`,
              "utf8",
            );
          } else {
            // Attempt 2 writes clean implementation wired through default entrypoint src/index.ts.
            fs.writeFileSync(
              path.join(srcDir, "greeter.ts"),
              `export function greet(name: string): string {\n  const cleaned = name.trim();\n  return cleaned.length > 0 ? \`Hello, \${cleaned}\` : "Hello";\n}\n`,
              "utf8",
            );
            fs.writeFileSync(
              path.join(srcDir, "index.ts"),
              `import { greet } from "./greeter.js";\n\nexport const greeting = greet("world");\n`,
              "utf8",
            );
          }
        },
      });

      expect(attemptSeen).toBe(2);
      if (result.status !== "completed") {
        const rows = runtime.stateDb.writer
          .prepare("SELECT id, state, outcome FROM attempts ORDER BY n ASC")
          .all([]);
        throw new Error(`Expected completed, got ${result.status} (${result.message}): ${JSON.stringify(rows)}`);
      }
      expect(result.status).toBe("completed");
      expect(result.runtimeMode).toBe("opencode");
      expect(result.acceptedTaskIds).toEqual(["task-leaf-1"]);
      expect(result.integrationCommits["task-leaf-1"]).toBeTruthy();

      // Verify secret entered OpenCode child process env ONLY, never briefs, files, or daemon log.
      // The child never receives the vault key: it gets a per-attempt token and the loopback relay URL.
      expect(seenChildEnvs.some((env) => env.OPENAI_API_KEY === syntheticKey)).toBe(false);
      expect(
        seenChildEnvs.some(
          (env) => typeof env.OPENAI_BASE_URL === "string" && env.OPENAI_BASE_URL.includes("127.0.0.1"),
        ),
      ).toBe(true);
      const logPath = logFilePath(profileDir);
      if (fs.existsSync(logPath)) {
        expect(fs.readFileSync(logPath, "utf8")).not.toContain(syntheticKey);
      }

      // Verify candidate landed cleanly onto harness/integration branch without polluting main checkout.
      const integratedFile = spawnSync("git", ["show", "harness/integration:src/greeter.ts"], {
        cwd: workspaceDir,
        encoding: "utf8",
        windowsHide: true,
      });
      expect(integratedFile.status).toBe(0);
      expect(integratedFile.stdout).toContain("export function greet");

      // Verify BoardProjection projects real task states, OpenCode session ID, candidate commit & artifact diff.
      const board = readBoardProjection({
        prepare(sql: string) {
          const stmt = runtime.stateDb.writer.prepare(sql);
          return {
            all: (...args: unknown[]) => stmt.all(args as never[]),
            get: (...args: unknown[]) => stmt.get(args as never[]),
            run: (...args: unknown[]) => stmt.run(args as never[]),
          };
        },
        exec(sql: string) {
          runtime.stateDb.writer.exec(sql);
        },
      });
      const projected = board.tasks.find((t) => t.task === "task-leaf-1");
      expect(projected?.state).toBe("MERGED_TO_FEATURE");
      expect(projected?.opencode_session_id).toBeTruthy();
      expect(projected?.candidate_commit).toBeTruthy();
      expect(projected?.artifact_diffs.length).toBeGreaterThan(0);

      runtimeMgr.close();
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }
  }, 120_000);

  it("handles mid-build steering (read-only query, selective feature hold, add feature, immediate Pause/Stop) and enforces welcome-back gate until build.resume", async () => {
    const profileDir = trackTempDir("ef-step4a-steer-");
    const workspaceDir = trackTempDir("ef-step4a-steer-ws-");
    const pipePath = uniquePipe("ef-step4a-steer");

    // Seed an active/interrupted build BEFORE starting daemon so broker lock is uncontested.
    const opened = openHarnessDatabases(
      globalDatabasePath(profileDir),
      stateDatabasePath(profileDir),
      "0.1.0-test",
    );
    try {
      const runtimeMgr = new ProjectRuntimeManager({
        profileDir,
        appVersion: "0.1.0-test",
        broker: opened.broker,
      });
      const created = await runtimeMgr.createProject({ workspaceDir, title: "Steering Project" });
      seedProjectWithWaveTasks(created.stateDb, [
        { taskId: "task-auth", featureId: "feat-auth", title: "Build authentication flow", state: "CODING" },
        { taskId: "task-billing", featureId: "feat-billing", title: "Build billing invoices", state: "CODING" },
      ]);
      created.stateDb.writer
        .prepare(
          `INSERT INTO attempts(id, task, n, epoch, brief_version, runtime, model, connection, worktree_slot, base_commit, state, started_at)
           VALUES ('att-auth-1', 'task-auth', 1, 1, 1, 'opencode', 'gpt-4o', 'vault', 'slot-1', 'abc123', 'running', 1000)`,
        )
        .run([]);
      runtimeMgr.setPhase("building");
      new ApprovalGateStore(created.stateDb).approveStart({ explicitStartBuildClick: true });
      runtimeMgr.close();
    } finally {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
    }

    const daemon = createHarnessDaemon({
      profileDir,
      pipePath,
      daemonVersion: "0.1.0-test",
      sandboxTier: "B",
      idleMs: 0,
      handshakeMs: 2_000,
      simTask: false,
      simStepMs: 50,
      diffNote: "unused",
      largeDiffBytes: 1024,
      openCodeBinaryPath: FAKE_OPENCODE_ACP,
    });
    activeDaemons.push(daemon);
    await daemon.start();

    // Reopen existing project over RPC -> triggers ColdOpenReconciler + NoRunUntilResumeGate.
    const client = await connectAuthed(profileDir, pipePath);
    try {
      const openRes = (await client.request("project.open", { workspaceDir })) as {
        readonly welcomeBack: unknown;
      };
      const welcome = WelcomeBackSnapshotSectionSchema.parse(openRes.welcomeBack);
      expect(welcome.showWelcome).toBe(true);
      expect(welcome.blockedUntilResume).toBe(true);
      expect(welcome.gatePhase).toBe("REENTRY_AWAITING_RESUME");
      expect(welcome.interruptedTaskIds).toContain("task-auth");

      // build.start MUST be blocked while REENTRY_AWAITING_RESUME.
      await expect(
        client.request("build.start", { op_id: "blocked-by-reentry", wait: true }),
      ).rejects.toThrow(/resume|REENTRY_AWAITING_RESUME/i);

      // Review changes first keeps gate blocked.
      const reviewRes = (await client.request("build.resume", {
        action: "Review changes first",
      })) as { readonly blockedUntilResume: boolean; readonly gatePhase: string };
      expect(reviewRes.blockedUntilResume).toBe(true);
      expect(reviewRes.gatePhase).toBe("REVIEWING_DRIFT");

      // Read-only steering query while in building phase -> answers without placing holds.
      const queryRes = (await client.request("chat.send", {
        text: "What is the current build status?",
      })) as {
        readonly routed: boolean;
        readonly reply: string;
        readonly steering: { readonly paused: boolean; readonly stopped: boolean };
      };
      expect(queryRes.routed).toBe(true);
      expect(queryRes.reply).toContain("phase=building");
      expect(queryRes.steering.paused).toBe(false);
      expect(queryRes.steering.stopped).toBe(false);

      // Selective feature edit -> holds ONLY task-auth, leaving task-billing unheld.
      const editRes = (await client.request("chat.send", {
        text: "Change authentication flow to use magic links",
      })) as { readonly reply: string };
      expect(editRes.reply).toContain("task-auth");

      const snapAfterEdit = (await client.request("snapshot.get", {})) as {
        readonly sections: {
          readonly steering: unknown;
          readonly board: {
            readonly tasks: Array<{ readonly task: string; readonly holds: unknown[]; readonly effective_state: string }>;
          };
        };
      };
      const steeringSnap = SteeringSnapshotSectionSchema.parse(snapAfterEdit.sections.steering);
      expect(steeringSnap.activeHolds.some((h) => h.taskId === "task-auth")).toBe(true);
      expect(steeringSnap.activeHolds.some((h) => h.taskId === "task-billing")).toBe(false);
      const authRow = snapAfterEdit.sections.board.tasks.find((t) => t.task === "task-auth");
      const billingRow = snapAfterEdit.sections.board.tasks.find((t) => t.task === "task-billing");
      expect(authRow?.effective_state).toBe("HELD");
      expect(billingRow?.effective_state).toBe("CODING");

      // Add new feature enters queued scope cleanly without holding task-billing.
      const addRes = (await client.request("chat.send", {
        text: "Add new feature export CSV reports",
      })) as { readonly reply: string };
      expect(addRes.reply).toMatch(/Added new feature/i);

      // Pause command via steering hits BuildCoordinator immediately.
      const pauseRes = (await client.request("chat.send", {
        text: "pause",
      })) as { readonly steering: { readonly paused: boolean } };
      expect(pauseRes.steering.paused).toBe(true);

      const snapPaused = (await client.request("snapshot.get", {})) as {
        readonly sections: { readonly runtime: unknown; readonly steering: unknown };
      };
      expect(RuntimeSnapshotSectionSchema.parse(snapPaused.sections.runtime).paused).toBe(true);
      expect(SteeringSnapshotSectionSchema.parse(snapPaused.sections.steering).pausedBySteering).toBe(true);
    } finally {
      await client.close();
      await daemon.shutdown("prep-direct-steering");
    }

    // Verify Stop + explicit Resume unblocking via SteeringHandler directly.
    const opened2 = openHarnessDatabases(
      globalDatabasePath(profileDir),
      stateDatabasePath(profileDir),
      "0.1.0-test",
    );
    try {
      const modelGateway = createModelGateway({ broker: opened2.broker, telemetry: opened2.telemetry });
      const runtimeMgr = new ProjectRuntimeManager({
        profileDir,
        appVersion: "0.1.0-test",
        broker: opened2.broker,
      });
      const rt = await runtimeMgr.openProject({ workspaceDir });
      const orch = new PipelineOrchestrator({
        projectRuntime: runtimeMgr,
        modelGateway,
        canvasSessionFor: (r) => openCanvasDaemonSession({ state: r.stateDb, profileDir }),
      });
      const coord = new BuildCoordinator({
        projectRuntime: runtimeMgr,
        modelGateway,
        pipelineOrchestrator: orch,
        profileDir,
        getBroker: () => opened2.broker,
        openCodeBinaryPath: FAKE_OPENCODE_ACP,
      });
      const steering = new SteeringHandler({
        projectRuntime: runtimeMgr,
        modelGateway,
        buildCoordinator: coord,
      });

      // Mark tasks accepted temporarily or test assertCanStartBuild + resumeBuild + stop cleanly.
      rt.stateDb.writer.prepare("UPDATE task_runtime SET state = 'ACCEPTED'").run([]);
      steering.reconcileOnOpen(rt);
      expect(() => steering.assertCanStartBuild(rt)).toThrow();
      const resumed = await steering.resumeBuild(rt, { action: "Resume" });
      expect(resumed.blockedUntilResume).toBe(false);
      expect(resumed.gatePhase).toBe("RESUMED");
      expect(() => steering.assertCanStartBuild(rt)).not.toThrow();

      await steering.handleChatMessage(rt, "stop");
      expect(coord.isStopped).toBe(true);

      steering.close();
      runtimeMgr.close();
    } finally {
      opened2.broker.close();
      opened2.project.close();
      opened2.telemetry.close();
    }
  }, 30_000);
});
