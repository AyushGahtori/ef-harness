// covers: AREA-SANDBOX — reading a project's screen does not probe the sandbox again each time
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import * as hostSandbox from "../../src/execution/host-sandbox.js";
import { bootRun } from "../bug-gate/scripted-host.js";

vi.mock("../../src/execution/host-sandbox.js", async (original) => {
  const real = await original<typeof import("../../src/execution/host-sandbox.js")>();
  return { ...real, openEnforcingSelector: vi.fn(real.openEnforcingSelector) };
});

describe("the sandbox probe behind a snapshot", () => {
  it("runs once however often the screen is read", async () => {
    const run = await bootRun();
    try {
      await run.call("project.create", { workspaceDir: path.join(run.workspaceDir, "app"), title: "Probe" });
      for (let round = 0; round < 3; round += 1) await run.call("snapshot.get", {});
      expect(vi.mocked(hostSandbox.openEnforcingSelector)).toHaveBeenCalledTimes(1);
    } finally {
      await run.close();
    }
  });
});
