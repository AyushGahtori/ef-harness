import { describe, expect, it } from "vitest";
import { levelRows, readPlanningEffort, thinkingChipLabel } from "../src/gui/thinking-picker.js";

const answer = {
  levels: ["off", "low", "high", "max"],
  stages: [
    { stage: "architecture", effort: "max", default: "max", chosen: false },
    { stage: "planning", effort: "low", default: "max", chosen: true },
    { stage: "task", effort: "high", default: "high", chosen: false },
  ],
};

describe("thinking picker", () => {
  it("reads the daemon's answer and writes the chip text", () => {
    const view = readPlanningEffort(answer);
    expect(view).not.toBeNull();
    expect(thinkingChipLabel(view)).toBe("Thinking: Arch Max · Plan Low · Task High");
    expect(thinkingChipLabel(null)).toBe("Thinking");
  });

  it("gives null for an answer that is not the expected shape", () => {
    expect(readPlanningEffort(answer)?.webLookUp).toBe(true);
    expect(readPlanningEffort({ ...answer, webLookUp: false })?.webLookUp).toBe(false);
    expect(readPlanningEffort(null)).toBeNull();
    expect(readPlanningEffort({ levels: [], stages: [] })).toBeNull();
    expect(readPlanningEffort({ levels: ["low"], stages: [{ stage: "task", effort: "low" }] })).toBeNull();
    expect(readPlanningEffort({ levels: ["low"], stages: [{ stage: "build", effort: "low" }, ...answer.stages] })?.stages).toHaveLength(3);
  });

  it("marks the level in use and the default of a stage", () => {
    const planning = readPlanningEffort(answer)!.stages[1]!;
    const rows = levelRows(planning, answer.levels);
    expect(rows.map((row) => row.label)).toEqual(["Off", "Low", "High", "Max"]);
    expect(rows.find((row) => row.current)?.level).toBe("low");
    expect(rows.find((row) => row.isDefault)?.level).toBe("max");
  });
});
