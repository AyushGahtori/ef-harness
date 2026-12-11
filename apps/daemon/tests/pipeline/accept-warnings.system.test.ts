// covers: AREA-PLAN — plan.acceptWarnings keeps a warning-only stop and refuses anything harder
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator, type PersistedPlanSnapshot } from "../../src/pipeline/pipeline-orchestrator.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { readPersistedPlan } from "../../src/pipeline/pipeline-plan-snapshot.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { computeDecisionsHash, loadCheckpoint, saveAtomic, type DevPipelineCheckpoint } from "../../src/resume/checkpoint-store.js";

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

function setUp(): { orchestrator: PipelineOrchestrator; runtimeMgr: ProjectRuntimeManager } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-accept-warnings-"));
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
    }),
  };
}

async function stoppedProject(runtimeMgr: ProjectRuntimeManager): Promise<void> {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ef-accept-warnings-ws-"));
  cleanup.push(() => removeQuietly(workspace));
  await runtimeMgr.createProject({ workspaceDir: workspace, title: "Accept warnings fixture" });
  runtimeMgr.setPhase("stopped");
}

function saveFeatureCheckpoint(runtime: NonNullable<ReturnType<ProjectRuntimeManager["activeProject"]>>): void {
  const dir = path.dirname(runtime.stateDbPath);
  const hash = computeDecisionsHash(runtime.stateDb);
  const checkpoint = {
    schema: "dev-checkpoint@1",
    projectId: runtime.projectId,
    workItemId: runtime.workItemId,
    decisionsHash: hash,
    updatedAt: 1,
    lastFailedStage: "planning",
    lastError: null,
    stages: {
      planning: {
        completedFeatures: {
          "F-Auth": {
            completedAt: 1,
            featurePlan: { schema: "feature-planner@1", featureId: "F-Auth" },
            sealReceipt: { featureId: "F-Auth" },
            workerBriefs: [],
          },
        },
      },
    },
  } as DevPipelineCheckpoint;
  saveAtomic(dir, checkpoint);
}

function stopSnapshot(
  workItemId: string,
  gaps: PersistedPlanSnapshot["repairGaps"],
  acceptAllowed: boolean,
): PersistedPlanSnapshot {
  return {
    status: "rejected",
    planId: null,
    workItemId,
    projectKind: "web_saas",
    stage: "planning",
    features: [],
    tasks: [],
    traceabilityPassed: false,
    exportedFiles: [],
    planPreview: null,
    estimatedCostMicroUsd: "0",
    error: "Planning stopped with gaps left.",
    updatedAt: 1,
    repairGaps: gaps,
    acceptAllowed,
  };
}

const warnings = [
  { gapId: "G4:F-Auth:edge", rule: "G4", featureId: "F-Auth", label: "the getMatch link from Checkout to Matches", state: "left" as const },
  { gapId: "G5:F-Auth:chk", rule: "G5", featureId: "F-Auth", label: "a check that needs a closer look", state: "left" as const },
];

describe("plan.acceptWarnings", () => {
  it("accepts a stop that only has G4 and G5, and does not plan again", async () => {
    const { orchestrator, runtimeMgr } = setUp();
    await stoppedProject(runtimeMgr);
    const runtime = runtimeMgr.activeProject();
    if (!runtime) throw new Error("project was not opened");
    saveFeatureCheckpoint(runtime);
    orchestrator.savePlanSnapshot(runtime.stateDb, stopSnapshot(runtime.workItemId, warnings, true));
    const planning = vi.spyOn(PlanningStage.prototype, "run");

    const result = orchestrator.acceptWarnings();

    expect(result.accepted).toBe(true);
    expect(result.status).toBe("plan_preview");
    expect("triggered" in result).toBe(false);
    expect(planning).not.toHaveBeenCalled();
    expect(runtimeMgr.getPhase()).toBe("plan_preview");
    const loaded = loadCheckpoint(path.dirname(runtime.stateDbPath), runtime.workItemId);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.checkpoint.stages.planning?.completedFeatures?.["F-Auth"]?.featurePlan.featureId).toBe("F-Auth");
    const stored = readPersistedPlan(runtime.stateDb);
    expect(stored.stage).toBe("plan_preview");
    expect(stored.repairGaps?.map((gap) => gap.rule)).toEqual(["G4", "G5"]);
  });

  it("does not accept a stop that still has a G2 gap", async () => {
    const { orchestrator, runtimeMgr } = setUp();
    await stoppedProject(runtimeMgr);
    const runtime = runtimeMgr.activeProject();
    if (!runtime) throw new Error("project was not opened");
    saveFeatureCheckpoint(runtime);
    orchestrator.savePlanSnapshot(
      runtime.stateDb,
      stopSnapshot(
        runtime.workItemId,
        [{ gapId: "G2:F-Auth:/login", rule: "G2", featureId: "F-Auth", label: "the /login page", state: "left" }],
        false,
      ),
    );
    const planning = vi.spyOn(PlanningStage.prototype, "run");

    expect(() => orchestrator.acceptWarnings()).toThrow(/G4 or G5/);
    expect(planning).not.toHaveBeenCalled();
    expect(runtimeMgr.getPhase()).toBe("stopped");
    const loaded = loadCheckpoint(path.dirname(runtime.stateDbPath), runtime.workItemId);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.checkpoint.stages.planning?.completedFeatures?.["F-Auth"]).toBeDefined();
    const stored = readPersistedPlan(runtime.stateDb);
    expect(stored.status).toBe("rejected");
    expect(stored.repairGaps?.map((gap) => gap.rule)).toEqual(["G2"]);
  });
});
