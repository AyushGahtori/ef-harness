// covers: AREA-BOOT — task run holds the pipeline until resume and still stops while paused
import { describe, expect, it } from "vitest";
import { SimulatedTask } from "../../src/bootstrap/task-run.js";
import { useTestClock } from "@ef-harness/test-kit/clock.js";

describe("simulated task pause", () => {
  it("holds the pipeline until resume and still stops while paused", async () => {
    const clock = useTestClock();
    const task = new SimulatedTask("off", "note", 0);
    let ticks = 0;
    task.begin(30, () => {
      ticks += 1;
    });
    expect(task.current()).toBe("LEASED");
    expect(task.pause()).toBe(true);
    await clock.advance(80);
    expect(task.current()).toBe("LEASED");
    expect(ticks).toBe(1);
    task.begin(200, () => {
      ticks += 1;
    });
    await clock.advance(40);
    expect(task.current()).toBe("LEASED");
    await clock.advance(250);
    expect(task.current()).toBe("CODING");
    expect(ticks).toBe(3);
    expect(task.pause()).toBe(true);
    expect(task.stop()).toBe(true);
    expect(task.current()).toBe("PARKED");
    expect(task.pause()).toBe(false);
  });
});

