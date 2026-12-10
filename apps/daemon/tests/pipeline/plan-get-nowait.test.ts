// covers: AREA-PIPELINE — plan.get with noWait answers from the stored plan without waiting for a running build to go idle; the default still waits
import { describe, expect, it, vi } from "vitest";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";

/** A pipeline whose build never goes idle, with the plan read stubbed to fail fast once it is reached. */
function orchestratorWithBusyBuild() {
  const orchestrator = Object.create(PipelineOrchestrator.prototype) as PipelineOrchestrator & Record<string, unknown>;
  const reached = new Error("plan read reached");
  Object.assign(orchestrator, {
    projectRuntime: { activeProject: () => null },
    planSnapshotSection: () => {
      throw reached;
    },
  });
  const waitForIdle = vi.fn(() => new Promise<void>(() => undefined));
  orchestrator.waitForIdle = waitForIdle;
  const runtime = { stateDb: {} } as never;
  return { orchestrator, waitForIdle, runtime, reached };
}

describe("plan.get with noWait", () => {
  it("reads the stored plan at once even while a build keeps the pipeline busy", async () => {
    const { orchestrator, waitForIdle, runtime, reached } = orchestratorWithBusyBuild();
    await expect(orchestrator.getPlanDetails(runtime, { noWait: true })).rejects.toBe(reached);
    expect(waitForIdle).not.toHaveBeenCalled();
  });

  it("without noWait, the read still waits for the pipeline to go idle", async () => {
    const { orchestrator, waitForIdle, runtime } = orchestratorWithBusyBuild();
    const pending = orchestrator.getPlanDetails(runtime).then(
      () => "settled",
      () => "settled",
    );
    const raced = await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve("still waiting"), 30))]);
    expect(raced).toBe("still waiting");
    expect(waitForIdle).toHaveBeenCalledTimes(1);
  });
});
