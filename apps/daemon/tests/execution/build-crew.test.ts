import { describe, expect, it } from "vitest";
import { parseBuildCrew, readBuildCrew } from "../../src/execution/build-crew.js";

describe("build crew settings", () => {
  it("reads agents at once, and a model and thinking level per task level", () => {
    expect(parseBuildCrew("agents=3 L1=low l2=gpt-5 L3=deepseek-v4-pro:max")).toEqual({
      maxAgents: 3,
      levels: { L1: { effort: "low" }, L2: { model: "gpt-5" }, L3: { model: "deepseek-v4-pro", effort: "max" } },
    });
  });

  it("keeps what was saved when /build is given without words", () => {
    const saved = parseBuildCrew("agents=2 L1=off");
    expect(parseBuildCrew("", saved)).toEqual(saved);
  });

  it("refuses what it does not understand instead of building with something else", () => {
    for (const bad of ["agents=0", "agents=99", "agents=two", "L4=low", "L1=", "L1=gpt-5:medium", "fast"]) {
      expect(() => parseBuildCrew(bad), bad).toThrow(/Use: \/build/);
    }
  });

  it("treats a damaged saved value as no choice", () => {
    expect(readBuildCrew({ getSetting: () => "{not json" })).toEqual({});
    expect(readBuildCrew(undefined)).toEqual({});
  });
});
