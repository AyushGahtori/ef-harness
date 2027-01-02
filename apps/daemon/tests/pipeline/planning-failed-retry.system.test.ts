// covers: AREA-PLAN — a planning run that fails the same way twice ends failed with a plain message and can be retried, never left "running"
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { PipelineOrchestrator, type PipelineBusEvent } from "../../src/pipeline/pipeline-orchestrator.js";
import { readPersistedPlan } from "../../src/pipeline/pipeline-plan-snapshot.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { ResearchStage } from "../../src/pipeline/research-stage.js";
import { SpecExpansionStage } from "../../src/pipeline/spec-expansion-stage.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

function removeQuietly(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  } catch {
    // best effort
  }
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) close();
});

const events: PipelineBusEvent[] = [];

function setUpProject(): { orchestrator: PipelineOrchestrator; runtimeMgr: ProjectRuntimeManager } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-failure-phase-"));
  const profileDir = path.join(root, "profile");
  fs.mkdirSync(path.join(root, "workspace"), { recursive: true });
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
  return {
    runtimeMgr,
    orchestrator: new PipelineOrchestrator({
      projectRuntime: runtimeMgr,
      modelGateway: gateway,
      canvasSessionFor: (runtime) => openCanvasDaemonSession({ state: runtime.stateDb, profileDir }),
      researchNetwork: "denied",
      onEvents: (batch) => events.push(...batch),
      maxAutoRetries: 3,
      disableZ3Wasm: true,
    }),
  };
}

async function openProject(manager: ProjectRuntimeManager): Promise<void> {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ef-failure-phase-ws-"));
  cleanup.push(() => removeQuietly(workspace));
  await manager.createProject({ workspaceDir: workspace, title: "Phase fixture" });
}

function stubSpecAndResearch(): void {
  vi.spyOn(SpecExpansionStage.prototype, "run").mockResolvedValue({
    status: "complete",
    expandedSpec: {
      workItemId: "work-phase",
      projectId: "proj-phase",
      title: "Phase fixture",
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
}

describe("planning that fails the same way twice", () => {
  it("saves the failure, says it plainly, and a Retry plans again", async () => {
    const { orchestrator, runtimeMgr } = setUpProject();
    await openProject(runtimeMgr);
    stubSpecAndResearch();
    vi.spyOn(ArchitectureStage.prototype, "run").mockResolvedValue({ status: "accepted", revisionId: "arch-1", nodes: [], edges: [] } as never);
    // The message differs from errors[0], as when the model sends broken JSON for a feature.
    const planning = vi.spyOn(PlanningStage.prototype, "run").mockResolvedValue({
      ok: false,
      status: "rejected",
      projectId: "p",
      reason: "feature_plans_failed",
      message: "Could not plan: Core app surface \u2014 press Retry",
      errors: ["Could not plan F-Core (feature-planner@1): Model output was not a valid JSON object."],
      masterPlan: null,
      traceability: null,
    } as never);

    expect(await orchestrator.runIfReady()).toMatchObject({ status: "rejected", stage: "planning" });
    expect(planning).toHaveBeenCalledTimes(2);
    expect(events.filter((event) => event.type === "pipeline.failed")).toHaveLength(1);
    // The chat ends on the stage's own event, so that one has to say why too.
    const ended = events.find((event) => event.type === "pipeline.stage" && (event.payload as { status?: string }).status === "failed");
    expect((ended?.payload as { message?: string }).message).toBe((events.find((event) => event.type === "pipeline.failed")!.payload as { message?: string }).message);
    const runtime = runtimeMgr.activeProject();
    if (!runtime) throw new Error("no active project");
    expect(readPersistedPlan(runtime.stateDb)).toMatchObject({ status: "rejected", error: "Could not plan: Core app surface \u2014 press Retry" });
    expect(runtimeMgr.getPhase()).toBe("stopped");

    await orchestrator.runIfReady();
    expect(planning).toHaveBeenCalledTimes(4);
  }, 20_000);
});
