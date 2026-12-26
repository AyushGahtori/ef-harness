import { describe, expect, it } from "vitest";
import { snapshotFromDaemonResult } from "../../src/app/live-port.js";
import { ManualClock } from "../../src/shell/clock.js";
import { DaemonStore } from "../../src/shell/daemon-store.js";

const PLAN_SECTION = {
  status: "ready",
  planId: "plan-1",
  workItemId: "wi-1",
  projectKind: "web_saas",
  approved: false,
  approvedAt: null,
  stage: "plan_preview",
  features: [{ id: "F-Core", title: "Core", dependsOn: [] }],
  tasks: [
    {
      taskId: "task-1",
      featureId: "F-Core",
      title: "Do the thing",
      band: "wave1",
      level: "L1",
      writeScope: ["src/core/index.ts"],
      dependsOn: [],
      implementsRequirementIds: ["req-1"],
      sliceSha256: "abc",
    },
  ],
  traceabilityPassed: true,
  exportedFiles: ["docs/plan/master.md"],
  error: null,
  updatedAt: 1,
};

const PLAN_PREVIEW_SECTION = {
  available: true,
  approved: false,
  waitingForExplicitStart: true,
  isFirstBuild: true,
  message: "First build waits for Start build.",
  preset: "Balanced",
  peakWorkers: 2,
  plannedCostLabel: "$6.27",
  wallClockLabel: "38 min",
  criticalPathMinutes: 20,
  sequentialMinutes: 40,
  parallelSpeedupFactor: 2,
  paperworkCapPercent: 5,
  estimatedCrewCounts: { Junior: 3 },
  taskCount: 209,
  estimatedCostMicroUsd: "6270000",
  preview: null,
};

const RUNTIME_SECTION = {
  activeRuntime: "worker-loop",
  fallbackActive: true,
  fallbackNotice: "falling back to @ef-harness/worker-loop",
  binaryPath: null,
  probe: null,
  auth: null,
  activeSessions: [],
  paused: false,
  stopped: false,
  lastProbedAt: 42,
};

const WELCOME_BACK_SECTION = {
  showWelcome: true,
  blockedUntilResume: true,
  gatePhase: "REENTRY_AWAITING_RESUME",
  projectName: "Horse Tinder",
  lastActiveLabel: "2 hours ago",
  whereWeLeftOff: ["Half-built swipe deck"],
  whatChanged: [],
  readyLines: [],
  folderMissing: false,
  interruptedTaskIds: ["task-3"],
  activeBuildWork: true,
  resumedAt: null,
};

describe("live daemon snapshot", () => {
  it("keeps composer messages from the daemon chat section", () => {
    const snapshot = snapshotFromDaemonResult({
      as_of_seq: 4,
      stream_epoch: "2",
      sections: {
        m1: { state: "LEASED", live: true },
        chat: {
          messages: [
            { id: "user-1", role: "user", text: "hi" },
            { id: "assistant-1", role: "assistant", text: "Hello" },
          ],
        },
      },
    });
    expect(snapshot?.inbox).toEqual([
      { id: "user-1", bucket: "chat", title: "You: hi", unread: false },
      { id: "assistant-1", bucket: "chat", title: "Hello", unread: true },
    ]);
    expect(snapshot?.run).toBe("running");
  });

  it("maps the plan, planPreview, runtime and welcome-back sections into the store snapshot", () => {
    const snapshot = snapshotFromDaemonResult({
      as_of_seq: 9,
      stream_epoch: "3",
      sections: {
        m1: { state: "IDLE", live: false },
        plan: PLAN_SECTION,
        planPreview: PLAN_PREVIEW_SECTION,
        runtime: RUNTIME_SECTION,
        steering: {
          activeHolds: [],
          pendingClarifications: [],
          recentRoutes: [],
          pausedBySteering: false,
          stoppedBySteering: false,
        },
        welcomeBack: WELCOME_BACK_SECTION,
      },
    });
    expect(snapshot?.plan?.tasks[0]?.taskId).toBe("task-1");
    expect(snapshot?.planPreview?.waitingForExplicitStart).toBe(true);
    expect(snapshot?.planPreview?.preset).toBe("Balanced");
    expect(snapshot?.runtime?.fallbackActive).toBe(true);
    expect(snapshot?.steering?.pausedBySteering).toBe(false);
    expect(snapshot?.welcomeBack?.gatePhase).toBe("REENTRY_AWAITING_RESUME");
    expect(snapshot?.run).toBe("idle");
  });

  it("ignores malformed sections instead of dropping the whole snapshot", () => {
    const snapshot = snapshotFromDaemonResult({
      as_of_seq: 1,
      stream_epoch: "1",
      sections: { plan: { status: "nonsense" }, planPreview: 42, runtime: [], welcomeBack: { gatePhase: "BOGUS" } },
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot?.plan).toBeNull();
    expect(snapshot?.planPreview).toBeNull();
    expect(snapshot?.runtime).toBeNull();
    expect(snapshot?.welcomeBack).toBeNull();
  });
});

describe("sections the screen reads straight from a reply", () => {
  it("keeps git and running work through to the view", () => {
    const git = { repo: true, branch: "main", changedFiles: 2, lastCommit: null };
    const work = { planning: false, building: true, lastBuild: null };
    const snapshot = snapshotFromDaemonResult({ as_of_seq: 1, stream_epoch: "1", sections: { git, work } });
    expect(snapshot).not.toBeNull();
    const store = new DaemonStore({ clock: new ManualClock(), initial: snapshot! });
    expect(store.view().git).toEqual(git);
    expect(store.view().work).toEqual(work);
  });
});

describe("money read from the backend", () => {
  it("stays on screen when a new snapshot arrives, since a snapshot does not carry it", () => {
    const store = new DaemonStore({ clock: new ManualClock(), initial: snapshotFromDaemonResult({}) });
    const budget = { projectId: "proj-1", spentMicroUsd: 140_000, capMicroUsd: 10_000_000, dailySpentMicroUsd: null, dailyCapMicroUsd: null };
    store.setBudget(budget);
    store.hydrate(snapshotFromDaemonResult({}));
    expect(store.view().budget).toEqual(budget);
  });
});
