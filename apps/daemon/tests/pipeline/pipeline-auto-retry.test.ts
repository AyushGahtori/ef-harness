// covers: AREA-PIPELINE — automatic 3x retry on transient/stage failures without premature Retry card
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeOpenProjectStateDbs, openProjectStateDb } from "@ef-harness/db";
import { tempDir } from "@ef-harness/test-kit";
import {
  isAutoRetryableFailure,
  PipelineOrchestrator,
  type PipelineBusEvent,
} from "../../src/pipeline/pipeline-orchestrator.js";
import { SpecExpansionStage } from "../../src/pipeline/spec-expansion-stage.js";
import { CanvasDaemonSession } from "../../src/canvas/session.js";

function makeRuntime(rootDir: string, workspaceDir: string, projectId: string) {
  const stateDb = openProjectStateDb({ rootDir, projectId });
  const stateDbPath = path.join(rootDir, "projects", projectId, "state.db");
  let phase = "planning";
  const active = {
    projectId,
    workItemId: "WI-PROJECT",
    stateDbPath,
    stateDb,
    get phase() {
      return phase;
    },
    workspaceDir,
    title: "Auto Retry Test",
    discovery: {
      repo: {
        getDecision: () => null,
        findDecisionByCriterion: () => null,
        allocateChangeSet: () => ({ id: "cs-1", rev: 1 }),
        latestScope: () => null,
        listDecisions: () => [],
        insertDecision: () => undefined,
        insertScope: () => undefined,
        insertScopeCriterion: () => undefined,
      },
    },
  };
  return {
    stateDb,
    projectRuntime: {
      activeProject: () => active,
      setPhase: (next: string) => {
        phase = next;
      },
      saveActiveCard: () => undefined,
      listTurns: () => [],
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isAutoRetryableFailure", () => {
  it("allows retrying normal stage failures and refuses non-retryable ones", () => {
    expect(isAutoRetryableFailure("architecture", "node reference does not resolve")).toBe(true);
    expect(isAutoRetryableFailure("planning", "feature plan schema mismatch")).toBe(true);
    expect(isAutoRetryableFailure("spec_expansion", "model timed out")).toBe(true);

    expect(isAutoRetryableFailure("discovery", "anything")).toBe(false);
    expect(isAutoRetryableFailure("architecture", "No enabled provider key for deepseek")).toBe(false);
    expect(isAutoRetryableFailure("planning", "Project budget cap exceeded")).toBe(false);
    expect(isAutoRetryableFailure("architecture", "Daemon is stopping.")).toBe(false);
    expect(isAutoRetryableFailure("planning", "Stage aborted by shutdown")).toBe(false);
    expect(isAutoRetryableFailure("planning", "Missing: the account deletion capability. Press Retry to plan those features again.")).toBe(false);
    expect(isAutoRetryableFailure("planning", "any message", "plan_incomplete")).toBe(false);
    expect(isAutoRetryableFailure("planning", "any message", "ownership_conflict")).toBe(false);
    expect(isAutoRetryableFailure("planning", "any message", "paperwork_budget_exceeded")).toBe(false);
  });
});

describe("PipelineOrchestrator automatic retries", () => {
  it("retries up to 3 times automatically with status=retrying before emitting pipeline.failed", async () => {
    const rootDir = tempDir("auto-retry");
    const workspaceDir = tempDir("auto-retry-ws");
    const { stateDb, projectRuntime } = makeRuntime(rootDir, workspaceDir, "proj-auto-retry");
    const events: PipelineBusEvent[] = [];
    let specCalls = 0;

    vi.spyOn(SpecExpansionStage.prototype, "run").mockImplementation(async () => {
      specCalls += 1;
      throw new Error(`transient spec failure #${String(specCalls)}`);
    });

    const orchestrator = new PipelineOrchestrator({
      projectRuntime: projectRuntime as never,
      modelGateway: {} as never,
      canvasSessionFor: () => new CanvasDaemonSession({ stateDb }),
      onEvents: (batch) => events.push(...batch),
      maxAutoRetries: 3,
      disableZ3Wasm: true,
    });

    try {
      const outcome = await orchestrator.run({
        discoveryReadiness: {
          canStart: { ready: true, headline: "Ready", blockers: [] },
          quality: { score: 1, tier: "solid", summary: "ok" },
        } as never,
      });

      // 1 initial attempt + 3 automatic retries = 4 total attempts.
      expect(specCalls).toBe(4);
      expect(outcome.status).toBe("rejected");

      const retrying = events.filter(
        (e) => e.type === "pipeline.stage" && (e.payload as { status?: unknown }).status === "retrying",
      );
      expect(retrying).toHaveLength(3);
      expect(retrying.map((e) => (e.payload as { attempt?: unknown }).attempt)).toEqual([1, 2, 3]);
      expect(String((retrying[0]?.payload as { message?: unknown }).message)).toContain("Retrying automatically (1/3)");

      // Only ONE pipeline.failed emitted at the very end after all 3 automatic retries were exhausted.
      const failed = events.filter((e) => e.type === "pipeline.failed");
      expect(failed).toHaveLength(1);
    } finally {
      stateDb.close();
      closeOpenProjectStateDbs();
    }
  });

  it("does not emit pipeline.failed if an automatic retry recovers", async () => {
    const rootDir = tempDir("auto-retry-recover");
    const workspaceDir = tempDir("auto-retry-recover-ws");
    const { stateDb, projectRuntime } = makeRuntime(rootDir, workspaceDir, "proj-auto-retry-recover");
    const events: PipelineBusEvent[] = [];
    let specCalls = 0;

    vi.spyOn(SpecExpansionStage.prototype, "run").mockImplementation(async () => {
      specCalls += 1;
      if (specCalls <= 2) throw new Error(`transient failure #${String(specCalls)}`);
      return {
        status: "reopen_discovery",
        criterionId: "product.purpose",
        reason: "Needs confirmation",
        questionCard: {
          batchId: "b1",
          optionsVersion: 1,
          questions: [],
        },
      } as never;
    });

    const orchestrator = new PipelineOrchestrator({
      projectRuntime: projectRuntime as never,
      modelGateway: {} as never,
      canvasSessionFor: () => new CanvasDaemonSession({ stateDb }),
      onEvents: (batch) => events.push(...batch),
      maxAutoRetries: 3,
      disableZ3Wasm: true,
    });

    try {
      const outcome = await orchestrator.run({
        discoveryReadiness: {
          canStart: { ready: true, headline: "Ready", blockers: [] },
          quality: { score: 1, tier: "solid", summary: "ok" },
        } as never,
      });

      expect(specCalls).toBe(3);
      expect(outcome.status).toBe("reopen_discovery");
      expect(
        events.filter((e) => e.type === "pipeline.stage" && (e.payload as { status?: unknown }).status === "retrying"),
      ).toHaveLength(2);
      expect(events.filter((e) => e.type === "pipeline.failed")).toHaveLength(0);
    } finally {
      stateDb.close();
      closeOpenProjectStateDbs();
    }
  });

  it("does not auto-retry when a provider key is missing", async () => {
    const rootDir = tempDir("auto-retry-nokey");
    const workspaceDir = tempDir("auto-retry-nokey-ws");
    const { stateDb, projectRuntime } = makeRuntime(rootDir, workspaceDir, "proj-auto-retry-nokey");
    const events: PipelineBusEvent[] = [];
    let specCalls = 0;

    vi.spyOn(SpecExpansionStage.prototype, "run").mockImplementation(async () => {
      specCalls += 1;
      throw new Error("No enabled provider key found. Add a provider key in Settings.");
    });

    const orchestrator = new PipelineOrchestrator({
      projectRuntime: projectRuntime as never,
      modelGateway: {} as never,
      canvasSessionFor: () => new CanvasDaemonSession({ stateDb }),
      onEvents: (batch) => events.push(...batch),
      maxAutoRetries: 3,
      disableZ3Wasm: true,
    });

    try {
      const outcome = await orchestrator.run({
        discoveryReadiness: {
          canStart: { ready: true, headline: "Ready", blockers: [] },
          quality: { score: 1, tier: "solid", summary: "ok" },
        } as never,
      });

      expect(specCalls).toBe(1);
      expect(outcome.status).toBe("rejected");
      expect(
        events.filter((e) => e.type === "pipeline.stage" && (e.payload as { status?: unknown }).status === "retrying"),
      ).toHaveLength(0);
      expect(events.filter((e) => e.type === "pipeline.failed")).toHaveLength(1);
    } finally {
      stateDb.close();
      closeOpenProjectStateDbs();
    }
  });
});
