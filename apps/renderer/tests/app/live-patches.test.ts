import { describe, expect, it } from "vitest";
import { snapshotFromDaemonResult } from "../../src/app/live-port.js";
import type { DaemonEvent, DaemonView } from "../../src/shell/types.js";
import { createConnectedShell } from "../../src/shell/shell.js";

const project = {
  projectId: "p1",
  workItemId: "w1",
  workspaceDir: "C:/work/demo",
  title: "Demo",
  phase: "building",
  stateDbPath: "C:/profile/p1.db",
  turnCount: 1,
  hasActiveCard: false,
};
const session = { sessionId: "s1", taskId: "t1", attemptId: "a1", mode: "wrapped", status: "running", pid: 42 };
const runtime = (sessions: readonly unknown[]) => ({
  activeRuntime: "opencode",
  fallbackActive: false,
  fallbackNotice: null,
  binaryPath: null,
  probe: null,
  auth: null,
  activeSessions: sessions,
  paused: false,
  stopped: false,
  lastProbedAt: null,
});
const permission = { attemptId: "a1", taskId: "t1", requestId: "r1", tool: "bash", detail: "npm install", requestedAt: 5 };

/** What harnessd sends for the full snapshot at one moment of a run. */
function reply(sections: Record<string, unknown>) {
  const result = snapshotFromDaemonResult({ as_of_seq: 1, stream_epoch: "epoch-1", sections: { project, ...sections } });
  if (!result) throw new Error("no snapshot");
  return result;
}

const idle = {
  work: { planning: false, building: false, lastBuild: null },
  governor: { level: null, thinkingCap: null, executionCap: null },
  inbox: { questions: [], permissions: [] },
  runtime: runtime([]),
};
const building = {
  work: { planning: false, building: true, lastBuild: null },
  governor: { level: "GREEN", thinkingCap: 4, executionCap: 2 },
  inbox: { questions: [], permissions: [permission] },
  runtime: runtime([session]),
};
const done = {
  work: { planning: false, building: false, lastBuild: "completed" },
  governor: idle.governor,
  inbox: { questions: [{ id: "q1", number: 1, kind: "question", question: "Which colour?" }], permissions: [] },
  runtime: runtime([]),
};

function shownNow(view: DaemonView) {
  return { work: view.work, governor: view.governor, inbox: view.inbox, workers: view.workers.map((w) => ({ ...w, updatedSeq: 0 })), needs: view.needs };
}

let nextRev = 0;
function patches(sections: Record<string, unknown>, projectId = "p1"): DaemonEvent[] {
  nextRev += 1;
  return Object.entries(sections).map(([section, value]) => ({
    seq: 1,
    streamEpoch: "epoch-1",
    topic: "state",
    type: "state.patch",
    ephemeral: true,
    payload: { projectId, section, rev: nextRev, value },
  }));
}

function shellAt(sections: Record<string, unknown>) {
  const connected = createConnectedShell({ snapshot: reply(sections) });
  const deliver = (events: DaemonEvent[]) => {
    connected.client.deliver({ jsonrpc: "2.0", method: "events.batch", params: { stream_epoch: "epoch-1", events } });
    connected.clock.flush(15);
  };
  return { ...connected, deliver, view: () => connected.shell.daemon.store.view() };
}

describe("live state patches", () => {
  it("shows after each step exactly what a fresh snapshot would show", () => {
    const live = shellAt(idle);
    for (const step of [building, done, idle]) {
      live.deliver(patches(step));
      expect(shownNow(live.view())).toEqual(shownNow(shellAt(step).view()));
    }
  });

  it("shows one worker, the permission waiting and the load while building", () => {
    const live = shellAt(idle);
    expect(live.view().governor.level).toBe("UNKNOWN");
    live.deliver(patches(building));
    expect(live.view().workers).toMatchObject([{ id: "a1", detail: "t1", status: "running" }]);
    expect(live.view().inbox.filter((item) => item.bucket === "needs-you")).toMatchObject([{ title: "Allow bash for task t1?" }]);
    expect(live.view().governor).toEqual({ level: "GREEN", driver: "2 tasks at once" });
  });

  it("ignores an older patch and a patch for another project", () => {
    const live = shellAt(idle);
    const older = patches({ work: building.work });
    const newer = patches({ work: done.work });
    live.deliver(newer);
    live.deliver(older);
    expect(live.view().work).toEqual(done.work);
    live.deliver(patches({ work: building.work }, "p2"));
    expect(live.view().work).toEqual(done.work);
  });

  it("keeps a newer snapshot when an older patch arrives late", () => {
    const live = shellAt({ ...done, revs: { work: 7 } });
    live.deliver([
      { seq: 1, streamEpoch: "epoch-1", topic: "state", type: "state.patch", ephemeral: true, payload: { projectId: "p1", section: "work", rev: 6, value: building.work } },
    ]);
    expect(live.view().work).toEqual(done.work);
  });
});
