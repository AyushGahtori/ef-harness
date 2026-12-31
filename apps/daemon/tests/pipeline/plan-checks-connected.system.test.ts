// covers: AREA-PLAN — the run gives the task review the contradiction check, and settles the product plan by the design
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openHarnessDatabases } from "../../src/bootstrap/databases.js";
import { globalDatabasePath, stateDatabasePath } from "../../src/bootstrap/paths.js";
import { openCanvasDaemonSession, type CanvasDaemonSession } from "../../src/canvas/session.js";
import { createModelGateway } from "../../src/models/model-gateway.js";
import { ArchitectureStage } from "../../src/pipeline/architecture-stage.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { settleProductPlan } from "../../src/pipeline/product-plan-stage.js";
import { ResearchStage } from "../../src/pipeline/research-stage.js";
import { SpecExpansionStage } from "../../src/pipeline/spec-expansion-stage.js";
import { reviewBeforeTexts, reviewTasks } from "../../src/pipeline/task-review.js";
import { ProjectRuntimeManager } from "../../src/project/project-runtime.js";
import { assertNothingOpenIn } from "../bootstrap/support.js";

vi.mock("../../src/pipeline/product-plan-stage.js", async (original) => ({ ...(await original<object>()), settleProductPlan: vi.fn() }));
vi.mock("../../src/pipeline/task-review.js", async (original) => ({ ...(await original<object>()), reviewTasks: vi.fn(async (input: { result: unknown }) => input.result), reviewBeforeTexts: vi.fn(async () => 0) }));

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

/** One planning run with every stage played; `nodes` is what the design holds. Returns what each planning pass was asked. */
async function run(nodes: readonly object[]): Promise<string[]> {
  vi.clearAllMocks();
  const order: string[] = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-connected-"));
  const profileDir = path.join(root, "profile");
  fs.mkdirSync(path.join(root, "workspace"), { recursive: true });
  const opened = openHarnessDatabases(globalDatabasePath(profileDir), stateDatabasePath(profileDir), "0.1.0-test");
  cleanup.push(() => {
    opened.broker.close();
    opened.project.close();
    opened.telemetry.close();
    opened.readers.closeAll();
    assertNothingOpenIn(root);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  });
  const projects = new ProjectRuntimeManager({ profileDir, appVersion: "0.1.0-test", broker: opened.broker });
  cleanup.push(() => projects.close());
  await projects.createProject({ workspaceDir: path.join(root, "workspace"), title: "Connected" });
  vi.spyOn(SpecExpansionStage.prototype, "run").mockResolvedValue({
    status: "complete",
    expandedSpec: { workItemId: "w", projectId: "p", title: "t", profile: "web_app", touches: [], decisions: [], cells: [], rules: [], requirements: [], fillMetrics: {}, z3Backend: "none", z3Status: "skipped" },
    matrices: [],
    readiness: { knownSettled: 0, openMustAsk: 0 },
    degraded: [],
  } as never);
  vi.spyOn(ResearchStage.prototype, "run").mockResolvedValue({ status: "complete", citations: [] } as never);
  vi.spyOn(ArchitectureStage.prototype, "run").mockResolvedValue({ status: "accepted", revisionId: "arch-1", nodes, edges: [] } as never);
  vi.spyOn(PlanningStage.prototype, "run").mockImplementation((async (input: { checkOnly?: boolean }) => {
    order.push(input.checkOnly === true ? "plans only" : "with texts");
    if (input.checkOnly === true) return { ok: false, reason: "checks_passed", message: "", errors: [] };
    return { ok: true, status: "accepted", projectId: "p", masterPlan: null, traceability: null, featurePlans: [], tasks: [] };
  }) as never);
  vi.mocked(reviewBeforeTexts).mockImplementation(async () => {
    order.push("first walk");
    return 0;
  });
  const sessions: CanvasDaemonSession[] = [];
  cleanup.push(async () => {
    for (const session of sessions) await session.close();
  });
  const orchestrator = new PipelineOrchestrator({
    projectRuntime: projects,
    modelGateway: createModelGateway({ broker: opened.broker, telemetry: opened.telemetry }),
    canvasSessionFor: (runtime) => {
      const session = openCanvasDaemonSession({ state: runtime.stateDb, profileDir });
      sessions.push(session);
      return session;
    },
    researchNetwork: "denied",
    disableZ3Wasm: true,
  });

  // What comes after the review needs a real plan; only the two calls are under test.
  await orchestrator.runIfReady().catch(() => null);
  return order;
}

describe("a planning run", () => {
  it("is wired to the checks", async () => {
    await run([]);
    expect(settleProductPlan).toHaveBeenCalledTimes(1);
    const input = vi.mocked(reviewTasks).mock.calls[0]![0];
    expect(input.findings).toBeTypeOf("function");
    expect(input.findings!()).toBeNull();
  }, 30_000);

  it("walks through new features before a task text is written", async () => {
    const order = await run([{ id: "F-Notes", kind: "feature", title: "Notes", status: "active", fields: {} }]);
    expect(order).toEqual(["plans only", "first walk", "with texts"]);
  }, 30_000);
});
