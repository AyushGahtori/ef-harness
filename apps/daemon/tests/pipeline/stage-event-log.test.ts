import { describe, expect, it, vi } from "vitest";
import {
  PipelineOrchestrator,
  type PipelineBusEvent,
} from "../../src/pipeline/pipeline-orchestrator.js";

/**
 * The orchestrator's emit path writes one log line per stage start, completion or failure, so a stall can be read
 * back from harnessd.jsonl. The collaborators the emit path never touches are stubs.
 */
function orchestratorWithClock(now: { value: number }) {
  const logs: Array<{ level: string; msg: string; fields: Record<string, unknown> }> = [];
  const emitted: PipelineBusEvent[] = [];
  const orchestrator = new PipelineOrchestrator({
    projectRuntime: {} as never,
    modelGateway: {} as never,
    canvasSessionFor: () => ({}) as never,
    now: () => now.value,
    onEvents: (events) => emitted.push(...events),
    onLog: (level, msg, fields) => logs.push({ level, msg, fields }),
  });
  return { orchestrator, logs, emitted };
}

const stageEvent = (payload: Record<string, unknown>): PipelineBusEvent =>
  ({
    type: "pipeline.stage",
    payload,
  }) as PipelineBusEvent;

describe("pipeline stage event log", () => {
  it("logs a stage start with its project and stage, and zero duration", () => {
    const clock = { value: 1_000 };
    const { orchestrator, logs } = orchestratorWithClock(clock);

    orchestrator.emit([
      stageEvent({ projectId: "proj-1", workItemId: "wi-1", stage: "research", status: "started" }),
    ]);

    expect(logs).toEqual([
      {
        level: "info",
        msg: "pipeline.stage.started",
        fields: { projectId: "proj-1", stage: "research", durationMs: 0 },
      },
    ]);
  });

  it("logs a completion with the elapsed duration from the start", () => {
    const clock = { value: 1_000 };
    const { orchestrator, logs } = orchestratorWithClock(clock);

    orchestrator.emit([
      stageEvent({ projectId: "proj-1", stage: "architecture", status: "started" }),
    ]);
    clock.value = 4_500;
    orchestrator.emit([
      stageEvent({ projectId: "proj-1", stage: "architecture", status: "complete" }),
    ]);

    expect(logs[1]).toEqual({
      level: "info",
      msg: "pipeline.stage.complete",
      fields: { projectId: "proj-1", stage: "architecture", durationMs: 3_500 },
    });
  });

  it("logs a failure at error level with the error code, and never the error message", () => {
    const clock = { value: 0 };
    const { orchestrator, logs } = orchestratorWithClock(clock);

    orchestrator.emit([
      stageEvent({
        projectId: "proj-2",
        stage: "planning",
        status: "failed",
        errorCode: "planning_deadline",
        elapsedMs: 12_000,
        errorMessage: "provider key sk-test-should-not-appear",
      }),
    ]);

    expect(logs).toHaveLength(1);
    expect(logs[0]).toEqual({
      level: "error",
      msg: "pipeline.stage.failed",
      fields: {
        projectId: "proj-2",
        stage: "planning",
        durationMs: 12_000,
        errorCode: "planning_deadline",
      },
    });
    expect(JSON.stringify(logs)).not.toContain("sk-test-should-not-appear");
  });

  it("uses the generic stage failure code when the event carries none", () => {
    const { orchestrator, logs } = orchestratorWithClock({ value: 0 });

    orchestrator.emit([
      stageEvent({ projectId: "proj-3", stage: "spec_expansion", status: "failed" }),
    ]);

    expect(logs[0]?.fields).toMatchObject({ errorCode: "pipeline_stage_failed" });
  });

  it("does not log events that are not stage start, completion or failure", () => {
    const onLog = vi.fn();
    const orchestrator = new PipelineOrchestrator({
      projectRuntime: {} as never,
      modelGateway: {} as never,
      canvasSessionFor: () => ({}) as never,
      onEvents: () => undefined,
      onLog,
    });

    orchestrator.emit([
      stageEvent({ projectId: "proj-4", stage: "discovery", status: "accepted" }),
      { type: "pipeline.failed", payload: { projectId: "proj-4" } } as unknown as PipelineBusEvent,
    ]);

    expect(onLog).not.toHaveBeenCalled();
  });
});
