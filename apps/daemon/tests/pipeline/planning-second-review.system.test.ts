// covers: AREA-PLAN — the second-model review is off by default and makes no call when off; when on it runs once per clean plan
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { readPlanReview, reviewNotes } from "../../src/pipeline/plan-walk.js";
import { BudgetExceededError } from "../../src/models/model-gateway.js";
import { PlanningStage } from "../../src/pipeline/planning-stage.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("planning-second-review");
const FAST_PLANNING = { skipTaskAuthor: true as const, parallelism: { hardwareSlots: 1, providerSlots: 1 } };

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  closeOpenProjectStateDbs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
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

function oneRequirementEach() {
  const { features, requirements } = twoFeatureSpecs();
  return { features, requirements: requirements.filter((item) => item.id.endsWith("001")) };
}

async function runPlanning(secondModelReview: boolean | undefined) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-review-"));
  dirs.push(rootDir);
  const { stateDb, projectId } = stateDbPool.open();
  const planning = new PlanningStage({
    stateDb,
    workspaceDir: path.join(rootDir, "workspace"),
    now: () => 1_700_000_000_000,
    ...(secondModelReview !== undefined ? { secondModelReview } : {}),
  });
  return planning.run({ projectId, projectKind: "mobile_web", ...twoFeatureSpecs(), ...FAST_PLANNING });
}

describe("second-model review (WP17)", () => {
  it("makes no review call when the setting is off (the default)", async () => {
    const review = vi.spyOn(PlanningStage.prototype, "runSecondModelReview");
    await runPlanning(undefined);
    expect(review).not.toHaveBeenCalled();
  }, 120_000);

  it("is one call to the architect role, and an answer with no blockers names none", async () => {
    const calls: Array<{ role: string; systemPrompt: string | undefined }> = [];
    const gateway = {
      adapterForRole: (role: string) => ({
        completeJson: async (input: { systemPrompt?: string }) => {
          calls.push({ role, systemPrompt: input.systemPrompt });
          return { parsed: { blockers: [] }, text: "", role, provider: "x", model: "x", usage: {}, costMicroUsd: 0 };
        },
      }),
    };
    const { stateDb } = stateDbPool.open();
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-review-call-"));
    dirs.push(rootDir);
    const planning = new PlanningStage({ stateDb, workspaceDir: path.join(rootDir, "ws"), now: () => 1, modelGateway: gateway as never });
    const blockers = await planning.runSecondModelReview({ system: "review", user: "plan" });
    expect(blockers).toEqual([]);
    expect(calls).toEqual([{ role: "architect", systemPrompt: "review" }]);
  });
});

describe("weaker parts of a plan", () => {
  it("says how many build steps got only a fixed text because the model gave none that could be used", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-weak-"));
    dirs.push(rootDir);
    const { stateDb, projectId } = stateDbPool.open();
    const planning = new PlanningStage({ stateDb, workspaceDir: path.join(rootDir, "workspace"), now: () => 1_700_000_000_000, allowDeterministicFallback: true });
    const result = await planning.run({ projectId, projectKind: "mobile_web", ...oneRequirementEach(), parallelism: FAST_PLANNING.parallelism });
    if (!result.ok) throw new Error(result.message);

    const node = { fork: () => node, prime: () => {}, ask: async () => ({ nonsense: true }), repair: async () => ({ nonsense: true }) };
    vi.spyOn(PlanningStage.prototype, "taskAuthorPort").mockReturnValue({ open: () => node });
    await planning.authorTaskDetails(result.featurePlans, result.masterPlan, { useModel: true, parallelism: 1 });
    expect(reviewNotes(readPlanReview(stateDb)).join("\n")).toMatch(/[1-9]\d* build steps have only a general description/);
  }, 120_000);

  it("stops when the money runs out, instead of going on with steps nobody wrote", async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-spent-"));
    dirs.push(rootDir);
    const { stateDb, projectId } = stateDbPool.open();
    const planning = new PlanningStage({ stateDb, workspaceDir: path.join(rootDir, "workspace"), now: () => 1_700_000_000_000, allowDeterministicFallback: true });
    const result = await planning.run({ projectId, projectKind: "mobile_web", ...oneRequirementEach(), parallelism: FAST_PLANNING.parallelism });
    if (!result.ok) throw new Error(result.message);

    const asked: string[] = [];
    const broke = new BudgetExceededError(10_000_000, 0, 10_000_000);
    const ask = async (_words: unknown, meta: { taskId: string }): Promise<never> => {
      asked.push(meta.taskId);
      throw broke;
    };
    const node = { fork: () => node, prime: () => {}, ask, repair: ask };
    vi.spyOn(PlanningStage.prototype, "taskAuthorPort").mockReturnValue({ open: () => node } as never);
    // The built-in planner names its tasks after internal groups, which a prompt may never show.
    const plans = JSON.parse(JSON.stringify(result.featurePlans).replaceAll("LEAFGROUP", "REQ")) as typeof result.featurePlans;
    expect(plans.flatMap((plan) => plan.tasks).length).toBeGreaterThan(1);
    expect(await planning.authorTaskDetails(plans, result.masterPlan, { useModel: true, parallelism: 1 })).toBe(broke.message);
    expect(new Set(asked).size).toBe(1);
  }, 120_000);
});
