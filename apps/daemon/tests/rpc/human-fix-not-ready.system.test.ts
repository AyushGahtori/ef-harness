// covers: AREA-BUILD — "Check my edits" says it is not ready and commits nothing, while no checker is connected
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bootRun } from "../bug-gate/scripted-host.js";

describe("checking your own edits before it is ready", () => {
  it("says so in plain words", async () => {
    const run = await bootRun();
    try {
      await run.call("project.create", { workspaceDir: path.join(run.workspaceDir, "app"), title: "Own edits" });
      const started = (await run.call("humanFix.start", { taskId: "T-1" }, "fix-1")) as { status: string; reason: string; commitSha: string };
      expect(started).toMatchObject({ status: "fail", commitSha: "" });
      expect(started.reason).toContain("not ready yet");
      const status = (await run.call("humanFix.status", { taskId: "T-1" })) as { notReady?: string };
      expect(status.notReady).toBe(started.reason);
    } finally {
      await run.close();
    }
  });
});
