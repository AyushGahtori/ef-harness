// covers: AREA-PLAN — poisoned feature plan repair (system tier)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { useTestClock } from "@ef-harness/test-kit";
import { deterministicFeaturePlan, deterministicOracle, type PlannerOracleModel } from "@ef-harness/planner";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";
import { poisonOracle, poisonPlan, swipeMatchSpecs } from "./full-lifecycle-planning-helpers.js";

useTestClock();
const stateDbPool = installMigratedStateDbTemplate("lifecycle-sim-poison");

const dirs: string[] = [];
afterEach(() => {
  closeOpenProjectStateDbs();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("zero-token full lifecycle planning", () => {
  it("repairs poisoned feature plans, colliding write scopes, and still emits the plan", async () => {
    const specs = swipeMatchSpecs();
    const repairNotes: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const model: PlannerOracleModel = {
      async complete(request) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise<void>((resolve) => queueMicrotask(resolve));
          const input = request.input && typeof request.input === "object" && !Array.isArray(request.input) ? request.input as Record<string, unknown> : {};
          if (typeof input.repairNote === "string") repairNotes.push(input.repairNote);
          const featureId = typeof input.featureId === "string" ? input.featureId : "";
          if (request.role === "feature-planner@1") {
            if (featureId === "F-Platform") return poisonPlan(input);
            const plan = deterministicFeaturePlan(request.input) as { tasks?: Record<string, unknown>[] };
            if ((featureId === "F-Feed" || featureId === "F-Chat") && plan.tasks?.[0]) {
              plan.tasks[0].files = ["src/shared/db.ts"];
              plan.tasks[0].write_scope = ["src/shared/db.ts"];
            }
            return plan;
          }
          if (featureId === "F-Platform") return poisonOracle();
          return deterministicOracle(request.input);
        } finally {
          inFlight -= 1;
        }
      },
    };
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-sim-"));
    dirs.push(root);
    const { stateDb, projectId } = stateDbPool.open();
    const planning = new PlanningStage({
      stateDb,
      workspaceDir: path.join(root, "workspace"),
      now: () => 1_700_000_000_000,
      // An offline run: with no model that can plan, the built-in stand-in plan is allowed (never in a real run).
      allowDeterministicFallback: true,
    });
    const result = await planning.run({
      projectId,
      projectKind: "web_saas",
      features: specs.features,
      requirements: specs.requirements,
      featureModel: model,
      maxLeafTasksTotal: 40,
      skipTaskAuthor: true,
      parallelism: { hardwareSlots: 2, providerSlots: 2 },
    });
    if (!result.ok) throw new Error(`Planning rejected (${result.reason}): ${result.message}`);
    expect(result.featurePlans).toHaveLength(4);
    expect(result.traceability.passed).toBe(true);
    expect(repairNotes.some((note) => note.includes("file_outside_feature_root") || note.includes("outside src/"))).toBe(true);
    expect(result.compiledTasks.filter((task) => task.writeScope.includes("src/shared/db.ts"))).toEqual([]);
    expect(repairNotes.some((note) => note.includes("zero_assertions"))).toBe(true);
    expect(maxInFlight).toBeGreaterThanOrEqual(2);
  });
});