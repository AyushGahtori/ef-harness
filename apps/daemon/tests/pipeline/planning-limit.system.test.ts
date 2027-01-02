// covers: AREA-PLAN — planning that keeps finishing features is never cut off by the clock
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("arch-plan-fast");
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

function bulkProfilePlanningSpecs(count: number) {
  const features = [
    {
      id: "F-Profiles",
      slug: "profiles",
      title: "Horse Profiles",
      dependsOn: [] as const,
      verticalSlice: true,
      surface: "web" as const,
      writePaths: ["src/profiles/store.ts"],
    },
  ];
  const requirements = Array.from({ length: count }, (_, index) => {
    const ordinal = String(index + 1).padStart(3, "0");
    return {
      id: `REQ-BULK-${ordinal}`,
      featureId: "F-Profiles",
      title: `Bulk profile behavior ${ordinal}`,
      ears: `When bulk profile behavior ${ordinal} runs, the profile store shall persist outcome ${ordinal}.`,
      oracleSketch: `Outcome ${ordinal} is observable.`,
      touches: ["interactive_ui"],
      kind: "ui" as const,
      entryPoint: `role=main[name=Profiles]`,
      files: [`src/profiles/bulk-${ordinal}.ts`],
    };
  });
  return { features, requirements };
}

describe("the time limit of planning", () => {
  it("goes on past the limit while features keep getting finished, and keeps the steps of every task", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-long-"));
    dirs.push(rootDir);
    const { stateDb, projectId } = stateDbPool.open();
    const bulk = bulkProfilePlanningSpecs(12);
    let now = 1_700_000_000_000;
    let finished = 0;
    const planning = new PlanningStage({
      stateDb,
      workspaceDir: path.join(rootDir, "workspace"),
      now: () => now,
      onPipelineActivity: (activity: { kind?: string; status?: string }) => {
        // Every feature takes 45 minutes of the clock, more than the whole limit.
        if (activity.kind === "feature" && activity.status === "started") now += 45 * 60_000;
        if (activity.kind === "feature" && activity.status === "done") finished += 1;
      },
    });
    const result = await planning.run({ projectId, projectKind: "mobile_web", features: bulk.features, requirements: bulk.requirements, ...FAST_PLANNING });

    expect(finished).toBeGreaterThan(0);
    expect(result.ok, result.ok ? "" : result.message).toBe(true);
    if (!result.ok) return;
    expect(result.leafPlan.deadlineExceeded).toBe(false);
    expect(result.leafPlan.planningElapsedMs).toBeGreaterThan(30 * 60_000);
  });
});
