import { describe, expect, it } from "vitest";
import {
  adaptiveLeafTaskBudget,
  DEFAULT_PLANNING_DEADLINE_MS,
  DEFAULT_PLANNING_NUDGE_INTERVAL_MS,
  thinkingEfficiencyNote,
  DEFAULT_MAX_LEAF_TASKS_TOTAL,
  MIN_LEAF_TASKS,
  SPECS_PER_LEAF_TASK,
} from "../../src/pipeline/planning-stage.js";

/**
 * The number of leaf tasks must follow the project, not a constant: thinking time and plan size are
 * part of the product, and the only hard limit is a safety bound against runaway plans.
 */
describe("adaptive leaf-task budget", () => {
  it("scales with requirement volume instead of using a fixed count", () => {
    expect(adaptiveLeafTaskBudget(60, 1)).toBe(10);
    expect(adaptiveLeafTaskBudget(150, 1)).toBe(25);
    expect(adaptiveLeafTaskBudget(209, 1)).toBe(35);
    expect(adaptiveLeafTaskBudget(1200, 4)).toBe(200);
  });

  it("keeps a floor for tiny projects and one task per feature", () => {
    expect(adaptiveLeafTaskBudget(0, 0)).toBe(MIN_LEAF_TASKS);
    expect(adaptiveLeafTaskBudget(2, 1)).toBe(MIN_LEAF_TASKS);
    expect(adaptiveLeafTaskBudget(6, 9)).toBe(9);
  });

  it("only clamps at the safety bound, which is far above any realistic plan", () => {
    expect(adaptiveLeafTaskBudget(100_000, 1)).toBe(400);
    expect(adaptiveLeafTaskBudget(100_000, 1) > DEFAULT_MAX_LEAF_TASKS_TOTAL).toBe(true);
    expect(SPECS_PER_LEAF_TASK).toBe(6);
  });
});
describe("long-plan thinking nudges", () => {
  it("stays silent before the first interval and nudges afterwards", () => {
    expect(thinkingEfficiencyNote(60_000, DEFAULT_PLANNING_NUDGE_INTERVAL_MS)).toBeNull();
    const first = thinkingEfficiencyNote(DEFAULT_PLANNING_NUDGE_INTERVAL_MS, DEFAULT_PLANNING_NUDGE_INTERVAL_MS);
    expect(first).toContain("Think only as much as the output needs");
    expect(first).toContain("still cover every requirement");
  });

  it("keeps nudging on later intervals and never shortens the plan", () => {
    const later = thinkingEfficiencyNote(DEFAULT_PLANNING_NUDGE_INTERVAL_MS * 3, DEFAULT_PLANNING_NUDGE_INTERVAL_MS);
    expect(later).toContain("reminder 3");
    expect(later).toContain("stays complete");
    expect(thinkingEfficiencyNote(10_000_000, 0)).toBeNull();
    expect(DEFAULT_PLANNING_DEADLINE_MS).toBe(1_800_000);
  });
});