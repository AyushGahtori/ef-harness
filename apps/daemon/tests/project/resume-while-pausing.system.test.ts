// covers: AREA-BUILD — Resume pressed while a pause winds down waits for it, then carries on
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { bootRun } from "../bug-gate/scripted-host.js";

describe("Resume during a pause that has not finished", () => {
  it("waits for the pause to finish first", async () => {
    let running = true;
    const isRunning = vi.spyOn(BuildCoordinator.prototype, "isRunning", "get").mockImplementation(() => running);
    const isPaused = vi.spyOn(BuildCoordinator.prototype, "isPaused", "get").mockReturnValue(true);
    const idle = vi.spyOn(BuildCoordinator.prototype, "waitForIdle").mockImplementation(async () => {
      running = false;
    });
    const run = await bootRun();
    try {
      await run.call("project.create", { workspaceDir: path.join(run.workspaceDir, "app"), title: "Pausing" });
      await run.call("build.resume", { action: "Resume" }, "resume-1");
      expect(idle).toHaveBeenCalled();
    } finally {
      isRunning.mockRestore();
      isPaused.mockRestore();
      idle.mockRestore();
      await run.close();
    }
  });
});
