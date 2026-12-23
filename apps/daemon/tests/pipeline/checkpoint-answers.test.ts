// covers: AREA-PLAN — P1: a changed answer keeps the old work, and changing it back brings it back
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkpointFile, loadCheckpoint, patchStage, flushCheckpointWrites, swapCheckpointForAnswers, carryFeaturePlans } from "../../src/resume/checkpoint-store.js";

describe("answers that change and change back", () => {
  it("moves the old work aside and returns it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-answers-"));
    try {
      const save = (hash: string) => {
        patchStage(dir, { projectId: "p", workItemId: "w", decisionsHash: hash }, { stage: "research", value: { status: "completed" } as never, now: 1, lastFailedStage: null, lastError: null });
        flushCheckpointWrites();
      };
      const read = () => {
        const loaded = loadCheckpoint(dir, "w");
        return loaded.ok ? loaded.checkpoint : null;
      };
      save("aaaa");
      expect(swapCheckpointForAnswers(dir, "w", read()!, "bbbb")).toBeNull();
      expect(fs.existsSync(checkpointFile(dir, "w"))).toBe(false);
      save("bbbb");
      expect(swapCheckpointForAnswers(dir, "w", read()!, "aaaa")?.decisionsHash).toBe("aaaa");
      expect(read()?.stages.research).toBeDefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("feature plans across a change (M5)", () => {
  it("carries the untouched ones forward and brings all of them back when the answer goes back", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-carry-"));
    try {
      const feature = (id: string) => ({ completedAt: 1, featurePlan: { featureId: id }, sealReceipt: {}, workerBriefs: [], inputsHash: id, groupIds: [] });
      for (const id of ["F-A", "F-B"]) {
        patchStage(dir, { projectId: "p", workItemId: "w", decisionsHash: "aaaa" }, { stage: "planning", featureId: id, feature: feature(id) as never, now: 1 });
      }
      flushCheckpointWrites();
      const read = () => {
        const loaded = loadCheckpoint(dir, "w");
        if (!loaded.ok) throw new Error(loaded.reason);
        return loaded.checkpoint;
      };
      const old = read();
      expect(swapCheckpointForAnswers(dir, "w", old, "bbbb")).toBeNull();
      carryFeaturePlans(dir, old, { decisionsHash: "bbbb", drop: new Set(["F-B"]) });
      expect(Object.keys(read().stages.planning!.completedFeatures!)).toEqual(["F-A"]);
      expect(read().stages.planning!.completedFeatures!["F-A"]?.carried).toBe(true);
      const back = swapCheckpointForAnswers(dir, "w", read(), "aaaa");
      expect(Object.keys(back!.stages.planning!.completedFeatures!).sort()).toEqual(["F-A", "F-B"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
