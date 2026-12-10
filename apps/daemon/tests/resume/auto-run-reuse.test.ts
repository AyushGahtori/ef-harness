// covers: AREA-DB — auto run reuses a finished checkpoint
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeDecisionsHash, saveAtomic, type DevPipelineCheckpoint } from "../../src/resume/checkpoint-store.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

function fixture() {
  const dir = tempDir("ef-auto-reuse");
  const stateDb = { writer: { all: () => [] as unknown[] } };
  const turns = [{ role: "user", text: "build a tinder style shop" }];
  const hash = computeDecisionsHash(stateDb);
  const checkpoint = {
    schema: "dev-checkpoint@1",
    projectId: "p",
    workItemId: "WI-PROJECT",
    decisionsHash: hash,
    updatedAt: 1,
    lastFailedStage: null,
    lastError: null,
    stages: {
      spec_expansion: { completedAt: 1, expandedSpec: {} },
      research: { completedAt: 2, citations: [] },
    },
  } as unknown as DevPipelineCheckpoint;
  saveAtomic(dir, checkpoint);
  const runtime = { stateDbPath: path.join(dir, "state.db"), workItemId: "WI-PROJECT", stateDb };
  const self = { projectRuntime: { listTurns: () => turns } };
  const prepare = (resume: unknown) =>
    (PipelineOrchestrator.prototype.prepareDevResume as unknown as (r: unknown, o: unknown) => ReturnType<PipelineOrchestrator["prepareDevResume"]>).call(self, runtime, resume);
  return { prepare, dir };
}

describe("automatic and retry runs reuse matching checkpoints", () => {
  it("reuses spec and research when no resume options are passed", () => {
    const { prepare } = fixture();
    const dev = prepare(undefined);
    expect(dev.reuseSpec).toBe(true);
    expect(dev.reuseResearch).toBe(true);
    expect(dev.reuseArchitecture).toBe(false);
  });

  it("still runs fresh when resume explicitly disables checkpoints", () => {
    const { prepare } = fixture();
    const dev = prepare({ useCheckpoints: false });
    expect(dev.reuseSpec).toBe(false);
  });

  it("drops the checkpoint when the decisions changed", () => {
    const { prepare, dir } = fixture();
    const file = path.join(dir, "dev-checkpoints", "WI-PROJECT.json");
    const body = JSON.parse(fs.readFileSync(file, "utf8"));
    body.decisionsHash = "stale";
    fs.writeFileSync(file, JSON.stringify(body));
    expect(prepare(undefined).reuseSpec).toBe(false);
  });
});
