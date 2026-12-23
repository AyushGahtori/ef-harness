// covers: AREA-PROJECT — a project that is working cannot be archived or removed from under its own build
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { bootRun } from "../bug-gate/scripted-host.js";

describe("a project that is building", () => {
  it("is neither archived nor removed until it stops", async () => {
    const running = vi.spyOn(BuildCoordinator.prototype, "isRunning", "get").mockReturnValue(true);
    const run = await bootRun();
    try {
      const made = (await run.call("project.create", { workspaceDir: path.join(run.workspaceDir, "app"), title: "Busy" })) as { project: { projectId: string } };
      const { projectId } = made.project;
      await run.call("plan.get", { projectId, noWait: true });
      await expect(run.call("project.archive", { projectId })).rejects.toThrow(/still working/);
      await expect(run.call("project.delete", { projectId })).rejects.toThrow(/still working/);
      running.mockReturnValue(false);
      expect(await run.call("project.delete", { projectId })).toMatchObject({ deleted: true });
    } finally {
      running.mockRestore();
      await run.close();
    }
  });
});
