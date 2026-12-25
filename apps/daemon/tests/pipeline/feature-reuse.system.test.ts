// covers: AREA-PLAN — M5: after a change, only the features it touches are planned by the model again
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { deterministicFeaturePlan, deterministicOracle, type PlannerOracleModel } from "@ef-harness/planner";
import { featureInputsHash } from "../../src/pipeline/feature-reuse.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import type { DevCompletedFeature } from "../../src/resume/checkpoint-store.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("feature-reuse");
const dirs: string[] = [];
afterEach(() => {
  closeOpenProjectStateDbs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function specs(matchesOutcome: string) {
  const feature = (id: string) => ({
    id,
    slug: id.toLowerCase().replace(/^f-/, ""),
    title: id.slice(2),
    dependsOn: [] as const,
    verticalSlice: true,
    surface: "web" as const,
    writePaths: [`src/${id.toLowerCase()}/store.ts`],
  });
  const requirement = (featureId: string, outcome: string) => ({
    id: `REQ-${featureId}-001`,
    featureId,
    title: `${featureId} behavior`,
    ears: `When ${featureId} runs, the store shall persist ${outcome}.`,
    oracleSketch: `${outcome} is observable.`,
    touches: ["interactive_ui"],
    kind: "ui" as const,
    entryPoint: `role=main[name=${featureId}]`,
    files: [`src/${featureId.toLowerCase()}/behavior.ts`],
  });
  return {
    features: [feature("F-Matches"), feature("F-Profiles")],
    requirements: [requirement("F-Matches", matchesOutcome), requirement("F-Profiles", "the profile")],
  };
}

describe("planning again after a change (M5)", () => {
  it("asks the model only about the feature the change touched", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-feature-reuse-"));
    dirs.push(rootDir);
    const { stateDb, projectId } = stateDbPool.open();
    const planned: string[] = [];
    /** A task whose saved hash is unchanged is not written again, so no model call is paid for its detail. */
    const detailHashes = (): Record<string, unknown> =>
      Object.fromEntries(
        (stateDb.writer.all("SELECT id, json_extract(fields, '$.detail_hash') AS hash FROM nodes WHERE kind = 'task' AND json_extract(fields, '$.feature') = 'F-Profiles' AND json_extract(fields, '$.detail_hash') IS NOT NULL") as { id: string; hash: unknown }[]).map((row) => [row.id, row.hash]),
      );
    const model: PlannerOracleModel = {
      complete: async (request) => {
        if (request.role === "feature-planner@1") {
          planned.push((request.input as { featureId: string }).featureId);
          return deterministicFeaturePlan(request.input);
        }
        return deterministicOracle(request.input);
      },
    } as PlannerOracleModel;
    const saved: Record<string, DevCompletedFeature> = {};
    const run = (outcome: string, cached: Record<string, DevCompletedFeature>) =>
      new PlanningStage({ stateDb, workspaceDir: path.join(rootDir, "workspace"), now: () => 1_700_000_000_000 }).run({
        projectId,
        projectKind: "mobile_web",
        ...specs(outcome),
        parallelism: { hardwareSlots: 1, providerSlots: 1 },
        featureModel: model,
        cachedPlanning: { completedFeatures: cached },
        onFeatureCompleted: (id, data) => {
          saved[id] = data;
        },
      });

    expect((await run("the match", {})).ok).toBe(true);
    expect(planned.sort()).toEqual(["F-Matches", "F-Profiles"]);
    const first = { ...saved };
    const firstHashes = detailHashes();
    planned.length = 0;

    const carried = Object.fromEntries(Object.entries(first).map(([id, feature]) => [id, { ...feature, carried: true }]));
    expect((await run("the mutual match", carried)).ok).toBe(true);
    expect(planned).toEqual(["F-Matches"]);
    expect(Object.values(firstHashes).length).toBeGreaterThan(0);
    expect(Object.values(firstHashes).every((hash) => typeof hash === "string")).toBe(true);
    expect(detailHashes()).toEqual(firstHashes);
    expect(saved["F-Profiles"]?.groupIds).toEqual(first["F-Profiles"]?.groupIds);
    expect(saved["F-Profiles"]?.carried).toBe(false);
  }, 120_000);
});

describe("planning the same project again", () => {
  it("writes each task's brief afresh: an earlier brief is never part of the next one", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-brief-again-"));
    dirs.push(rootDir);
    const { stateDb, projectId } = stateDbPool.open();
    const run = () =>
      new PlanningStage({ stateDb, workspaceDir: path.join(rootDir, "workspace"), now: () => 1_700_000_000_000 }).run({
        projectId,
        projectKind: "mobile_web",
        ...specs("the match"),
        parallelism: { hardwareSlots: 1, providerSlots: 1 },
        featureModel: {
          complete: async (request) => (request.role === "feature-planner@1" ? deterministicFeaturePlan(request.input) : deterministicOracle(request.input)),
        } as PlannerOracleModel,
      });
    /** Words of each task's saved brief. It grew by the whole earlier brief each time, until planning refused it as too big. */
    const sizes = (): [string, number][] =>
      (stateDb.writer.all("SELECT id, json_extract(fields, '$.compiled_brief_text') AS brief FROM nodes WHERE kind = 'task' AND status = 'active' ORDER BY id") as { id: string; brief: string | null }[])
        .flatMap((row) => (row.brief === null ? [] : [[row.id, row.brief.split(/\s+/).length] as [string, number]]));

    const start = await run();
    expect(start.ok ? "planned" : `${start.reason}: ${start.message}`).toBe("planned");
    const first = sizes();
    expect(first.length).toBeGreaterThan(0);
    for (let again = 0; again < 2; again += 1) {
      const next = await run();
      expect(next.ok ? "planned" : `${next.reason}: ${next.message}`).toBe("planned");
    }
    expect(sizes()).toEqual(first);
  }, 120_000);
});

