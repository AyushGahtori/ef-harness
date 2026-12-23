// covers: AREA-PROJECT — closing a project that has no build running never stops a build (and so never says one stopped)
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";
import { bootRun } from "../bug-gate/scripted-host.js";

describe("a project put away without a build", () => {
  it("stops no build", async () => {
    const stop = vi.spyOn(BuildCoordinator.prototype, "stop");
    const run = await bootRun();
    try {
      const made = (await run.call("project.create", { workspaceDir: path.join(run.workspaceDir, "app"), title: "Quiet" })) as { project: { projectId: string } };
      const { projectId } = made.project;
      // A project-scoped call makes its controllers, which archiving then closes.
      await run.call("plan.get", { projectId, noWait: true });
      expect(await run.call("project.archive", { projectId })).toMatchObject({ closedContext: true });
      expect(stop).not.toHaveBeenCalled();
    } finally {
      stop.mockRestore();
      await run.close();
    }
  });
});
