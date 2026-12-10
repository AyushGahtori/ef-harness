// covers: AREA-PLAN — a silent architecture stage and an unexpected run failure both surface as a failed pipeline with Retry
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

interface Emitted {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

interface Outcome {
  readonly status: string;
  readonly stage?: string;
  readonly reason?: string;
  readonly errors?: readonly string[];
}

/** Windows may hold profile files briefly after the databases close; a leftover temp folder is not a test failure. */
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

/** A real project on a fresh profile, with the spec and research stages stubbed so the run reaches architecture. */
function setUpProject(): { orchestrator: PipelineOrchestrator; events: Emitted[]; runtimeMgr: ProjectRuntimeManager } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-stage-stall-"));
  const profileDir = path.join(root, "profile");
  const workspaceDir = path.join(root, "workspace");
  fs.mkdirSync(workspaceDir, { recursive: true });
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
  const events: Emitted[] = [];
  return {
    events,
    runtimeMgr,
    orchestrator: new PipelineOrchestrator({
      projectRuntime: runtimeMgr,
      modelGateway: gateway,
      canvasSessionFor: (runtime) => openCanvasDaemonSession({ state: runtime.stateDb, profileDir }),
      researchNetwork: "denied",
      stageStallMs: 150,
      onEvents: (batch) => events.push(...(batch as unknown as Emitted[])),
    }),
  };
}

async function openRuntime(manager: ProjectRuntimeManager): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-stage-stall-ws-"));
  cleanup.push(() => removeQuietly(root));
  await manager.createProject({ workspaceDir: root, title: "Stall fixture" });
}

function stubSpecAndResearch(): void {
  vi.spyOn(SpecExpansionStage.prototype, "run").mockResolvedValue({
    status: "complete",
    expandedSpec: {
      workItemId: "work-stall",
      projectId: "proj-stall",
      title: "Stall fixture",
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

describe("pipeline stage stalls and run failures", () => {
  it("fails a silent architecture stage visibly with the Retry message instead of waiting forever", async () => {
    const { orchestrator, events, runtimeMgr } = setUpProject();
    await openRuntime(runtimeMgr);
    stubSpecAndResearch();
    vi.spyOn(ArchitectureStage.prototype, "run").mockImplementation(() => new Promise<never>(() => undefined));

    const outcome = (await orchestrator.runIfReady()) as Outcome | null;

    expect(outcome).toMatchObject({ status: "rejected", stage: "architecture", reason: "stage_stalled" });
    expect(outcome?.errors?.[0]).toContain("Architecture is taking longer than expected");
    const failed = events.find((event) => event.type === "pipeline.failed");
    expect(failed?.payload).toMatchObject({ stage: "architecture", reason: "stage_stalled" });
  }, 20_000);

  it("reports an unexpected run failure as a failed pipeline, not as a silent stop", async () => {
    const { orchestrator, events, runtimeMgr } = setUpProject();
    await openRuntime(runtimeMgr);
    vi.spyOn(orchestrator, "prepareDevResume").mockImplementation(() => {
      throw new Error("the discovery catalog could not be read");
    });

    const outcome = (await orchestrator.runIfReady()) as Outcome | null;

    expect(outcome).toMatchObject({ status: "rejected", reason: "stage_error" });
    expect(outcome?.errors?.[0]).toContain("the discovery catalog could not be read");
    expect(events.some((event) => event.type === "pipeline.failed")).toBe(true);
  }, 20_000);
});
