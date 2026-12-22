// covers: AREA-PIPELINE — P5: "Leave it out" and "Change model" for a plan that one feature stopped
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { readLeftOutFeatures, withoutFeatures } from "../../src/pipeline/pipeline-planning-inputs.js";
import { saveAtomic, type DevPipelineCheckpoint } from "../../src/resume/checkpoint-store.js";

afterEach(() => closeOpenProjectStateDbs());

describe("leaving a feature out", () => {
  it("drops its requirements, contracts and records, and the links to it", () => {
    const out = withoutFeatures(
      {
        features: [{ id: "F-A", title: "A" }, { id: "F-B", title: "B", dependsOn: ["F-A"] }],
        requirements: [{ featureId: "F-A" }, { featureId: "F-B" }],
        contracts: [{ featureId: "F-A" }],
        entities: [{ featureId: "F-B" }],
      } as never,
      ["F-A"],
    );
    expect(out).toEqual({ features: [{ id: "F-B", title: "B", dependsOn: [] }], requirements: [{ featureId: "F-B" }], contracts: [], entities: [{ featureId: "F-B" }] });
  });

  it("remembers the choice, refuses an unknown feature and the last one", () => {
    const rootDir = tempDir("leave-out");
    const stateDb = openProjectStateDb({ rootDir, projectId: "p" });
    const stateDbPath = path.join(rootDir, "projects", "p", "state.db");
    saveAtomic(path.dirname(stateDbPath), {
      schema: "dev-checkpoint@1", projectId: "p", workItemId: "w", decisionsHash: "h", updatedAt: 1, lastFailedStage: "planning", lastError: null,
      stages: { architecture: { accepted: { nodes: [{ id: "F-A", kind: "feature", title: "Sharing" }, { id: "F-B", kind: "feature", title: "Lists" }] } } },
    } as unknown as DevPipelineCheckpoint);
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: { activeProject: () => ({ projectId: "p", workItemId: "w", stateDb, stateDbPath }), appendTurn: () => undefined } as never,
      modelGateway: {} as never,
      canvasSessionFor: () => ({}) as never,
    });
    expect(() => orchestrator.leaveOutFeature("F-Z")).toThrow(/no feature/);
    expect(orchestrator.leaveOutFeature("F-A").leftOut).toEqual(["F-A"]);
    expect(readLeftOutFeatures(stateDb)).toEqual(["F-A"]);
    expect(() => orchestrator.leaveOutFeature("F-B")).toThrow(/only feature/);
    expect(orchestrator.useOtherModel()).toBeNull();
    stateDb.close();
  });
});
