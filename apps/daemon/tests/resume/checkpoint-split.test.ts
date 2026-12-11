// covers: AREA-DB — planning checkpoints write one feature file and still load the old single file
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHECKPOINT_WRITE_DEBOUNCE_MS,
  flushCheckpointWrites,
  loadCheckpoint,
  patchStage,
  type DevCompletedFeature,
  type DevPipelineCheckpoint,
} from "../../src/resume/checkpoint-store.js";

const dirs: string[] = [];

afterEach(() => {
  flushCheckpointWrites();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-checkpoint-split-"));
  dirs.push(dir);
  return dir;
}

function feature(id: string, marker: string): DevCompletedFeature {
  return {
    completedAt: 1,
    featurePlan: { featureId: id, schema: "feature-planner@1", tasks: [], integration: { id: "i", marker } } as DevCompletedFeature["featurePlan"],
    sealReceipt: { featureId: id } as DevCompletedFeature["sealReceipt"],
    workerBriefs: [],
  };
}

describe("split planning checkpoints", () => {
  it("writes one feature without rewriting the other feature file", () => {
    expect(CHECKPOINT_WRITE_DEBOUNCE_MS).toBeGreaterThanOrEqual(1_000);
    const dir = tempDir();
    const base = { projectId: "proj", workItemId: "WI-PROJECT", decisionsHash: "hash" };
    patchStage(dir, base, { stage: "planning", featureId: "F-Auth", feature: feature("F-Auth", "auth-v1"), now: 1 });
    flushCheckpointWrites();
    const authFile = path.join(dir, "dev-checkpoints", "WI-PROJECT", "planning", "F-Auth.json");
    const before = fs.readFileSync(authFile);
    patchStage(dir, base, { stage: "planning", featureId: "F-Deck", feature: feature("F-Deck", "deck-v1"), now: 2 });
    flushCheckpointWrites();
    expect(fs.readFileSync(authFile).equals(before)).toBe(true);
    const deck = fs.readFileSync(path.join(dir, "dev-checkpoints", "WI-PROJECT", "planning", "F-Deck.json"), "utf8");
    expect(deck).toContain("deck-v1");
    expect(deck).not.toContain("auth-v1");
  });

  it("loads a checkpoint saved in the old single-file shape", () => {
    const dir = tempDir();
    const fileDir = path.join(dir, "dev-checkpoints");
    fs.mkdirSync(fileDir, { recursive: true });
    const body: DevPipelineCheckpoint = {
      schema: "dev-checkpoint@1",
      projectId: "proj",
      workItemId: "WI-OLD",
      decisionsHash: "hash",
      updatedAt: 4,
      lastFailedStage: null,
      lastError: null,
      stages: {
        planning: {
          completedFeatures: {
            "F-Old": feature("F-Old", "from-single-file"),
          },
        },
      },
    };
    fs.writeFileSync(path.join(fileDir, "WI-OLD.json"), JSON.stringify(body), "utf8");
    const loaded = loadCheckpoint(dir, "WI-OLD");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const plan = loaded.checkpoint.stages.planning?.completedFeatures?.["F-Old"]?.featurePlan as { integration?: { marker?: string } };
    expect(plan.integration?.marker).toBe("from-single-file");
  });
});
