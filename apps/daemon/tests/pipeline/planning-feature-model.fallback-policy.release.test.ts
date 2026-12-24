// covers: AREA-PLAN — a feature the model cannot plan fails visibly, never as a silent stand-in plan
import { BudgetExceededError } from "../../src/models/model-gateway.js";
import { isAutoRetryableFailure } from "../../src/pipeline/pipeline-orchestrator.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { closeOpenProjectStateDbs } from "@ef-harness/db";
import { deterministicFeaturePlan, deterministicOracle, type PlannerOracleModel } from "@ef-harness/planner";
import { SavedProviderKeyUnavailableError } from "../../src/connections/usage-and-keys.js";
import { normalizeFeaturePlanPayload } from "../../src/pipeline/feature-plan-guard.js";
import { repairHint } from "../../src/pipeline/planning-feature-model.js";
import { PlanningStage, type PlanningStageOptions } from "../../src/pipeline/planning-stage.js";
import type { DevCompletedFeature } from "../../src/resume/checkpoint-store.js";
import { installMigratedStateDbTemplate } from "./state-db-template.js";

const stateDbPool = installMigratedStateDbTemplate("planning-fallback-policy");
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

/** Two features, two requirements each. */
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

interface Answer {
  (featureId: string, call: number, input: unknown): unknown;
}

/** A stand-in for the feature-planner model: answers each feature's calls in turn and counts them. */
function scriptedModel(answer: Answer) {
  const callsByFeature = new Map<string, number>();
  const model: PlannerOracleModel = {
    complete: async (request) => {
      if (request.role !== "feature-planner@1") return deterministicOracle(request.input);
      const featureId = String((request.input as { featureId?: unknown }).featureId ?? "");
      const call = (callsByFeature.get(featureId) ?? 0) + 1;
      callsByFeature.set(featureId, call);
      return answer(featureId, call, request.input);
    },
  } as PlannerOracleModel;
  return { model, callsFor: (featureId: string) => callsByFeature.get(featureId) ?? 0 };
}

/**
 * The scripted model's answer for a real plan. The planner's deterministic output names its leaf group (LEAFGROUP-) in the
 * write scopes, which is the stand-in shape G3 blocks; a real answer names real files, so those scopes are renamed here.
 */
function realPlanFrom(input: unknown) {
  const plan = deterministicFeaturePlan(input as Parameters<typeof deterministicFeaturePlan>[0]);
  return JSON.parse(JSON.stringify(plan).replace(/"(write_scope|files)":\[[^\]]*\]/g, (match) => match.replace(/LEAFGROUP-/g, "leaf-")));
}

/** One project and one planning stage per test: every run in a test shares the same state DB, as a real Retry does. */
function newPlanning(options: Partial<PlanningStageOptions> = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-plan-fallback-"));
  dirs.push(rootDir);
  const logs: Array<{ event: string; fields: Record<string, unknown> }> = [];
  const { stateDb, projectId } = stateDbPool.open();
  const planning = new PlanningStage({
    stateDb,
    workspaceDir: path.join(rootDir, "workspace"),
    now: () => 1_700_000_000_000,
    networkRetryDelaysMs: [0],
    onLog: (_level, event, fields) => logs.push({ event, fields }),
    ...options,
  });
  return { planning, logs, projectId };
}

