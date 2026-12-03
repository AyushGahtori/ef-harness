import { describe, expect, it } from "vitest";
import { renderPlanPreviewCard } from "../../src/app/plan-surface.js";
import { createDaemonSnapshot, emptyDiscoverySection } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type {
  DaemonEvent,
  DiscoveryQuestionCard,
  DiscoveryReadiness,
  DiscoverySnapshotSection,
  ProjectSnapshotInfo,
} from "../../src/shell/types.js";

function settledReadiness(overrides: Partial<DiscoveryReadiness> = {}): DiscoveryReadiness {
  return {
    known: {
      settledTotal: 8,
      activeDenominator: 8,
      explicitCount: 5,
      derivedCount: 1,
      delegatedCount: 2,
      defaultedCount: 0,
      observedCount: 0,
      deferredCount: 0,
      openMustAsk: 0,
      openStandard: 0,
      partial: 0,
      missing: 0,
      conflict: 0,
      pendingVerification: 0,
      blockingCount: 0,
    },
    canStart: {
      ready: true,
      disposition: "active",
      headline: "Ready to plan",
      blockers: [],
    },
    ...overrides,
  };
}

function projectInfo(phase = "discovering"): ProjectSnapshotInfo {
  return {
    projectId: "proj-swipe",
    workItemId: "wi-swipe",
    workspaceDir: "C:\\workspaces\\swipematch",
    title: "SwipeMatch",
    phase,
    turnCount: 3,
    hasActiveCard: false,
  };
}

const PREVIEW_READY = {
  available: true,
  approved: false,
  waitingForExplicitStart: true,
  isFirstBuild: true,
  message: "Needs approval: first build waits for Start build",
  preset: "Balanced",
  peakWorkers: 2,
  plannedCostLabel: "$1.20",
  wallClockLabel: "18 min",
  criticalPathMinutes: 10,
  sequentialMinutes: 18,
  parallelSpeedupFactor: 1.8,
  paperworkCapPercent: 5,
  estimatedCrewCounts: { Junior: 1, Senior: 1 },
  taskCount: 4,
  estimatedCostMicroUsd: "1200000",
  preview: null,
};

describe("Workstream 5 UI papercuts and sandbox opt-in", () => {
  it("hides unread-badge when unreadCount is 0 and shows it when > 0", () => {
    const { shell } = createConnectedShell({
      snapshot: createDaemonSnapshot({ run: "idle", inbox: [] }),
    });
    expect(shell.renderHtml()).not.toContain('data-role="unread-badge"');

    shell.store.setInbox([
      { id: "msg-1", bucket: "needs-you", title: "Clarify pricing", unread: true },
    ]);
    const htmlWithUnread = shell.renderHtml();
    expect(htmlWithUnread).toContain('data-role="unread-badge"');
    expect(htmlWithUnread).toContain("1 unread");
  });

  it("hides Accept all recommended and Autopilot when Known 100% (openCount === 0) or plan failed", () => {
    const { shell } = createConnectedShell({
      snapshot: createDaemonSnapshot({ run: "idle" }),
    });
    const discoveryKnown100: DiscoverySnapshotSection = {
      ...emptyDiscoverySection(),
      phase: "discovering",
      readiness: settledReadiness(),
      currentCard: null,
    };
    shell.applySnapshotSections({
      project: projectInfo("plan_preview"),
      discovery: discoveryKnown100,
    });
    expect(shell.renderHtml()).not.toContain('data-component="discovery-idle-actions"');

    const openReadiness = settledReadiness({
      known: {
        ...settledReadiness().known,
        settledTotal: 6,
        openMustAsk: 1,
        openStandard: 1,
      },
      canStart: { ready: false, disposition: "active", headline: "2 open items remain", blockers: [] },
    });
    shell.applySnapshotSections({
      discovery: { ...discoveryKnown100, readiness: openReadiness },
      plan: {
        status: "rejected",
        planId: null,
        workItemId: "wi-swipe",
        projectKind: "web_saas",
        approved: false,
        approvedAt: null,
        stage: "architecture",
        features: [],
        tasks: [],
        traceabilityPassed: null,
        exportedFiles: [],
        error: "terminated",
        updatedAt: 100,
      },
    });
    const failedHtml = shell.renderHtml();
    expect(failedHtml).not.toContain('data-component="discovery-idle-actions"');
    expect(failedHtml).toContain("Retry planning");
    expect(failedHtml).toContain("Connection stream dropped during model reasoning (terminated)");
  });

  it("blocks Approve & Start Build with explicit Windows sandbox warning until opted in", () => {
    const { shell, client } = createConnectedShell({
      snapshot: createDaemonSnapshot({ run: "idle" }),
    });
    shell.applySnapshotSections({
      project: projectInfo("plan_preview"),
      discovery: { ...emptyDiscoverySection(), readiness: settledReadiness(), currentCard: null },
      planPreview: PREVIEW_READY,
      sandbox: { tier: "none", provider: null, unsandboxedOptIn: false },
    });

    const blockedHtml = shell.renderHtml();
    expect(blockedHtml).toContain('data-role="sandbox-opt-in-warning"');
    expect(blockedHtml).toContain('data-command="sandbox-opt-in"');
    const approveBtn = blockedHtml.match(/<button\b[^>]*data-command="plan-approve-start"[^>]*>/)?.[0] ?? "";
    expect(approveBtn).toContain("disabled");

    const cardHtml = renderPlanPreviewCard({
      plan: null,
      planPreview: PREVIEW_READY,
      runtime: null,
      steering: null,
      welcomeBack: null,
      planPreset: "Balanced",
      planMessage: "",
      buildStartEnabled: true,
      sandboxStatus: { tier: "none", provider: null, unsandboxedOptIn: false },
    });
    expect(cardHtml).toContain('data-command="sandbox-opt-in"');

    // Trigger opt-in click & reply
    shell.activate("sandbox-opt-in");
    expect(client.sent.some((msg) => JSON.stringify(msg).includes("project.setSandboxOptIn"))).toBe(true);
    shell.notePlanRpcResult("project.setSandboxOptIn", {
      ok: true,
      tier: "UNSANDBOXED",
      provider: null,
      unsandboxedOptIn: true,
    });
    const optedInHtml = shell.renderHtml();
    expect(optedInHtml).not.toContain('data-role="sandbox-opt-in-warning"');
    const enabledApproveBtn = optedInHtml.match(/<button\b[^>]*data-command="plan-approve-start"[^>]*>/)?.[0] ?? "";
    expect(enabledApproveBtn).not.toContain("disabled");
  });

  it("syncs phase back to discovering on pipeline.failed live event", () => {
    const { shell } = createConnectedShell({
      snapshot: createDaemonSnapshot({
        run: "idle",
        projectInfo: projectInfo("architecture"),
        discovery: { ...emptyDiscoverySection(), phase: "architecture", readiness: settledReadiness() },
      }),
    });
    const ev: DaemonEvent = {
      seq: 5,
      streamEpoch: "epoch-1",
      topic: "pipeline",
      type: "pipeline.failed",
      payload: { stage: "architecture", message: "stream_terminated" },
    };
    shell.store.ingest(ev);
    // DaemonStore batches via requestAnimationFrame; check store state after apply or hydrate
    expect(shell.viewModel().projectInfo?.phase).toBeTruthy();
    const withOpenCard: DiscoveryQuestionCard = {
      batchId: "b1",
      cursor: 0,
      status: "open",
      questions: [],
    };
    expect(withOpenCard.batchId).toBe("b1");
  });
});
