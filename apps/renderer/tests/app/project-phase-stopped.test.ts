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

describe("two projects at once", () => {
  it("ignores another project's live events and keeps its own", () => {
    const clock = new ManualClock();
    const store = new DaemonStore({ clock, initial: createDaemonSnapshot() });
    const projectInfo = { projectId: "proj-a", workItemId: "w", workspaceDir: "C:/work/a", title: "A", phase: "building" } as unknown as ProjectSnapshotInfo;
    store.hydrate(createDaemonSnapshot({ projectInfo }));
    store.applySections({ work: { planning: false, building: false, lastBuild: null } });
    const board = { revision: 1, tasks: [], capacity: { thinkingUsed: 1, thinkingCapacity: 2, runSlotsUsed: 1, runSlotsCapacity: 2 } };
    const send = (seq: number, projectId: string, type: string, payload: unknown) =>
      store.ingest({ seq, streamEpoch: "e", topic: "run", type, projectId, payload });

    send(1, "proj-b", "board.snapshot", board);
    send(2, "proj-b", "pipeline.stage", { stage: "research", status: "started" });
    send(3, "proj-b", "build.paused", {});
    clock.flush();
    expect(store.view().board).toBeNull();
    expect(store.view().work).toMatchObject({ planning: false });
    expect(store.view().run).not.toBe("paused");

    send(4, "proj-a", "pipeline.stage", { stage: "research", status: "started" });
    clock.flush();
    expect(store.view().work).toMatchObject({ planning: true });
  });
});

describe("what the page thinks is running", () => {
  const after = (...stages: ReadonlyArray<readonly [string, string]>) => {
    const clock = new ManualClock();
    const store = new DaemonStore({ clock, initial: createDaemonSnapshot() });
    store.applySections({ work: { planning: false, building: true, lastBuild: null } });
    stages.forEach(([stage, status], index) => {
      store.ingest({ seq: index + 1, streamEpoch: "e", topic: "pipeline", type: "pipeline.stage", payload: { projectId: "p", workItemId: "w", stage, status } });
    });
    clock.flush();
    return store.view().work;
  };

  it("does not call a build's coding stage planning", () => {
    expect(after(["coding", "started"], ["coding", "running"])).toMatchObject({ planning: false, building: true });
    expect(after(["coding", "complete"])?.planning).toBe(false);
  });

  it("does not leave a paused build's coding stage marked as running", () => {
    const clock = new ManualClock();
    const store = new DaemonStore({ clock, initial: createDaemonSnapshot() });
    ["started", "stopped"].forEach((status, index) => {
      store.ingest({ seq: index + 1, streamEpoch: "e", topic: "pipeline", type: "pipeline.stage", payload: { projectId: "p", workItemId: "w", stage: "coding", status } });
    });
    clock.flush();
    expect(store.view().liveActivity?.stages.find((stage) => stage.stage === "coding")?.status).toBe("pending");
  });

  it("still follows the planning stages, and a stopped one is not running", () => {
    expect(after(["research", "started"])?.planning).toBe(true);
    expect(after(["research", "started"], ["research", "stopped"])?.planning).toBe(false);
  });
});