describe("a plan that is refused", () => {
  it("is refused before any task text is written", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-refused-first-"));
    dirs.push(rootDir);
    const { stateDb, projectId } = stateDbPool.open();
    const tooMuch = Array.from({ length: 4_000 }, (_, index) => `word${String(index)}`).join(" ");
    const result = await new PlanningStage({ stateDb, workspaceDir: path.join(rootDir, "workspace"), now: () => 1_700_000_000_000 }).run({
      projectId,
      projectKind: "mobile_web",
      ...specs(tooMuch),
      parallelism: { hardwareSlots: 1, providerSlots: 1 },
      featureModel: {
        complete: async (request) => (request.role === "feature-planner@1" ? deterministicFeaturePlan(request.input) : deterministicOracle(request.input)),
      } as PlannerOracleModel,
    });
    expect(result.ok ? "planned" : result.reason).toBe("oversized_must_task");
    expect(stateDb.writer.all("SELECT id FROM nodes WHERE kind = 'task' AND json_extract(fields, '$.detail') IS NOT NULL")).toEqual([]);
  }, 120_000);

  it("can be checked alone: nothing is written and no task text asked for", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-check-only-"));
    dirs.push(rootDir);
    const { stateDb, projectId } = stateDbPool.open();
    const result = await new PlanningStage({ stateDb, workspaceDir: path.join(rootDir, "workspace"), now: () => 1_700_000_000_000 }).run({
      projectId,
      projectKind: "mobile_web",
      ...specs("the match"),
      parallelism: { hardwareSlots: 1, providerSlots: 1 },
      featureModel: {
        complete: async (request) => (request.role === "feature-planner@1" ? deterministicFeaturePlan(request.input) : deterministicOracle(request.input)),
      } as PlannerOracleModel,
      checkOnly: true,
    });
    expect(result.ok ? "planned" : result.reason).toBe("checks_passed");
    expect(stateDb.writer.all("SELECT id FROM nodes WHERE kind = 'task' AND json_extract(fields, '$.detail') IS NOT NULL")).toEqual([]);
  }, 120_000);
});

describe("what decides whether a saved feature plan is used again", () => {
  const inputs = (brief: string, story: string) => ({ feature: { id: "F-Menu" }, product: { owner_brief: brief, capabilities: [{ story }] } });

  it("is the feature's own part of the product plan, not the owner's growing brief", () => {
    expect(featureInputsHash(inputs("A bakery app.", "See breads"))).toBe(featureInputsHash(inputs("A bakery app.\nAlso show the hours.", "See breads")));
    expect(featureInputsHash(inputs("A bakery app.", "See breads"))).not.toBe(featureInputsHash(inputs("A bakery app.", "See cakes")));
  });
});
