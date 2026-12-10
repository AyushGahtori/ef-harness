// covers: AREA-PLAN — a stopped plan drops only the named feature's saved plan, so Retry plans that feature again
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadCheckpoint, patchStage, saveAtomic, type DevPipelineCheckpoint } from "../../src/resume/checkpoint-store.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("checkpoint removal of one planned feature", () => {
  it("removes only the named feature and keeps the other saved plans", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-checkpoint-remove-"));
    dirs.push(dir);
    const base = { projectId: "proj-1", workItemId: "WI-1", decisionsHash: "hash-1" };
    saveAtomic(dir, {
      schema: "dev-checkpoint@1",
      ...base,
      updatedAt: 10,
      lastFailedStage: null,
      lastError: null,
      stages: { planning: { completedFeatures: {} } },
    } as unknown as DevPipelineCheckpoint);
    const plan = (featureId: string) => ({ featurePlan: { featureId }, sealReceipt: {}, workerBriefs: [] });
    patchStage(dir, base, { stage: "planning", featureId: "F-Onboarding", feature: plan("F-Onboarding") as never, now: 11 });
    patchStage(dir, base, { stage: "planning", featureId: "F-Matches", feature: plan("F-Matches") as never, now: 12 });

    patchStage(dir, base, { stage: "planning", featureId: "F-Onboarding", removeFeature: true, now: 13 });

    const loaded = loadCheckpoint(dir, "WI-1");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const completed = loaded.checkpoint.stages.planning?.completedFeatures ?? {};
    expect(Object.keys(completed)).toEqual(["F-Matches"]);
  });
});
