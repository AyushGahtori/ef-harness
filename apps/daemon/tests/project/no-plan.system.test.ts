// covers: AREA-PIPELINE — with no plan there is nothing to approve and no build to start
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bootRun } from "../bug-gate/scripted-host.js";

describe("a project with no plan", () => {
  it("is neither approved nor built, and says what to do", async () => {
    const run = await bootRun();
    try {
      await run.call("project.create", { workspaceDir: path.join(run.workspaceDir, "app"), title: "Early" });
      await expect(run.call("plan.approveStart", { explicitStartBuildClick: true })).rejects.toThrow(/no plan to build yet/);
      await expect(run.call("build.start", { wait: false, crew: "allow-internet" }, "early-1")).rejects.toThrow(/Start build|no plan to build yet/);
      expect(run.events.filter((event) => event.type.startsWith("build."))).toEqual([]);
    } finally {
      await run.close();
    }
  });
});
