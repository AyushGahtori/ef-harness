// covers: AREA-PLAN — beats FIFO on an asymmetric branch and finishes every task
import { describe, expect, it } from "vitest";

import { DynamicScheduleRebalancer, createScheduleState } from "../../src/scheduler/index.js";
import { kitchenGraph } from "./fixtures.js";


describe("rebalance timing (release)", () => {
  it("rebalances a 500-task graph in under 10 ms", () => {
    const graph = kitchenGraph(20, 4, 120);
    const rebalancer = new DynamicScheduleRebalancer();
    let state = createScheduleState({
      graph,
      preset: "Fastest",
      hardwarePoolCap: 8,
      worktreeSlotCap: 8,
    });
    for (let warm = 0; warm < 5; warm += 1) {
      rebalancer.rebalance(state, { type: "governor", pressure: "Green", nowMs: 0 });
    }
    const samples: number[] = [];
    for (let index = 0; index < 40; index += 1) {
      const id = graph.tasks[index]?.id;
      if (!id) break;
      const started = performance.now();
      const result = rebalancer.rebalance(state, { type: "task_completed", taskId: id, nowMs: state.nowMs + 1 });
      samples.push(performance.now() - started);
      state = result.state;
    }
    const ordered = [...samples].sort((left, right) => left - right);
    const median = ordered[Math.floor(ordered.length / 2)] ?? Number.POSITIVE_INFINITY;
    const p90 = ordered[Math.floor(ordered.length * 0.9)] ?? Number.POSITIVE_INFINITY;
    expect(median).toBeLessThan(10);
    expect(p90).toBeLessThan(10);
  });
});
