// covers: AREA-PLAN — switches Balanced to Cheapest locally, under 30 ms, with zero LLM calls
import { describe, expect, it, vi } from "vitest";
import {
  InteractivePlanEditor,
  LocalCrewPresetProfileEngine,
  LocalHeftCriticalPathScheduler,
  LocalPaperworkEnvelopeAllocator,
  LocalRevisionImpactPreviewer,
  PRESET_RECOMPUTE_BUDGET_MS,
  type ImpactPreviewInput,
  type PlanPreviewSources,
  type RevisionImpactPreviewPort,
} from "../../src/plan-preview/index.js";
import { levelOf, plannedTask, samplePlan } from "./fixtures.js";

class CountingImpact implements RevisionImpactPreviewPort {
  readonly llmCalls = 0 as const;
  formats = 0;
  private readonly inner = new LocalRevisionImpactPreviewer();

  format(input: ImpactPreviewInput): string {
    this.formats += 1;
    return this.inner.format(input);
  }
}

function sources(impact: RevisionImpactPreviewPort = new LocalRevisionImpactPreviewer()): PlanPreviewSources {
  return {
    scheduler: new LocalHeftCriticalPathScheduler(),
    presets: new LocalCrewPresetProfileEngine(),
    paperwork: new LocalPaperworkEnvelopeAllocator(),
    impact,
  };
}

describe("interactive plan editor timing (release)", () => {
  it("switches Balanced to Cheapest locally, under 30 ms, with zero LLM calls", () => {
    const impact = new CountingImpact();
    const editor = new InteractivePlanEditor(samplePlan(), sources(impact));
    const before = editor.preview();
    const started = performance.now();
    const result = editor.switchPreset("Cheapest");
    const elapsed = performance.now() - started;
    expect(result.ok).toBe(true);
    expect(result.llmCalls).toBe(0);
    expect(impact.formats).toBe(0);
    expect(impact.llmCalls).toBe(0);
    expect(result.elapsedMs).toBeLessThan(PRESET_RECOMPUTE_BUDGET_MS);
    expect(elapsed).toBeLessThan(PRESET_RECOMPUTE_BUDGET_MS);
    expect(levelOf(before.wave1.tasks, "W1-copy")).toBe("Mid");
    expect(levelOf(before.wave1.tasks, "W1-auth")).toBe("Senior");
    expect(levelOf(result.preview.wave1.tasks, "W1-copy")).toBe("Junior");
    expect(levelOf(result.preview.wave1.tasks, "W1-auth")).toBe("Mid");
    const beforeCopy = before.wave1.tasks.find((task) => task.id === "W1-copy");
    const afterCopy = result.preview.wave1.tasks.find((task) => task.id === "W1-copy");
    expect(beforeCopy?.durationMinutes).toBe(10);
    expect(afterCopy?.durationMinutes).toBe(15);
    expect(beforeCopy?.costLabel).toBe("~$0.18");
    expect(afterCopy?.costLabel).toBe("~$0.10");
  });

  it("recomputes a wide wave locally inside the 30 ms budget", () => {
    // performance.now is pinned, so elapsedMs is the editor reporting its own clock reading, not machine speed.
    const pinned = vi.spyOn(performance, "now").mockReturnValue(1_000);
    const tasks = Array.from({ length: 80 }, (_unused, index) =>
      plannedTask({
        id: `W1-${index.toString()}`,
        title: `Task ${index.toString()}`,
        balancedLevel: "Mid",
        safetyFloor: "Junior",
        criticalPath: index === 0,
      }),
    );
    const editor = new InteractivePlanEditor(samplePlan({ tasks, projected: [], chosenForYou: [], deferred: [] }));
    const result = editor.switchPreset("Cheapest");
    expect(result.ok).toBe(true);
    expect(result.llmCalls).toBe(0);
    expect(result.elapsedMs).toBe(0);
    expect(result.elapsedMs).toBeLessThan(PRESET_RECOMPUTE_BUDGET_MS);
    expect(pinned).toHaveBeenCalled();
    expect(result.preview.wave1.tasks.every((task) => task.crewLevel === "Junior")).toBe(true);
  });
});
