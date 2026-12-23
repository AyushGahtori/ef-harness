// covers: AREA-RESUME — "Continue" on a finished project leaves it finished
import { describe, expect, it, vi } from "vitest";
import { ResumeController } from "../../src/resume/resume-controller.js";

describe("resume on a finished project", () => {
  it("does not send it back to the plan", async () => {
    const setPhase = vi.fn();
    const project = { activeProject: () => ({ phase: "complete", stateDb: { mode: "readwrite" } }), setPhase };
    const idle = { isRunning: () => false };
    const controller = new ResumeController(project as never, idle as never, { isRunning: false } as never);
    expect(await controller.resume()).toMatchObject({ resumed: false, message: expect.stringContaining("already built") as unknown });
    expect(setPhase).not.toHaveBeenCalled();
  });
});
