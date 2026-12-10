// covers: AREA-PLAN — normalizes legacy lowercase/alias inputs at boundaries while emitting canonical vocabularies
import { describe, expect, it } from "vitest";
import {
  CREW_PRESETS,
  CrewPresetProfileEngine,
  DynamicScheduleRebalancer,
  GOVERNOR_PRESSURES,
  HeftCriticalPathScheduler,
  TASK_HOLD_REASONS,
  VersionedModelRoster,
  WORKER_TIERS,
  createScheduleState,
  defaultPassPriors,
  effectiveHardwareCap,
  normalizeCrewPreset,
  normalizeGovernorPressure,
  normalizeWorkerTier,
} from "../../src/index.js";
import type { ScheduleTask } from "../../src/index.js";
import { task } from "./fixtures.js";

describe("C40 integration: canonical vocabularies and concrete modelId dispatch", () => {
  it("normalizes legacy lowercase/alias inputs at boundaries while emitting canonical vocabularies", () => {
    expect(WORKER_TIERS).toEqual(["Junior", "Mid", "Senior", "Principal"]);
    expect(CREW_PRESETS).toEqual(["Fastest", "Balanced", "Cheapest"]);
    expect(GOVERNOR_PRESSURES).toEqual(["GREEN", "YELLOW", "ORANGE", "RED"]);
    expect(TASK_HOLD_REASONS).toContain("requirement_change");
    expect(TASK_HOLD_REASONS).toContain("editor_overlap");

    expect(normalizeWorkerTier("junior")).toBe("Junior");
    expect(normalizeWorkerTier("manager")).toBe("Principal");
    expect(normalizeCrewPreset("budget")).toBe("Cheapest");
    expect(normalizeCrewPreset("thorough")).toBe("Fastest");
    expect(normalizeGovernorPressure("Green")).toBe("GREEN");
    expect(normalizeGovernorPressure("orange")).toBe("ORANGE");
    expect(normalizeGovernorPressure("red")).toBe("RED");

    const state = createScheduleState({
      graph: {
        tasks: [task({ id: "T1", featureId: "f1", featureSlug: "f1", avgExecTimeMs: 60_000 })],
      },
      preset: "budget",
      governorPressure: "Green",
      hardwarePoolCap: 4,
      worktreeSlotCap: 4,
      inFlight: [
        {
          taskId: "T-run",
          featureId: "f-run",
          featureSlug: "f-run",
          attemptId: "att-0",
          connectionId: "conn-1",
          level: "manager",
          presetAtClaim: "thorough",
          startedAtMs: 0,
          execTimeMs: 10_000,
          writeScope: ["src/run/**"],
          waveIndex: 1,
        },
      ],
    });
    expect(state.preset).toBe("Cheapest");
    expect(state.governorPressure).toBe("GREEN");
    expect(state.inFlight[0]?.level).toBe("Principal");
    expect(state.inFlight[0]?.presetAtClaim).toBe("Fastest");

    expect(effectiveHardwareCap(6, "Yellow")).toBe(3);
    expect(effectiveHardwareCap(6, "Orange")).toBe(1);
    expect(effectiveHardwareCap(6, "Red")).toBe(0);

    const rebalancer = new DynamicScheduleRebalancer();
    const red = rebalancer.rebalance(state, {
      type: "governor",
      pressure: "Red",
      nowMs: 10,
    });
    expect(red.state.governorPressure).toBe("RED");
    expect(red.parallelism.wEff).toBe(0);
    expect(red.admissions).toEqual([]);
    expect(red.abortedTaskIds).toEqual([]);

    const switched = rebalancer.rebalance(red.state, {
      type: "preset_switch",
      preset: "thorough",
      nowMs: 20,
    });
    expect(switched.state.preset).toBe("Fastest");
  });

  it("propagates concrete LevelAssignment.modelId from VersionedModelRoster into claimTask and DispatchAssignment", () => {
    const roster = VersionedModelRoster.seed([
      {
        modelId: "claude-haiku-4-5",
        family: "anthropic",
        provider: "anthropic",
        connectionId: "conn-anthropic",
        tier: "junior",
        contextWindow: 200_000,
        supportsTools: true,
        supportsStructuredJson: true,
        supportsVision: false,
        spendKind: "paid-api",
        inputMicroUsdPer1M: 40_000n,
        outputMicroUsdPer1M: 0n,
        cachedInputMicroUsdPer1M: 0n,
        allowancePpmPer1M: 0n,
        defaultPassPriors: defaultPassPriors("junior"),
        deprecatedAfter: null,
        pinned: false,
      },
      {
        modelId: "claude-sonnet-4-6",
        family: "anthropic",
        provider: "anthropic",
        connectionId: "conn-anthropic",
        tier: "Senior",
        contextWindow: 200_000,
        supportsTools: true,
        supportsStructuredJson: true,
        supportsVision: true,
        spendKind: "paid-api",
        inputMicroUsdPer1M: 140_000n,
        outputMicroUsdPer1M: 0n,
        cachedInputMicroUsdPer1M: 0n,
        allowancePpmPer1M: 0n,
        defaultPassPriors: defaultPassPriors("Senior"),
        deprecatedAfter: null,
        pinned: false,
      },
    ]);

    const resolved = roster.resolveModelForTier("senior");
    expect(resolved.modelId).toBe("claude-sonnet-4-6");
    expect(resolved.tier).toBe("Senior");

    const costEstimate = roster.estimateTaskExpectedCostMicroUsd(
      { id: "T-auth", touches: ["authn"], primaryFiles: ["src/auth.ts"], mustBandTokens: 2000 },
      "budget",
    );
    expect(Number.isInteger(costEstimate)).toBe(true);
    expect(costEstimate).toBeGreaterThan(0);

    const scheduler = new HeftCriticalPathScheduler({ roster });
    const graph = {
      tasks: [
        task({
          id: "T-leaf",
          featureId: "f-leaf",
          featureSlug: "leaf",
          difficulty: "standard",
          writeScope: ["src/leaf/**"],
          avgExecTimeMs: 30_000,
        }),
        task({
          id: "T-auth",
          featureId: "f-auth",
          featureSlug: "auth",
          difficulty: "critical",
          riskTags: ["auth"],
          writeScope: ["src/auth/**"],
          avgExecTimeMs: 90_000,
        }),
      ],
    };
    const dispatches = scheduler.scheduleReadyWave(graph, "budget", 2);
    expect(dispatches[0]?.taskId).toBe("T-auth");
    expect(dispatches[0]?.level).toBe("Senior");
    expect(dispatches[0]?.modelId).toBe("claude-sonnet-4-6");
    expect(dispatches[1]?.taskId).toBe("T-leaf");
    expect(dispatches[1]?.level).toBe("Junior");
    expect(dispatches[1]?.modelId).toBe("claude-haiku-4-5");
    expect(dispatches.every((row) => !WORKER_TIERS.includes(row.modelId as never))).toBe(true);

    const profileEngine = new CrewPresetProfileEngine({ roster });
    const assigned = profileEngine.assignLevel(graph.tasks[1] as ScheduleTask, true, "Cheapest");
    expect(assigned.modelId).toBe("claude-sonnet-4-6");
    expect(assigned.level).toBe("Senior");
  });
});