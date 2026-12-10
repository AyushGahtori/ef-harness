// covers: AREA-PLAN — computes HEFT upward rank with communication delay
import { describe, expect, it } from "vitest";
import { HeftCriticalPathScheduler } from "../../src/scheduler/index.js";
import { kitchenGraph } from "./fixtures.js";

describe("HEFT rank timing (release)", () => {
  const scheduler = new HeftCriticalPathScheduler();

  it("ranks a 500-task kitchen graph in under 10 ms after warmup", () => {
    const graph = kitchenGraph(20, 4, 120);
    scheduler.rank(graph);
    const started = performance.now();
    scheduler.rank(graph);
    expect(performance.now() - started).toBeLessThan(10);
  });
});
