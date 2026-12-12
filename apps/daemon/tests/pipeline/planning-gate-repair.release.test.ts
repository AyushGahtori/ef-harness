// covers: AREA-PLAN — a plan missing a contract producer is re-planned for that feature, then stops with plain words and Retry
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { completenessOutcomeOf, softRepairsOf } from "../../src/pipeline/planning-plan-gate.js";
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

function setUpProject(): { orchestrator: PipelineOrchestrator; runtimeMgr: ProjectRuntimeManager } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gate-repair-"));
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
      stageStallMs: 5_000,
    }),
  };
}

async function openProject(manager: ProjectRuntimeManager): Promise<string> {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ef-gate-repair-ws-"));
  cleanup.push(() => removeQuietly(workspace));
  await manager.createProject({ workspaceDir: workspace, title: "Gate repair fixture" });
  return workspace;
}

const COMPLETE_SPEC = {
  status: "complete",
  expandedSpec: {
    workItemId: "work-gate",
    projectId: "proj-gate",
    title: "Gate repair fixture",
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
};

const ACCEPTED_ARCHITECTURE = {
  status: "accepted",
  revisionId: "rev-gate",
  nodes: [],
  edges: [],
  canvasRevision: null,
  lockedSkeleton: {
    schema: "system-architect@1",
    projectId: "proj-gate",
    projectKind: "web_app",
    featureIds: [],
    database: false,
    auth: false,
    locked: true,
    tables: [],
  },
};

/** The gate's blocking result for a contract whose producer task never lists it. */
function missingContractResult(featureIds: string[]) {
  const message = "F-Onboarding G1: contract contract:onboarding-profile is produced by no task.";
  return {
    ok: false,
    status: "rejected",
    projectId: "proj-gate",
    reason: "traceability_gate_failed",
    message,
    masterPlan: null,
    phase0Recipes: [],
    featureArchitectures: null,
    traceability: null,
    compilation: null,
    errors: [message],
    completeness: {
      blocking: [{ rule: "G1", featureId: "F-Onboarding", subject: "contract:onboarding-profile", message }],
      featureIds,
      notesByFeature: { "F-Onboarding": [message] },
      missing: "the onboarding profile contract",
    },
  };
}

describe("a plan the completeness gate rejects is repaired in place, then stops with plain words", () => {
  it("keeps the finished features and stops with Retry when the gap is still missing", async () => {
    const { orchestrator, runtimeMgr } = setUpProject();
    const workspace = await openProject(runtimeMgr);
    vi.spyOn(SpecExpansionStage.prototype, "run").mockResolvedValue(COMPLETE_SPEC as never);
    vi.spyOn(ResearchStage.prototype, "run").mockResolvedValue({ status: "complete", citations: [] } as never);
    vi.spyOn(ArchitectureStage.prototype, "run").mockResolvedValue(ACCEPTED_ARCHITECTURE as never);
    const planning = vi.spyOn(PlanningStage.prototype, "run").mockImplementation(async () => missingContractResult(["F-Onboarding"]) as never);

    const outcome = (await orchestrator.runIfReady()) as { status: string; stage?: string; reason?: string; errors?: string[]; message?: string } | null;

    // First plan, then two rechecks that do not redesign the feature. The gap does not shrink, so the third pass is not started.
    expect(planning).toHaveBeenCalledTimes(3);
    const inputs = planning.mock.calls.map((call) => call[0] as { requireLeafRequirements?: boolean; cachedPlanning?: { completedFeatures?: Record<string, unknown> } });
    expect(inputs[0]?.requireLeafRequirements ?? false).toBe(false);
    expect(inputs[1]?.requireLeafRequirements ?? false).toBe(false);
    expect(inputs[2]?.requireLeafRequirements ?? false).toBe(false);
    for (const input of inputs) {
      expect(input.cachedPlanning?.completedFeatures ?? {}).toEqual(inputs[0]?.cachedPlanning?.completedFeatures ?? {});
    }

    // Still missing: the stop names the missing thing in plain words, with no ids, and tells the owner to press Retry.
    expect(outcome).toMatchObject({ status: "rejected", stage: "planning", reason: "plan_incomplete" });
    const text = outcome?.message ?? outcome?.errors?.join(" ") ?? "";
    expect(text).toContain("Missing: the onboarding profile contract");
    expect(text).toContain("Press Retry");
    expect(text).not.toMatch(/contract:|F-Onboarding/);
    expect(runtimeMgr.getPhase()).toBe("stopped");
    // A stopped plan keeps its drafts: the spec and the architecture were written live, and nothing removed them.
    const draft = path.join(workspace, ".ef-harness", "draft");
    expect(fs.existsSync(path.join(draft, "spec", "requirements.md"))).toBe(true);
    expect(fs.existsSync(path.join(draft, "architecture", "nodes.md"))).toBe(true);
  }, 120_000);
  it("an unknown G5 entry point is a warning: planning runs once more with it as a warning and goes on", async () => {
    const { orchestrator, runtimeMgr } = setUpProject();
    await openProject(runtimeMgr);
    vi.spyOn(SpecExpansionStage.prototype, "run").mockResolvedValue(COMPLETE_SPEC as never);
    vi.spyOn(ResearchStage.prototype, "run").mockResolvedValue({ status: "complete", citations: [] } as never);
    vi.spyOn(ArchitectureStage.prototype, "run").mockResolvedValue(ACCEPTED_ARCHITECTURE as never);
    const g5Message = 'F-Onboarding G5: check chk-1 entry point "submitWaitlist" is not a module file, METHOD /path, /path, or an exported name.';
    const g5Failure = { rule: "G5" as const, featureId: "F-Onboarding", subject: "chk-1", message: g5Message };
    const g5Result = () => ({
      ok: false,
      status: "rejected",
      projectId: "proj-gate",
      reason: "traceability_gate_failed",
      message: g5Message,
      masterPlan: null,
      phase0Recipes: [],
      featureArchitectures: null,
      traceability: null,
      compilation: null,
      errors: [g5Message],
      completeness: {
        ...completenessOutcomeOf([], softRepairsOf([g5Failure])),
        softFailures: [g5Failure],
      },
    });
    const planning = vi
      .spyOn(PlanningStage.prototype, "run")
      .mockImplementation(async (input: unknown) => {
        const settled = (input as { finalGateRepair?: boolean }).finalGateRepair === true;
        return (settled ? { ...g5Result(), reason: "feature_plans_failed", message: "stub after warnings", completeness: undefined } : g5Result()) as never;
      });

    const outcome = (await orchestrator.runIfReady()) as { status: string; reason?: string; acceptAllowed?: boolean; gaps?: { rule: string }[] } | null;

    expect(planning).toHaveBeenCalledTimes(2);
    const inputs = planning.mock.calls.map((call) => call[0] as { finalGateRepair?: boolean });
    expect(inputs[0]?.finalGateRepair).toBe(false);
    expect(inputs[1]?.finalGateRepair).toBe(true);
    expect(outcome?.reason).not.toBe("plan_incomplete");
  }, 120_000);
});
