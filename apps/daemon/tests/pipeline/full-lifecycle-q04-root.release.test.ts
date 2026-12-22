// covers: AREA-PLAN — deterministic planner feature roots (system tier)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { useTestClock } from "@ef-harness/test-kit";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";
import { swipeMatchSpecs } from "./full-lifecycle-planning-helpers.js";

useTestClock();
const stateDbPool = installMigratedStateDbTemplate("lifecycle-sim-q04");

const dirs: string[] = [];
afterEach(() => {
  closeOpenProjectStateDbs();
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe("zero-token full lifecycle planning", () => {
  it("Q04: the deterministic planner writes only under src/features/<slug>/", async () => {
    const specs = swipeMatchSpecs();
    const features = specs.features.map((feature) => ({ ...feature, writePaths: [`src/features/${feature.slug}/**`] }));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-roots-"));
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
      features,
      requirements: specs.requirements,
      maxLeafTasksTotal: 40,
      skipTaskAuthor: true,
      parallelism: { hardwareSlots: 1, providerSlots: 1 },
    });
    if (!result.ok) throw new Error(`Planning rejected (${result.reason}): ${result.message}`);
    const slugs = new Map(features.map((feature) => [feature.id, feature.slug]));
    const outside: string[] = [];
    for (const plan of result.featurePlans) {
      const rootPrefix = `src/features/${slugs.get(plan.featureId) ?? ""}/`;
      for (const task of [...plan.tasks, plan.integration]) {
        for (const file of task.files) {
          if (!file.startsWith(rootPrefix) && !file.startsWith(`tests/${slugs.get(plan.featureId) ?? ""}/`)) outside.push(file);
        }
      }
    }
    expect(outside).toEqual([]);
  });
});