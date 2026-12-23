// covers: AREA-EXEC — stopping when no build is going reports nothing as stopped
import { describe, expect, it } from "vitest";
import { BuildCoordinator } from "../../src/execution/build-coordinator.js";

describe("stop with nothing running", () => {
  it("emits no build.stopped", async () => {
    const events: string[] = [];
    const coordinator = new BuildCoordinator({ projectRuntime: { activeProject: () => null }, emit: (batch: readonly { type: string }[]) => events.push(...batch.map((event) => event.type)) } as never);
    await coordinator.stop(null);
    expect(events).not.toContain("build.stopped");
  });
});
