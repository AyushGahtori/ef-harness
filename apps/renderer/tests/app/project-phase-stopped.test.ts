import type { ProjectSnapshotInfo } from "@ef-harness/shared-contracts";
import { describe, expect, it } from "vitest";
import { phaseLabel } from "../../src/app/projects-surface.js";
import { ManualClock } from "../../src/shell/clock.js";
import { DaemonStore, createDaemonSnapshot } from "../../src/shell/daemon-store.js";

describe("the daemon's stopped project phase", () => {
  it("is labelled Planning stopped in the projects list", () => {
    expect(phaseLabel("stopped")).toBe("Planning stopped");
  });

  it("an unknown phase shows as its own word and never throws", () => {
    expect(phaseLabel("some_future_phase")).toBe("some_future_phase");
    expect(phaseLabel("constructor")).toBe("constructor");
    expect(phaseLabel(null)).toBe("Not started");
  });

  it("the daemon store applies a stopped pipeline stage without throwing, and keeps the phase text", () => {
    const clock = new ManualClock();
    const store = new DaemonStore({ clock, initial: createDaemonSnapshot() });
    const projectInfo = {
      projectId: "proj-a",
      workItemId: "w",
      workspaceDir: "C:/work/a",
      title: "A",
      phase: "discovering",
    } as unknown as ProjectSnapshotInfo;
    store.hydrate(createDaemonSnapshot({ projectInfo }));
    expect(() => {
      store.ingest({
        seq: 7,
        streamEpoch: "e",
        topic: "pipeline",
        type: "pipeline.stage",
        payload: { projectId: "proj-a", workItemId: "w", stage: "stopped", status: "complete" },
      });
      clock.flush();
    }).not.toThrow();
    expect(store.view().projectInfo?.phase).toBe("stopped");
  });
});
