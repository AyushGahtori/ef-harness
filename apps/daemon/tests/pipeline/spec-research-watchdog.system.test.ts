// covers: AREA-PLAN — a silent spec or research stage fails visibly after the stall window, and Retry runs it again
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { openCanvasDaemonSession } from "../../src/canvas/session.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { ResearchStage } from "../../src/pipeline/research-stage.js";
import { SpecExpansionStage } from "../../src/pipeline/spec-expansion-stage.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

interface Outcome {
  readonly status: string;
  readonly stage?: string;
  readonly reason?: string;
  readonly errors?: readonly string[];
}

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spec-research-watch-"));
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
      stageStallMs: 150,
    }),
  };
}

async function openProject(manager: ProjectRuntimeManager): Promise<void> {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "ef-spec-research-ws-"));
  cleanup.push(() => removeQuietly(workspace));
  await manager.createProject({ workspaceDir: workspace, title: "Watchdog fixture" });
}

const COMPLETE_SPEC = {
  status: "complete",
  expandedSpec: {
    workItemId: "work-watch",
    projectId: "proj-watch",
    title: "Watchdog fixture",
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

describe("spec and research stages are guarded by the stall window", () => {
  it("a silent spec stage fails as stage_stalled, and Retry runs the spec stage again", async () => {
    const { orchestrator, runtimeMgr } = setUpProject();
    await openProject(runtimeMgr);
    const spec = vi.spyOn(SpecExpansionStage.prototype, "run").mockImplementation(() => new Promise<never>(() => undefined));

    const stalled = (await orchestrator.runIfReady()) as Outcome | null;
    expect(stalled).toMatchObject({ status: "rejected", stage: "spec_expansion", reason: "stage_stalled" });
    expect(runtimeMgr.getPhase()).toBe("stopped");

    // Retry runs the stage again: the stage is called a second time and its own error comes back.
    spec.mockImplementation(async () => {
      throw new Error("the spec stage ran again on retry");
    });
    const retried = (await orchestrator.retry({ wait: true })) as Outcome;
    expect(spec).toHaveBeenCalledTimes(2);
    expect(retried).toMatchObject({ status: "rejected", stage: "spec_expansion", reason: "stage_error" });
    expect(retried.errors?.[0]).toContain("the spec stage ran again on retry");
  }, 20_000);

  it("a silent research stage fails as stage_stalled instead of waiting forever", async () => {
    const { orchestrator, runtimeMgr } = setUpProject();
    await openProject(runtimeMgr);
    vi.spyOn(SpecExpansionStage.prototype, "run").mockResolvedValue(COMPLETE_SPEC as never);
    const research = vi.spyOn(ResearchStage.prototype, "run").mockImplementation(() => new Promise<never>(() => undefined));

    const outcome = (await orchestrator.runIfReady()) as Outcome | null;

    expect(research).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ status: "rejected", stage: "research", reason: "stage_stalled" });
    expect(runtimeMgr.getPhase()).toBe("stopped");
  }, 20_000);
});
