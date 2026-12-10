// covers: AREA-PLAN — a cancelled (stalled) planning run stops calling the model and saves nothing
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { deterministicFeaturePlan, deterministicOracle, type PlannerOracleModel } from "@ef-harness/planner";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import type { DevCompletedFeature } from "../../src/resume/checkpoint-store.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("planning-stall-cancel");
const FAST_PLANNING = {
  skipTaskAuthor: true as const,
  parallelism: { hardwareSlots: 1, providerSlots: 1 },
};

const dirs: string[] = [];
afterEach(() => {
  closeOpenProjectStateDbs();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function twoFeatureSpecs() {
  const feature = (id: string, title: string) => ({
    id,
    slug: id.toLowerCase().replace(/^f-/, ""),
    title,
    dependsOn: [] as const,
    verticalSlice: true,
    surface: "web" as const,
    writePaths: [`src/${id.toLowerCase()}/store.ts`],
  });
  const requirement = (featureId: string, ordinal: number) => {
    const n = String(ordinal).padStart(3, "0");
    return {
      id: `REQ-${featureId}-${n}`,
      featureId,
      title: `${featureId} behavior ${n}`,
      ears: `When ${featureId} behavior ${n} runs, the store shall persist outcome ${n}.`,
      oracleSketch: `Outcome ${n} is observable.`,
      touches: ["interactive_ui"],
      kind: "ui" as const,
      entryPoint: `role=main[name=${featureId}]`,
      files: [`src/${featureId.toLowerCase()}/behavior-${n}.ts`],
    };
  };
  return {
    features: [feature("F-Profiles", "Horse Profiles"), feature("F-Matches", "Match Inbox")],
    requirements: [requirement("F-Profiles", 1), requirement("F-Profiles", 2), requirement("F-Matches", 1), requirement("F-Matches", 2)],
  };
}

describe("a stalled planning run that is cancelled", () => {
  it("makes no model call after cancel and saves no feature, even when its late answer arrives", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-stall-"));
    dirs.push(rootDir);
    const { stateDb, projectId } = stateDbPool.open();
    const planning = new PlanningStage({
      stateDb,
      workspaceDir: path.join(rootDir, "workspace"),
      now: () => 1_700_000_000_000,
    });

    // The first feature call is held open, as a stalled provider does. Release lets the late answer arrive after cancel.
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const model: PlannerOracleModel = {
      complete: async (request) => {
        if (request.role !== "feature-planner@1") return deterministicOracle(request.input);
        calls += 1;
        markStarted();
        await held;
        return deterministicFeaturePlan(request.input);
      },
    } as PlannerOracleModel;

    const completed: Array<[string, DevCompletedFeature]> = [];
    const run = planning.run({
      projectId,
      projectKind: "mobile_web",
      ...twoFeatureSpecs(),
      ...FAST_PLANNING,
      featureModel: model,
      onFeatureCompleted: (featureId, value) => completed.push([featureId, value]),
    });

    await started;
    planning.cancel();
    const callsAtCancel = calls;
    release();
    const result = await run;

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("cancelled");
    // No call starts after cancel: the other feature's call is refused before it reaches the model.
    expect(calls).toBe(callsAtCancel);
    // The late answer is dropped: nothing is checkpointed by the cancelled run.
    expect(completed).toEqual([]);
  }, 120_000);
});
