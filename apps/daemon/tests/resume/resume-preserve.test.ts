// covers: AREA-DB — resume preserves the work already done
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ResumeController } from "../../src/resume/resume-controller.js";
import { clearCheckpoint, computeDecisionsHash, loadCheckpoint, saveAtomic, type DevPipelineCheckpoint } from "../../src/resume/checkpoint-store.js";
import { PipelineOrchestrator } from "../../src/pipeline/pipeline-orchestrator.js";
import { tempDir } from "@ef-harness/test-kit/temp.js";

const dirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function savedCheckpoint(dir: string): DevPipelineCheckpoint {
  const stateDb = { writer: { all: () => [] }, getMeta: () => null };
  const completedFeatures = Object.fromEntries(
    ["F-Platform", "F-Catalog", "F-Auth", "F-WebShell", "F-Onboarding", "F-Account", "F-Deck"].map((id) => [
      id,
      { completedAt: 1, featurePlan: { featureId: id }, sealReceipt: { featureId: id }, workerBriefs: [] },
    ]),
  );
  const checkpoint = {
    schema: "dev-checkpoint@1",
    projectId: "proj",
    workItemId: "WI-PROJECT",
    decisionsHash: computeDecisionsHash(stateDb),
    updatedAt: 10,
    lastFailedStage: null,
    lastError: null,
    stages: { planning: { completedFeatures } },
  } as unknown as DevPipelineCheckpoint;
  saveAtomic(dir, checkpoint);
  return checkpoint;
}

function runtime(dir: string) {
  const stateDb = { mode: "readwrite" as const, writer: { all: () => [] }, getMeta: () => null };
  return {
    activeProject: () => ({
      projectId: "proj",
      workItemId: "WI-PROJECT",
      stateDbPath: path.join(dir, "state.db"),
      stateDb,
      phase: "planning",
      workspaceDir: dir,
      title: "Swipe",
    }),
    listTurns: () => [],
  };
}

describe("dev resume preserves finished feature plans", () => {
  it("does not clear completed features on an in-place resume", async () => {
    const dir = tempDir("ef-resume-keep");
    dirs.push(dir);
    savedCheckpoint(dir);
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: runtime(dir) as never,
      modelGateway: {} as never,
      canvasSessionFor: () => undefined as never,
      onEvents: () => undefined,
    });
    vi.spyOn(PipelineOrchestrator.prototype, "executePipeline" as never).mockImplementation(async function (
      this: PipelineOrchestrator,
      active: never,
      _readiness: never,
      resumeOptions: never,
    ) {
      (this as unknown as { prepareDevResume: (runtime: unknown, resume: unknown) => unknown }).prepareDevResume(active, resumeOptions);
      return { status: "rejected", stage: "planning", reason: "stopped", errors: [] };
    });
    const controller = new ResumeController(runtime(dir) as never, orchestrator, { isRunning: false } as never);
    await controller.resume({});
    const loaded = loadCheckpoint(dir, "WI-PROJECT");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(Object.keys(loaded.checkpoint.stages.planning?.completedFeatures ?? {})).toHaveLength(7);
  });

  it("clears planning only when the caller asks to rerun that stage", async () => {
    const dir = tempDir("ef-resume-reset");
    dirs.push(dir);
    savedCheckpoint(dir);
    const seen: Array<Record<string, unknown>> = [];
    const pipeline = {
      isRunning: () => false,
      resumeFromCheckpoint: async (options: Record<string, unknown>) => {
        seen.push(options);
        return { status: "rejected", stage: "planning", reason: "stopped", errors: [] };
      },
    };
    const controller = new ResumeController(runtime(dir) as never, pipeline as never, { isRunning: false } as never);
    await controller.resume({ fromStage: "planning", resetFromStage: true });
    expect(seen[0]).toMatchObject({ useCheckpoints: true, fromStage: "planning", resetFromStage: true });

    const orchestrator = new PipelineOrchestrator({
      projectRuntime: runtime(dir) as never,
      modelGateway: {} as never,
      canvasSessionFor: () => undefined as never,
      onEvents: () => undefined,
    });
    const project = runtime(dir).activeProject();
    (orchestrator as unknown as { prepareDevResume: (active: unknown, resume: unknown) => unknown }).prepareDevResume(project, {
      useCheckpoints: true,
      fromStage: "planning",
      resetFromStage: true,
    });
    const loaded = loadCheckpoint(dir, "WI-PROJECT");
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.checkpoint.stages.planning).toBeUndefined();
    clearCheckpoint(dir, "WI-PROJECT", "planning");
  });
});
