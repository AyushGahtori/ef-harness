// covers: AREA-PLAN — pipeline emits started and complete events for every stage
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GlobalBrokerDb } from "@ef-harness/db";
import { type ArchitectModelPort, advertisedRequirementIds } from "@ef-harness/planner";
import type { DiscoveryReadiness } from "@ef-harness/shared-contracts";
import { afterEach, describe, expect, it } from "vitest";
import { useTestClock } from "@ef-harness/test-kit";

useTestClock();
import { releaseSpecExpansionZ3 } from "@ef-harness/spec-expansion";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import type { LiveActivityEvent } from "../../src/diagnostics/live-activity.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator, type PipelineBusEvent } from "../../src/pipeline/pipeline-orchestrator.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

const dirs: string[] = [];
const closers: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  await releaseSpecExpansionZ3();
  for (const close of closers.splice(0).reverse()) await close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function seedSettledDiscoveryDecisions(
  runtime: Awaited<ReturnType<ProjectRuntimeManager["createProject"]>>,
): DiscoveryReadiness {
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
    { criterionId: "constraints.stack_preferences", title: "Tech stack", value: "TypeScript web UI with local files", basis: "delegated" },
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
    canStart: { ready: true, disposition: "active", headline: "Ready to plan", blockers: [] },
  };
}

function scriptedArchitectModel(): ArchitectModelPort {
  return {
    complete: (request) => {
      // Ids come from the synthesizer's own prompt parser, so this double follows the real layout.
      const requirementIds = advertisedRequirementIds(request.prompt);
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

describe("offline pipeline live activity", () => {
  it("emits started and complete for every stage and a file event for each exported plan", async () => {
    const profileDir = tempDir("ef-live-pipe-");
    const workspaceDir = tempDir("ef-live-pipe-ws-");
    const broker = GlobalBrokerDb.open({ root: profileDir });
    closers.push(() => broker.close());
    const runtimeMgr = new ProjectRuntimeManager({
      profileDir,
      appVersion: "0.1.0-test",
      broker,
    });
    closers.push(() => runtimeMgr.close());
    const runtime = await runtimeMgr.createProject({ workspaceDir, title: "Live activity app" });
    const readiness = seedSettledDiscoveryDecisions(runtime);
    const bus: PipelineBusEvent[] = [];
    const files: LiveActivityEvent[] = [];
    let now = 1_000;
    const sessions: Array<{ close: () => Promise<void> }> = [];
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: runtimeMgr,
      modelGateway: createModelGateway({}),
      // Offline run: no provider key, so feature planning takes the deterministic path.
      allowDeterministicFallback: true,
      canvasSessionFor: (active) => {
        const session = openCanvasDaemonSession({ state: active.stateDb, profileDir });
        sessions.push(session);
        return session;
      },
      disableZ3Wasm: true,
      researchNetwork: "denied",
      architectModel: scriptedArchitectModel(),
      now: () => now,
      onEvents: (events) => {
        bus.push(...events);
      },
      onActivity: (event) => {
        files.push(event);
      },
    });
    closers.push(async () => {
      for (const session of sessions) await session.close();
    });

    orchestrator.noteDiscoveryRunning(runtime);
    now = 5_000;
    const outcome = await orchestrator.run({ discoveryReadiness: readiness });
    expect(outcome.status).toBe("plan_preview");

    const stageEvents = bus.filter((event) => event.type === "pipeline.stage");
    const started = stageEvents.filter((event) => event.payload.status === "started").map((event) => event.payload.stage);
    const completed = stageEvents.filter((event) => event.payload.status === "complete").map((event) => event.payload.stage);
    for (const stage of ["discovery", "spec_expansion", "research", "architecture", "planning"]) {
      expect(started).toContain(stage);
      expect(completed).toContain(stage);
    }
    const tracked = ["discovery", "spec_expansion", "research", "architecture", "planning"] as const;
    const discoveryComplete = stageEvents.find(
      (event) => event.payload.stage === "discovery" && event.payload.status === "complete",
    );
    expect(discoveryComplete?.payload.elapsedMs).toBe(4_000);
    for (const event of stageEvents) {
      if (!tracked.includes(event.payload.stage as (typeof tracked)[number])) continue;
      expect(typeof event.payload.elapsedMs).toBe("number");
    }

    const created = files.filter((event) => event.type === "artifact.file_created");
    expect(created.length).toBeGreaterThan(0);
    const relativePaths = created.map((event) => (event.type === "artifact.file_created" ? event.payload.relativePath : ""));
    expect(relativePaths.some((file) => file.endsWith("master-plan.md"))).toBe(true);
    expect(relativePaths.some((file) => file.includes("dependency-graph"))).toBe(true);
    expect(relativePaths.some((file) => file.includes("architecture") || file.endsWith(".mmd"))).toBe(true);
    expect(relativePaths.some((file) => file.includes("task") || file.startsWith("tasks"))).toBe(true);
    for (const event of created) {
      if (event.type !== "artifact.file_created") continue;
      expect(path.isAbsolute(event.payload.filePath)).toBe(true);
      expect(event.payload.relativePath.includes("\\")).toBe(false);
      expect(event.payload.relativePath.length).toBeGreaterThan(0);
      expect([event.payload.filePath, fs.existsSync(event.payload.filePath)]).toEqual([event.payload.filePath, true]);
    }
  });
});