describe("feature planning never writes a stand-in plan in a real run", () => {
  it("retries a dropped connection and keeps the real plan, with no template and no LEAFGROUP task", async () => {
    const { planning, logs, projectId } = newPlanning();
    const { model, callsFor } = scriptedModel((featureId, call, input) => {
      if (featureId === "F-Matches" && call === 1) throw new TypeError("fetch failed");
      return realPlanFrom(input);
    });
    const completed: Array<[string, DevCompletedFeature]> = [];
    const result = await planning.run({
      projectId,
      projectKind: "mobile_web",
      ...twoFeatureSpecs(),
      ...FAST_PLANNING,
      featureModel: model,
      onFeatureCompleted: (featureId, value) => completed.push([featureId, value]),
    });

    expect(result.ok).toBe(true);
    expect(callsFor("F-Matches")).toBe(2);
    expect(logs.some((line) => line.event === "planning.feature_model.network_retry")).toBe(true);
    expect(logs.some((line) => line.event === "planning.feature_model.schema_fallback")).toBe(false);
    expect(completed.map(([featureId]) => featureId).sort()).toEqual(["F-Matches", "F-Profiles"]);
    for (const [, value] of completed) {
      const tasks = [...value.featurePlan.tasks, value.featurePlan.integration];
      expect(tasks.some((task) => task.id.startsWith("LEAFGROUP"))).toBe(false);
    }
  }, 120_000);

  it("a missing or rejected provider key is a visible stage failure that names the key, and nothing is checkpointed", async () => {
    const { planning, projectId } = newPlanning();
    const { model, callsFor } = scriptedModel(() => {
      throw new SavedProviderKeyUnavailableError("the vault could not be opened");
    });
    const completed: string[] = [];
    const result = await planning.run({
      projectId,
      projectKind: "mobile_web",
      ...twoFeatureSpecs(),
      ...FAST_PLANNING,
      featureModel: model,
      onFeatureCompleted: (featureId) => completed.push(featureId),
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("provider_key_unavailable");
    expect(result.message).toMatch(/provider key/);
    expect(result.message).toMatch(/Settings → EF Harness/);
    expect(completed).toEqual([]);
    // A key error is not transient: it is not retried, so each feature is asked once.
    expect(callsFor("F-Profiles") + callsFor("F-Matches")).toBeLessThanOrEqual(2);
  }, 120_000);

  it("a used-up spending cap is named as such, not blamed on the features or the model", async () => {
    const { planning, projectId } = newPlanning();
    const { model } = scriptedModel(() => {
      throw new BudgetExceededError(10_160_000, 0, 10_000_000);
    });
    const result = await planning.run({ projectId, projectKind: "mobile_web", ...twoFeatureSpecs(), ...FAST_PLANNING, featureModel: model });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe("spending_cap_reached");
    expect(result.message).toBe("Spending cap reached: $10.16 of $10.00 used on this project. Raise the cap to continue. Then press Retry: what is already planned is kept.");
    expect(isAutoRetryableFailure("planning", result.errors[0] ?? "", result.reason)).toBe(false);
  }, 120_000);

  it("repairs used up: the stage fails naming the feature, keeps the other feature, and Retry plans only the failed one", async () => {
    const { planning, projectId } = newPlanning();
    const first = scriptedModel((featureId, _call, input) =>
      featureId === "F-Matches" ? {} : realPlanFrom(input),
    );
    const checkpointed = new Map<string, DevCompletedFeature>();
    const failed = await planning.run({
      projectId,
      projectKind: "mobile_web",
      ...twoFeatureSpecs(),
      ...FAST_PLANNING,
      featureModel: first.model,
      onFeatureCompleted: (featureId, value) => checkpointed.set(featureId, value),
    });

    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    expect(failed.reason).toBe("feature_plans_failed");
    expect(failed.message).toBe("Could not plan: Match Inbox — press Retry");
    expect(failed.message).not.toContain("Horse Profiles");
    // The explicit-model path asks once and repairs once; the production session path repairs MAX_FEATURE_REPAIRS times.
    expect(first.callsFor("F-Matches")).toBe(2);
    expect([...checkpointed.keys()]).toEqual(["F-Profiles"]);

    const retry = scriptedModel((_featureId, _call, input) => realPlanFrom(input));
    const replanned: string[] = [];
    const kept = checkpointed.get("F-Profiles");
    const result = await planning.run({
      projectId,
      projectKind: "mobile_web",
      ...twoFeatureSpecs(),
      ...FAST_PLANNING,
      featureModel: retry.model,
      cachedPlanning: { completedFeatures: kept ? { "F-Profiles": kept } : {} } as never,
      onFeatureCompleted: (featureId) => replanned.push(featureId),
    });

    expect(result.ok).toBe(true);
    expect(retry.callsFor("F-Profiles")).toBe(0);
    expect(retry.callsFor("F-Matches")).toBeGreaterThan(0);
    // The kept feature may be saved again with the run's mechanical fixes. It is not planned again (no call above).
    expect(replanned.filter((id) => id !== "F-Profiles")).toEqual(["F-Matches"]);
  }, 120_000);

  it("offline runs with the flag keep the stand-in plan, but a stand-in feature is never checkpointed", async () => {
    const { planning, projectId } = newPlanning({ allowDeterministicFallback: true });
    const { model } = scriptedModel((featureId, _call, input) => {
      if (featureId === "F-Matches") throw new Error("model returned nothing usable");
      return realPlanFrom(input);
    });
    const checkpointed: string[] = [];
    const result = await planning.run({
      projectId,
      projectKind: "mobile_web",
      ...twoFeatureSpecs(),
      ...FAST_PLANNING,
      featureModel: model,
      onFeatureCompleted: (featureId) => checkpointed.push(featureId),
    });

    expect(result.ok).toBe(true);
    expect(checkpointed).toEqual(["F-Profiles"]);
  }, 120_000);
});

describe("feature-plan payload normalisation and repair messages", () => {
  const context = {
    featureId: "F-Matches",
    featureSlug: "matches",
    contracts: [],
    entities: [],
  } as unknown as Parameters<typeof normalizeFeaturePlanPayload>[1];

  it("turns a blank, missing or non-string export_name into null, and keeps a real one", () => {
    const payload = (exportName: unknown) => ({
      checks: [{ id: "C1", entry_point: "src/matches/inbox.ts", export_name: exportName }],
    });
    const exportNameOf = (raw: unknown) =>
      ((normalizeFeaturePlanPayload(raw, context) as { checks: Array<{ export_name: unknown }> }).checks[0] ?? { export_name: "missing" })
        .export_name;

    expect(exportNameOf(payload(""))).toBeNull();
    expect(exportNameOf(payload("   "))).toBeNull();
    expect(exportNameOf(payload(42))).toBeNull();
    expect(exportNameOf({ checks: [{ id: "C1", entry_point: "src/matches/inbox.ts" }] })).toBeNull();
    expect(exportNameOf(payload("InboxScreen"))).toBe("InboxScreen");
  });

  it("the repair message quotes the bad value, the expected form and the feature's contract routes", () => {
    const hint = repairHint(
      new Error("checks[0].export_name must be a string or null"),
      { checks: [{ export_name: "" }] },
      ["/api/matches"],
    );
    expect(hint).toContain('export_name was ""');
    expect(hint).toContain("non-empty export name, or null");
    expect(hint).toContain("contract routes are /api/matches");
  });
});
