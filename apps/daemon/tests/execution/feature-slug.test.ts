// covers: AREA-EXEC — a plan whose features are named F-Something can be scheduled
import { describe, expect, it } from "vitest";
import { buildScheduleGraph } from "../../src/execution/build-coordinator-support.js";

const task = (taskId: string, featureId: string) => ({ taskId, featureId, dependsOn: [], writeScope: ["src/a.ts"], level: "L1" });

describe("feature names in the build schedule", () => {
  it("turns any feature id into a name the scheduler accepts", () => {
    const graph = buildScheduleGraph(
      [task("t1", "F-Core"), task("t2", "feat-a"), task("t3", "F_Date Utilities!"), task("t4", "--")] as never,
      "HEAD",
    );
    expect(graph.tasks.map((item) => item.featureSlug)).toEqual(["f-core", "feat-a", "f-date-utilities", "feature"]);
    for (const item of graph.tasks) expect(item.featureSlug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    // Branches and checks still use the id itself.
    expect(graph.tasks[0]!.featureId).toBe("F-Core");
  });
});
