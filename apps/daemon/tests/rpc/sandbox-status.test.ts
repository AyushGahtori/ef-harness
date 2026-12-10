// covers: AREA-RPC — simulated task sandbox label from the startup detection
import { describe, expect, it } from "vitest";
import { SimulatedTask } from "../../src/bootstrap/task-run.js";

describe("simulated task sandbox label", () => {
  it("reports the tier set from the startup detection", () => {
    const task = new SimulatedTask("none", "note", 0);
    expect(task.view(0).sandbox).toEqual({ tier: "none", enforced: false, label: "tier none · advisory" });

    task.setSandboxTier("B");
    expect(task.view(0).sandbox.tier).toBe("B");
  });
});
