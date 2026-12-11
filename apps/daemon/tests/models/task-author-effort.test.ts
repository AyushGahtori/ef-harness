// covers: AREA-COST — task-author planning effort stays on its named constant and patch repair stays low
import { describe, expect, it } from "vitest";
import { TASK_AUTHOR_PLANNING_EFFORT, defaultEffortForRole } from "../../src/models/model-gateway.js";

describe("task-author effort", () => {
  it("keeps patch repair at low and planning on the named constant", () => {
    expect(TASK_AUTHOR_PLANNING_EFFORT).not.toBe("off");
    expect(defaultEffortForRole("taskAuthor", "planning")).toBe(TASK_AUTHOR_PLANNING_EFFORT);
    expect(defaultEffortForRole("taskAuthor", "patch_repair")).toBe("low");
    expect(defaultEffortForRole("architect")).toBe("max");
  });
});
