// covers: AREA-PLAN — shutdown during a long planning stage stops its model calls, marks the stage stopped, and returns within the bound instead of waiting for the run
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { PipelineOrchestrator, type PipelineRunClaims } from "../../src/pipeline/pipeline-orchestrator.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { ResearchStage } from "../../src/pipeline/research-stage.js";
import { runStopSignal, runStoppable } from "../../src/pipeline/run-stop.js";
import { SpecExpansionStage } from "../../src/pipeline/spec-expansion-stage.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) close();
});

function removeQuietly(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  } catch {
    // best effort
  }
}

async function setUp(runClaims?: PipelineRunClaims): Promise<{ orchestrator: PipelineOrchestrator; runtimeMgr: ProjectRuntimeManager }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-shutdown-plan-"));
  const profileDir = path.join(root, "profile");
  const workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-test");
  cleanup.push(() => {
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
    removeQuietly(root);
  });
  const runtimeMgr = new ProjectRuntimeManager({ profileDir, appVersion: "0.1.0-test", broker: opened.broker });
  cleanup.push(() => runtimeMgr.close());
  const gateway = createModelGateway({ broker: opened.broker, telemetry: opened.telemetry });
  const orchestrator = new PipelineOrchestrator({
    projectRuntime: runtimeMgr,
    modelGateway: gateway,
    canvasSessionFor: (runtime) => openCanvasDaemonSession({ state: runtime.stateDb, profileDir }),
    researchNetwork: "denied",
    ...(runClaims === undefined ? {} : { runClaims }),
    // The stall watchdog must not fire here: this test is about the shutdown, not about a stall.
    stageStallMs: 60_000,
  });
  await runtimeMgr.createProject({ workspaceDir: workspace, title: "Shutdown fixture" });
  return { orchestrator, runtimeMgr };
}

/** Earlier stages succeed; planning starts and then hangs like a model call that never answers. Only cancel ends it. */
function stubStagesUpToAHangingPlan(mode: "cancellable" | "stuck"): { planningStarted: Promise<void> } {
  let markStarted: () => void = () => undefined;
  const planningStarted = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  vi.spyOn(SpecExpansionStage.prototype, "run").mockResolvedValue({
    status: "complete",
    expandedSpec: {
      workItemId: "work-shutdown",
      projectId: "proj-shutdown",
      title: "Shutdown fixture",
      profile: "web_app",
      touches: [],
      decisions: [],
      cells: [],
      rules: [],
      requirements: [],
      fillMetrics: {},
      z3Backend: "none",
      z3Status: "skipped",
    },
    matrices: [],
    readiness: { knownSettled: 0, openMustAsk: 0 },
    degraded: [],
  } as never);
  vi.spyOn(ResearchStage.prototype, "run").mockResolvedValue({ status: "complete", citations: [] } as never);
  vi.spyOn(ArchitectureStage.prototype, "run").mockResolvedValue({
    status: "accepted",
    accepted: true,
    projectId: "proj-shutdown",
    revisionId: "rev-shutdown",
    nodes: [],
    edges: [],
    owners: {},
    wordCount: 0,
    synthesis: {},
    gateReport: {},
    lockedSkeleton: {},
    canvasRevision: null,
  } as never);
  vi.spyOn(PlanningStage.prototype, "run").mockImplementation(function (this: PlanningStage) {
    return new Promise((resolve) => {
      const abort = new AbortController();
      this.planningAbort = abort;
      markStarted();
      if (mode === "cancellable") {
        abort.signal.addEventListener("abort", () =>
          resolve({
            ok: false,
            status: "rejected",
            reason: "cancelled",
            message: "Planning was stopped before it finished. What is planned so far is kept: Retry goes on from there.",
            errors: [],
          } as never),
        );
      }
    });
  });
  return { planningStarted };
}

