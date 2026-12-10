// covers: AREA-PLAN — a deterministic stand-in plan is G3-blocked without the offline/test opt-in, and passes G3 only with it
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("planning-standin-g3");
const dirs: string[] = [];
afterEach(() => {
  closeOpenProjectStateDbs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function oneFeatureSpecs() {
  const featureId = "F-Profiles";
  return {
    features: [{ id: featureId, slug: "profiles", title: "Horse Profiles", dependsOn: [] as const, verticalSlice: true, surface: "web" as const, writePaths: [`src/${featureId.toLowerCase()}/store.ts`] }],
    requirements: [1, 2].map((ordinal) => {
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
    }),
  };
}

async function runStandIn(allowDeterministicFallback: boolean) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-standin-"));
  dirs.push(rootDir);
  const { stateDb, projectId } = stateDbPool.open();
  // No model gateway and no feature model: the planner's deterministic model answers, as in offline and test runs.
  const planning = new PlanningStage({
    stateDb,
    workspaceDir: path.join(rootDir, "workspace"),
    now: () => 1_700_000_000_000,
    allowDeterministicFallback,
  });
  return planning.run({ projectId, projectKind: "mobile_web", ...oneFeatureSpecs(), skipTaskAuthor: true, parallelism: { hardwareSlots: 1, providerSlots: 1 } });
}

describe("stand-in plans and G3", () => {
  it("blocks the stand-in plan without the opt-in", async () => {
    const result = await runStandIn(false);
    expect(result.ok).toBe(false);
    expect(String((result as { message?: string }).message ?? "")).toMatch(/still a LEAFGROUP|split into leaf tasks/);
  }, 120_000);

  it("keeps the stand-in plan with the opt-in, because G3 skips a stand-in feature", async () => {
    const result = await runStandIn(true);
    expect(result.ok).toBe(true);
  }, 120_000);
});
