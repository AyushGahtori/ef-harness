// covers: AREA-STEER — B5: a change typed during a build reaches the task, or becomes a follow-up task
import { describe, expect, it } from "vitest";
import { taskGoal, type PlannedTaskRow } from "../../src/execution/build-coordinator-support.js";

describe("the goal a worker is told", () => {
  it("carries the changes you asked for", () => {
    const task = { taskId: "t", title: "Add the buttons", changes: ["make the buttons blue instead"] } as unknown as PlannedTaskRow;
    expect(taskGoal(task)).toBe("Add the buttons\nChange you must make: make the buttons blue instead");
    expect(taskGoal({ ...task, changes: [] })).toBe("Add the buttons");
  });
});