describe("shutdown during a long planning stage", () => {
  it("stops the planning run, marks the stage stopped, and returns well inside the 15 s budget", async () => {
    const { orchestrator, runtimeMgr } = await setUp();
    const { planningStarted } = stubStagesUpToAHangingPlan("cancellable");

    const run = orchestrator.runIfReady();
    await planningStarted;
    const startedAt = Date.now();
    await orchestrator.abortAndAwait();
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(15_000);
    expect(runtimeMgr.getPhase()).toBe("stopped");
    await expect(run).resolves.toMatchObject({ status: "rejected", stage: "planning", reason: "cancelled" });
  }, 60_000);

  it("leaves the run to the next start, as no failed attempt", async () => {
    const claims = { begin: vi.fn(() => "claim-1"), end: vi.fn(), keep: vi.fn() };
    const { orchestrator } = await setUp(claims);
    const { planningStarted } = stubStagesUpToAHangingPlan("cancellable");
    const run = orchestrator.runIfReady();
    await planningStarted;
    await orchestrator.abortAndAwait();
    await run;
    expect(claims.keep).toHaveBeenCalledWith("claim-1");
    expect(claims.end).not.toHaveBeenCalled();
  }, 60_000);

  it("also ends a step that only knows the signal of the whole run", async () => {
    const { orchestrator } = await setUp();
    const { planningStarted } = stubStagesUpToAHangingPlan("stuck");
    const research = vi.spyOn(ResearchStage.prototype, "run").mockImplementation(
      () => new Promise((_, reject) => runStopSignal()!.addEventListener("abort", () => reject(new Error("stopped")))) as never,
    );
    void planningStarted;
    void orchestrator.runIfReady().catch(() => undefined);
    await vi.waitFor(() => expect(research).toHaveBeenCalled(), { timeout: 20_000 });
    const startedAt = Date.now();
    await orchestrator.abortAndAwait(8_000);
    expect(Date.now() - startedAt).toBeLessThan(4_000);
  }, 60_000);

  it("a run that ignores the stop is abandoned after the bounded wait, so shutdown still returns", async () => {
    const { orchestrator } = await setUp();
    const { planningStarted } = stubStagesUpToAHangingPlan("stuck");

    void orchestrator.runIfReady();
    await planningStarted;
    const startedAt = Date.now();
    await orchestrator.abortAndAwait(300);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  }, 60_000);
});

describe("Stop planning (S3)", () => {
  it("stops the run, says what to do next, and lets a later run start", async () => {
    const { orchestrator, runtimeMgr } = await setUp();
    const { planningStarted } = stubStagesUpToAHangingPlan("cancellable");

    const run = orchestrator.runIfReady();
    await planningStarted;
    await expect(orchestrator.stop()).resolves.toEqual({ stopped: true });

    await expect(run).resolves.toMatchObject({ status: "rejected", reason: "cancelled" });
    expect(runtimeMgr.getPhase()).toBe("stopped");
    expect(orchestrator.planSnapshotSection(runtimeMgr.activeProject()).error).toMatch(/You stopped planning/);
    expect(orchestrator.isRunning()).toBe(false);
    await expect(orchestrator.stop()).resolves.toEqual({ stopped: false });
  }, 60_000);

  it("a model call made by a stopped run never reaches a model", async () => {
    let calls = 0;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-stop-call-"));
    const profileDir = path.join(root, "profile");
    const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-test");
    cleanup.push(() => {
      opened.broker.close();
      opened.project.close();
      opened.telemetry.close();
      removeQuietly(root);
    });
    const gateway = createModelGateway({
      broker: opened.broker,
      telemetry: opened.telemetry,
      adapters: { planner: { completeTurn: async () => ((calls += 1), {}) as never, completeJson: async () => ((calls += 1), {}) as never } },
    } as never);
    const stopped = new AbortController();
    stopped.abort(new Error("Planning was stopped."));
    await expect(
      runStoppable(stopped.signal, () => gateway.completeRoleTurn("planner", { systemPrompt: "s", messages: [] } as never)),
    ).rejects.toThrow("Planning was stopped.");
    expect(calls).toBe(0);
  });
});
