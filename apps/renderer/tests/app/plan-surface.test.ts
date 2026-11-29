import { describe, expect, it } from "vitest";
import {
  renderPlanPreviewCard,
  renderPlanTable,
  renderRuntimeStatus,
  renderSpecPlanSurface,
  renderSteeringStatus,
  renderWelcomeBackPanel,
  type PlanSurfaceModel,
} from "../../src/app/plan-surface.js";

function model(overrides: Partial<PlanSurfaceModel> = {}): PlanSurfaceModel {
  return {
    plan: null,
    planPreview: null,
    runtime: null,
    steering: null,
    welcomeBack: null,
    planPreset: "Balanced",
    planMessage: "",
    buildStartEnabled: true,
    ...overrides,
  };
}

const planSection = {
  status: "ready" as const,
  planId: "plan-1",
  workItemId: "wi-1",
  projectKind: "web_saas",
  approved: false,
  approvedAt: null,
  stage: "plan_preview",
  features: [{ id: "F-Core", title: "Core standup surface", dependsOn: [] }],
  tasks: [
    {
      taskId: "task-1",
      featureId: "F-Core",
      title: "Post a standup",
      band: "wave1" as const,
      level: "L1",
      writeScope: ["src/core/post.ts"],
      dependsOn: [],
      implementsRequirementIds: ["req-1"],
      sliceSha256: "abc123",
    },
  ],
  traceabilityPassed: true,
  exportedFiles: ["docs/plan/master-plan.md", "docs/plan/dependencies.mmd"],
  error: null,
  updatedAt: 1_700_000_000_000,
};

const previewSection = {
  available: true,
  approved: false,
  waitingForExplicitStart: true,
  isFirstBuild: true,
  message: "First build waits for Start build.",
  preset: "Balanced",
  peakWorkers: 3,
  plannedCostLabel: "$6.27",
  projectedCostLabel: "$5.80",
  wallClockLabel: "38 min",
  criticalPathMinutes: 24,
  sequentialMinutes: 62,
  parallelSpeedupFactor: 1.6,
  paperworkCapPercent: 5,
  estimatedCrewCounts: { Junior: 4, Senior: 1 },
  taskCount: 209,
  estimatedCostMicroUsd: "6270000",
  preview: null,
};

