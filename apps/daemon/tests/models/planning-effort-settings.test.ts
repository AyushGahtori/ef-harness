// covers: AREA-MODELS — the thinking level chosen per planning stage
import { describe, expect, it } from "vitest";
import {
  PLANNING_EFFORT_LEVELS,
  planningStageOfRole,
  readPlanningEffort,
  writePlanningEffort,
} from "../../src/models/planning-effort-settings.js";
import { defaultEffortForRole } from "../../src/models/model-gateway.js";

function store() {
  const values = new Map<string, unknown>();
  return { getSetting: (key: string) => values.get(key), setSetting: (key: string, value: unknown) => void values.set(key, value) };
}

describe("planning effort settings", () => {
  it("starts empty, so every stage uses its built-in default", () => {
    expect(readPlanningEffort(store())).toEqual({});
  });

  it("sets one stage and keeps the others", () => {
    const s = store();
    writePlanningEffort(s, { stage: "architecture", effort: "high" });
    writePlanningEffort(s, { stage: "task", effort: "low" });
    expect(readPlanningEffort(s)).toEqual({ architecture: "high", task: "low" });
    writePlanningEffort(s, { stage: "architecture", effort: "max" });
    expect(readPlanningEffort(s)).toEqual({ architecture: "max", task: "low" });
  });

  it("clears a stage back to its default with null", () => {
    const s = store();
    writePlanningEffort(s, { stage: "planning", effort: "low" });
    writePlanningEffort(s, { stage: "planning", effort: null });
    expect(readPlanningEffort(s)).toEqual({});
  });

  it("refuses an unknown stage or level and stores nothing", () => {
    const s = store();
    expect(() => writePlanningEffort(s, { stage: "build", effort: "low" })).toThrow(/unknown stage/);
    expect(() => writePlanningEffort(s, { stage: "task", effort: "extra" })).toThrow(/effort must be one of/);
    expect(readPlanningEffort(s)).toEqual({});
  });

  it("ignores a stored value that is not a real level", () => {
    const s = store();
    s.setSetting("planning_effort", JSON.stringify({ task: "medium", planning: "max" }));
    expect(readPlanningEffort(s)).toEqual({ planning: "max" });
  });

  it("maps gateway roles to the three stages, and leaves other roles alone", () => {
    expect(planningStageOfRole("architect")).toBe("architecture");
    expect(planningStageOfRole("featurePlanner")).toBe("planning");
    expect(planningStageOfRole("planner")).toBe("planning");
    expect(planningStageOfRole("taskAuthor")).toBe("task");
    expect(planningStageOfRole("worker")).toBeUndefined();
  });

  it("offers only levels the model has, and the task default stays high", () => {
    expect([...PLANNING_EFFORT_LEVELS]).toEqual(["off", "low", "high", "max"]);
    expect(defaultEffortForRole("taskAuthor", "planning")).toBe("high");
  });
});
