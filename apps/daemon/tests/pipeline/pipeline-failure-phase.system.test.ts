// covers: AREA-PLAN — a failed run leaves the project "stopped" (not "discovering"); Retry is still accepted; a discovery failure returns to discovering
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
import { ResearchStage } from "../../src/pipeline/research-stage.js";
import { SpecExpansionStage } from "../../src/pipeline/spec-expansion-stage.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";

interface Outcome {
  readonly status: string;
  readonly stage?: string;
  readonly reason?: string;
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
      stageStallMs: 150,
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

describe("a failed run leaves the project stopped", () => {
  it("a stalled architecture run sets the phase to stopped, and Retry is still accepted", async () => {
    const { orchestrator, runtimeMgr } = setUpProject();
    await openProject(runtimeMgr);
    stubSpecAndResearch();
    vi.spyOn(ArchitectureStage.prototype, "run").mockImplementation(() => new Promise<never>(() => undefined));

    const first = (await orchestrator.runIfReady()) as Outcome | null;
    expect(first).toMatchObject({ status: "rejected", stage: "architecture", reason: "stage_stalled" });
    expect(runtimeMgr.getPhase()).toBe("stopped");

    // A stopped project is not "discovering", but the run gate accepts it: Retry starts the run again.
    const retry = (await orchestrator.runIfReady()) as Outcome | null;
    expect(retry).not.toBeNull();
    expect(retry).toMatchObject({ status: "rejected", stage: "architecture" });
    expect(runtimeMgr.getPhase()).toBe("stopped");
  }, 20_000);

  it("a failed planning stage sets stopped; a failure of the discovery stage returns to discovering", async () => {
    const { orchestrator, runtimeMgr } = setUpProject();
    await openProject(runtimeMgr);
    const active = runtimeMgr.activeProject();
    if (!active) throw new Error("no active project for the phase test");

    orchestrator.failPipeline(active.stateDb, active.projectId, active.workItemId, "planning", new Error("Tasks lack a requirement"));
    expect(runtimeMgr.getPhase()).toBe("stopped");

    orchestrator.failPipeline(active.stateDb, active.projectId, active.workItemId, "discovery", new Error("a discovery answer was rejected"));
    expect(runtimeMgr.getPhase()).toBe("discovering");
  }, 20_000);
});
