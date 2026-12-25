// covers: AREA-UI — every tab shows the same status, and running comes from harnessd, not the last event name
import { describe, expect, it } from "vitest";
import { ManualClock } from "../../src/shell/clock.js";
import { DaemonStore, createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { runStatus } from "../../src/shell/run-status.js";
import type { DaemonSnapshot, DaemonView } from "../../src/shell/types.js";

const idle = { planning: false, building: false, lastBuild: null } as const;
const project = (phase: string) =>
  ({ projectId: "p", workItemId: "w", workspaceDir: "C:/w", title: "P", phase }) as unknown as NonNullable<DaemonSnapshot["projectInfo"]>;
const question = { id: "q1", bucket: "needs-you", unread: true } as unknown as DaemonSnapshot["inbox"][number];
const rejected = { status: "rejected", stage: "research", approved: false, error: "bad", features: [], tasks: [], exportedFiles: [] } as unknown as DaemonSnapshot["plan"];

function view(patch: Partial<DaemonSnapshot>): DaemonView {
  return new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot(patch) }).view();
}
const label = (patch: Partial<DaemonSnapshot>) => runStatus(view({ work: idle, ...patch })).label;

describe("run status", () => {
  it("takes the first match", () => {
    expect(label({ link: { offline: true, lastUpdateAtMs: 1 }, inbox: [question] })).toBe("Reconnecting");
    expect(label({ inbox: [question] })).toBe("Waiting for you");
    expect(label({ inbox: [question], work: { ...idle, building: true } })).toBe("Building · 1 waiting for you");
    expect(label({ plan: rejected, projectInfo: project("research") })).toBe("Planning failed");
    expect(label({ work: { ...idle, lastBuild: "failed" }, projectInfo: project("building") })).toBe("Build failed");
    expect(label({ projectInfo: project("paused") })).toBe("Paused");
    // /pause and /stop pressed before any build leave their flags behind; they say nothing about a plan.
    const early = { paused: true, stopped: true, activeSessions: [] } as unknown as NonNullable<DaemonSnapshot["runtime"]>;
    expect(label({ projectInfo: project("plan_preview"), runtime: early })).not.toBe("Paused");
    expect(label({ projectInfo: project("discovering"), runtime: early })).toBe("Not started");
    expect(label({ projectInfo: project("complete"), runtime: early })).toBe("Build complete");
    expect(label({ projectInfo: project("research"), work: { ...idle, planning: true } })).toBe("Planning");
    expect(label({ projectInfo: project("building"), work: { ...idle, building: true } })).toBe("Building");
    expect(label({ projectInfo: project("verifying"), work: { ...idle, building: true } })).toBe("Checking");
    expect(label({ projectInfo: project("stopped") })).toBe("Stopped");
    expect(label({ projectInfo: project("plan_preview"), planPreview: { available: true } as DaemonSnapshot["planPreview"] })).toBe(
      "Plan ready to review",
    );
    expect(label({ projectInfo: project("complete") })).toBe("Build complete");
    expect(label({ projectInfo: project("discovering") })).toBe("Not started");
    expect(label({})).toBe("Not started");
  });

  it("reads an interrupted build or plan as stopped, not running", () => {
    expect(label({ projectInfo: project("building") })).toBe("Stopped");
    expect(label({ projectInfo: project("architecture") })).toBe("Stopped");
  });

  it("follows the events between snapshots and keeps the failed stage", () => {
    const clock = new ManualClock();
    const store = new DaemonStore({ clock, initial: createDaemonSnapshot({ projectInfo: project("discovering"), work: idle }) });
    let seq = 0;
    const send = (type: string, payload: Record<string, unknown>) => {
      seq += 1;
      store.ingest({ seq, streamEpoch: "e", topic: "pipeline", type, payload });
      clock.flush();
      return runStatus(store.view()).label;
    };
    expect(send("pipeline.stage", { stage: "research", status: "started" })).toBe("Planning");
    expect(send("pipeline.activity", { stage: "research", text: "Reading" })).toBe("Planning");
    expect(send("pipeline.failed", { stage: "research", message: "no key" })).toBe("Planning failed");
    expect(store.view().projectInfo?.phase).toBe("research");
    expect(send("pipeline.stage", { stage: "stopped", status: "complete" })).toBe("Planning failed");
    expect(send("pipeline.stage", { stage: "research", status: "started" })).toBe("Planning");
    send("pipeline.stage", { stage: "plan_preview", status: "complete" });
    expect(send("build.task_started", { taskId: "t1" })).toBe("Building");
    expect(send("build.completed", { status: "failed" })).toBe("Build failed");
  });
});

describe("a failed change of a built app", () => {
  it("does not keep saying the build is complete", () => {
    expect(label({ projectInfo: project("complete"), work: { ...idle, lastChange: "failed" } })).toBe("Change failed");
    expect(label({ projectInfo: project("complete"), work: { ...idle, lastChange: "failed", building: true } })).toBe("Building");
  });
});
