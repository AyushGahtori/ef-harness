// covers: AREA-PLAN — each authored task is handed to the caller as soon as it is done, so a cut-short run loses no paid work
import { describe, expect, it } from "vitest";
import { authorTasks, type AuthoredTask, type TaskAuthorNode, type TaskAuthorPort, type AuthorWorld } from "../../src/task-author/index.js";
import { assembleGoldPlan } from "../../src/views-export/gold-plans/assemble.js";
import { swipeFixture } from "./fixture.js";
import { repoRoot } from "@ef-harness/test-kit";

function worldOfFirstTasks(count: number): AuthorWorld {
  const plan = assembleGoldPlan(swipeFixture());
  return {
    tasks: plan.tasks.slice(0, count).map((task) => ({
      id: task.id,
      title: task.title,
      featureId: task.featureId,
      level: task.level,
      type: task.type ?? "leaf",
      goal: task.goal,
      writeScope: task.writeScope,
      files: task.files ?? [],
      dependsOn: [],
      checks: [],
      behaviors: task.behaviors ?? [],
      contractIds: task.contractIds ?? [],
      entityIds: task.entityIds ?? [],
      requirementIds: task.requirementIds ?? [],
      touches: task.touches ?? [],
      exports: task.exports ?? [],
      seedSteps: [],
      expectedOutputs: [],
    })),
    contracts: [],
    entities: [],
    rules: [],
    adrs: [{ id: "ADR-1", title: "t", choice: "c" }],
    decisions: [],
    flows: [],
    conventions: [],
    errorEnvelope: "",
    stack: [],
    featureRootOf: (featureId) => `src/features/${featureId.slice(2).toLowerCase()}`,
  };
}

/** A port whose model never answers a given task (the run is cut short while it waits) and gives up on the rest. */
function portHangingOn(hangingTaskId: string): TaskAuthorPort {
  const node = (): TaskAuthorNode => ({
    fork: () => node(),
    prime: () => undefined,
    ask: (_instruction, meta) => (meta.taskId === hangingTaskId ? new Promise<never>(() => undefined) : Promise.resolve(null)),
    repair: () => Promise.resolve(null),
  });
  return { open: () => node() };
}

describe("authorTasks onAuthored", () => {
  it("reports every finished task while the run is still waiting on a slow one", async () => {
    const world = worldOfFirstTasks(5);
    const hanging = world.tasks[4]!.id;
    const seen: AuthoredTask[] = [];
    let returned = false;
    void authorTasks({
      world,
      port: portHangingOn(hanging),
      parallelism: 4,
      onAuthored: (task) => seen.push(task),
    }).then(() => {
      returned = true;
    });

    const deadline = Date.now() + 5_000;
    while (seen.length < 4 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));

    expect(returned).toBe(false);
    expect(seen.map((task) => task.taskId).sort()).toEqual(world.tasks.slice(0, 4).map((task) => task.id).sort());
    for (const task of seen) {
      expect(task.hash.length).toBeGreaterThan(10);
      expect(task.detail).toBeTruthy();
    }
  });

  it("does not let a failing storage callback cost the other tasks", async () => {
    const world = worldOfFirstTasks(3);
    const result = await authorTasks({
      world,
      port: portHangingOn("never"),
      parallelism: 2,
      onAuthored: () => {
        throw new Error("disk full");
      },
    });
    expect(result.size).toBe(3);
  });
});
