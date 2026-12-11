// covers: AREA-RESUME — checkpoint writes for one work item queue in order; a failed write does not block the next
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  loadCheckpoint,
  patchStageQueued,
  serialiseCheckpointWrite,
  type DevCompletedFeature,
} from "../../src/resume/checkpoint-store.js";
import { repoRoot } from "@ef-harness/test-kit";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function freshDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ef-checkpoint-serialise-"));
  dirs.push(dir);
  return dir;
}

const base = { projectId: "PROJ-1", workItemId: "WI-1", decisionsHash: "hash-1" };
const completed = (label: string) =>
  ({
    completedAt: 1,
    featurePlan: { id: label },
    sealReceipt: {},
    workerBriefs: [],
    hiddenChecks: [],
  }) as unknown as DevCompletedFeature;

describe("checkpoint writes for one work item", () => {
  it("two concurrent queued patches both land", async () => {
    const dataDir = freshDataDir();
    await Promise.all([
      patchStageQueued(dataDir, base, { stage: "planning", featureId: "F-A", feature: completed("A") }),
      patchStageQueued(dataDir, base, { stage: "planning", featureId: "F-B", feature: completed("B") }),
    ]);

    const loaded = loadCheckpoint(dataDir, base.workItemId);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(Object.keys(loaded.checkpoint.stages.planning?.completedFeatures ?? {}).sort()).toEqual(["F-A", "F-B"]);
  });

  it("a write that throws rejects only its own caller; the next queued write still runs", async () => {
    const first = serialiseCheckpointWrite("key-fail", () => {
      throw new Error("disk full");
    });
    const second = serialiseCheckpointWrite("key-fail", async () => 2);

    await expect(first).rejects.toThrow("disk full");
    await expect(second).resolves.toBe(2);
  });

  it("writes for one key run in the order they were queued, even when an earlier one is slow", async () => {
    const seen: string[] = [];
    const slow = serialiseCheckpointWrite("key-order", async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      seen.push("first");
    });
    const next = serialiseCheckpointWrite("key-order", () => {
      seen.push("second");
    });
    await Promise.all([slow, next]);
    expect(seen).toEqual(["first", "second"]);
  });
});
