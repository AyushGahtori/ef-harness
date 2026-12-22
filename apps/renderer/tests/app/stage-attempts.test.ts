// covers: AREA-UI — a stage that runs again is a new attempt; a late heartbeat changes nothing
import { describe, expect, it } from "vitest";
import { LiveActivityBuffer } from "../../../daemon/src/diagnostics/live-activity.js";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { parseLiveActivity, reduceLiveActivity } from "../../src/shell/live-activity-state.js";

const research = (status: string) => ({ projectId: "p", workItemId: "w", stage: "research", status });

/** The same events through harnessd's buffer and the page's reducer. */
function both(statuses: readonly string[]) {
  let clock = 1_000;
  const buffer = new LiveActivityBuffer({ now: () => (clock += 1_000) });
  let page = createDaemonSnapshot().liveActivity!;
  for (const status of statuses) {
    buffer.applyPipelineStage(research(status));
    page = reduceLiveActivity(parseLiveActivity(page), "pipeline.stage", research(status));
  }
  const backend = buffer.snapshot("p").stages.find((s) => s.stage === "research")!;
  return { backend, page: page.stages.find((s) => s.stage === "research")! };
}

describe("stage attempts", () => {
  it("counts a retry after a failure as attempt 2 and keeps the first", () => {
    for (const stage of Object.values(both(["started", "failed", "started"]))) {
      expect(stage).toMatchObject({ status: "running", attempt: 2, completedAt: null });
      expect(stage.earlier).toHaveLength(1);
      expect(stage.earlier?.[0]?.status).toBe("failed");
    }
  });

  it("counts a run after completion as a new attempt", () => {
    for (const stage of Object.values(both(["started", "complete", "started", "complete"]))) {
      expect(stage).toMatchObject({ status: "completed", attempt: 2 });
    }
  });

  it("does not leave a later step running when planning goes back to an earlier one", () => {
    let clock = 1_000;
    const buffer = new LiveActivityBuffer({ now: () => (clock += 1_000) });
    let page = createDaemonSnapshot().liveActivity!;
    const send = (stage: string, status: string) => {
      const payload = { projectId: "p", workItemId: "w", stage, status };
      buffer.applyPipelineStage(payload);
      page = reduceLiveActivity(parseLiveActivity(page), "pipeline.stage", payload);
    };
    const architecture = () => [buffer.snapshot("p").stages, page.stages].map((stages) => stages.find((s) => s.stage === "architecture")!);
    send("architecture", "started");
    send("spec_expansion", "started");
    for (const stage of architecture()) expect(stage.status).toBe("failed");
    send("architecture", "started");
    for (const stage of architecture()) expect(stage).toMatchObject({ status: "running", attempt: 2 });
  });

  it("ignores a heartbeat that arrives after completion", () => {
    for (const stage of Object.values(both(["started", "running", "complete", "running"]))) {
      expect(stage.status).toBe("completed");
      expect(stage.attempt ?? 1).toBe(1);
    }
  });
});