describe("Spec / Plan surface", () => {
  it("offers the explicit Start build gate while the first build is waiting for approval", () => {
    const html = renderPlanPreviewCard(model({ planPreview: previewSection }));
    expect(html).toContain('data-command="plan-approve-start"');
    expect(html).toContain("Start build");
    expect(html).toContain("$6.27");
    expect(html).toContain("38 min");
    expect(html).toContain("Peak workers</dt><dd>3");
    expect(html).toContain("Junior: 4");
    expect(html).toContain('aria-pressed="true">Balanced</button>');
  });

  it("replaces the Start build button with an approved receipt and disables it while offline", () => {
    const approved = renderPlanPreviewCard(
      model({ planPreview: { ...previewSection, approved: true, waitingForExplicitStart: false } }),
    );
    expect(approved).not.toContain('data-command="plan-approve-start"');
    expect(approved).toContain('data-plan-approved="true"');

    const offline = renderPlanPreviewCard(model({ planPreview: previewSection, buildStartEnabled: false }));
    expect(offline).toContain("disabled");
  });

  it("shows a preview message from the shell once a click is in flight", () => {
    const html = renderPlanPreviewCard(model({ planPreview: previewSection, planMessage: "Approving the plan…" }));
    expect(html).toContain("Approving the plan…");
  });

  it("reports the compiled plan, traceability, exported files and task cap", () => {
    const tasks = Array.from({ length: 12 }, (_, index) => ({
      ...planSection.tasks[0]!,
      taskId: `task-${String(index + 1)}`,
      title: `Task ${String(index + 1)}`,
    }));
    const html = renderPlanTable({ ...planSection, tasks });
    expect(html).toContain('data-traceability="pass"');
    expect(html).toContain("docs/plan/master-plan.md");
    expect(html).toContain("docs/plan/dependencies.mmd");
    expect(html).toContain('data-plan-more="true">4 more tasks');
    expect(html.match(/data-task="/g)?.length).toBe(8);
  });

  it("surfaces traceability failures and escapes daemon-supplied text", () => {
    const html = renderPlanTable({
      ...planSection,
      traceabilityPassed: false,
      error: "<script>alert(1)</script>",
      exportedFiles: ["docs/<unsafe>.md"],
    });
    expect(html).toContain('data-traceability="fail"');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("docs/&lt;unsafe&gt;.md");
  });

  it("renders honest empty states before any plan exists", () => {
    const html = renderSpecPlanSurface(model());
    expect(html).toContain('data-plan-empty="true"');
    expect(html).toContain("No plan yet");
    expect(html).toContain("No compiled plan yet");
    expect(html).toContain("Runtime: not probed yet");
    expect(html).toContain("Steering: no held work");
  });

  it("reports the OpenCode fallback notice instead of a silent downgrade", () => {
    const html = renderRuntimeStatus({
      activeRuntime: "worker-loop",
      fallbackActive: true,
      fallbackNotice: "OpenCode not found; falling back to @ef-harness/worker-loop.",
      binaryPath: null,
      probe: null,
      auth: null,
      activeSessions: [],
      paused: false,
      stopped: false,
      lastProbedAt: null,
    });
    expect(html).toContain('data-runtime="worker-loop"');
    expect(html).toContain('data-fallback="true"');
    expect(html).toContain("falling back to @ef-harness/worker-loop");
  });

  it("lists held tasks and recent steering messages", () => {
    const html = renderSteeringStatus({
      activeHolds: [{ taskId: "task-7", reason: "user_pause", source: "steering", summary: "Held while you answered" }],
      pendingClarifications: [],
      recentRoutes: [
        {
          messageId: "msg-1",
          msgSeq: 4,
          text: "change the header copy",
          status: "applied",
          fastPath: false,
          intents: ["feature_change"],
          targetIds: ["task-7"],
          reply: "Holding task-7 while the change lands.",
          createdAt: 1_700_000_000_000,
        },
      ],
      pausedBySteering: true,
      stoppedBySteering: false,
    });
    expect(html).toContain('data-steering="active"');
    expect(html).toContain('data-paused="true"');
    expect(html).toContain("Held while you answered");
    expect(html).toContain("Holding task-7");
  });
});

describe("Welcome-back gate", () => {
  const welcomeBack = {
    showWelcome: true,
    blockedUntilResume: true,
    gatePhase: "REENTRY_AWAITING_RESUME" as const,
    projectName: "Horse Tinder",
    lastActiveLabel: "2 hours ago",
    whereWeLeftOff: ["Matched Buttercup and Duke"],
    whatChanged: ["3 files changed on disk"],
    readyLines: ["Task 3 is ready to retry"],
    folderMissing: false,
    interruptedTaskIds: ["task-3"],
    activeBuildWork: true,
    resumedAt: null,
  };

  it("blocks the build behind an explicit Resume choice", () => {
    const html = renderWelcomeBackPanel(welcomeBack);
    expect(html).toContain('data-surface="welcome-back"');
    expect(html).toContain('data-gate="REENTRY_AWAITING_RESUME"');
    expect(html).toContain('data-command="build-resume:Resume"');
    expect(html).toContain('data-command="build-resume:Stay Paused"');
    expect(html).toContain('data-command="build-resume:Review changes first"');
    expect(html).toContain("Matched Buttercup and Duke");
    expect(html).toContain('data-interrupted-tasks="1"');
  });

  it("renders nothing once the project is open and running", () => {
    expect(renderWelcomeBackPanel({ ...welcomeBack, showWelcome: false, gatePhase: "OPEN" })).toBe("");
    expect(renderWelcomeBackPanel(null)).toBe("");
  });

  it("warns when the project folder is missing", () => {
    const html = renderWelcomeBackPanel({ ...welcomeBack, folderMissing: true });
    expect(html).toContain("data-folder-missing");
  });
});
