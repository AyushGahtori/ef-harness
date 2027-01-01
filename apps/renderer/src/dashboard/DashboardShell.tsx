import { runStatus } from "../shell/run-status.js";
import { ConnectionStrip, Placeholder, useConnectionProblem } from "./ConnectionStrip.js";
import { NewerDataBanner, ReadOnlyBanner } from "./RecoveryControls.js";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";
import { CanvasApp } from "../canvas/CanvasApp.js";
import type { CenterTabId } from "../shell/types.js";
import type { DashboardProps } from "./types.js";
import { errorInfo } from "./errors.js";
import { NowPanel } from "./NowPanel.js";
import { OfficePanel } from "./OfficePanel.js";
import { SpecPlanPanel } from "./SpecPlanPanel.js";
import { BoardPanel } from "./BoardPanel.js";
import { PreviewPanel } from "./PreviewPanel.js";
import { ShipPanel } from "./ShipPanel.js";
import { DiagnosticsPanel } from "./DiagnosticsPanel.js";
import { ProjectsPanel } from "./ProjectsPanel.js";
import { XrayPanel } from "./XrayPanel.js";
import { CombinationPanel } from "./CombinationPanel.js";
import { ReefHost } from "./ReefHost.js";
import { DashboardNav } from "./DashboardNav.js";
import { boardModel } from "./board-cards.js";
import { useRememberedTab } from "./remembered-tab.js";
import { useOpenDesignOnce } from "./open-design-once.js";
import { ModelsPanel } from "./ModelsPanel.js";
import { TaskDrawer } from "./TaskDrawer.js";
import { ConnectionsPanel } from "./ConnectionsPanel.js";
import { ReefEdge, usePageHidden } from "../ocean/Ocean.js";

/** Forms, logs and figures stay plain, and the Reef and the Canvas draw their own scene. */
const SCENIC_TABS: ReadonlySet<CenterTabId> = new Set(["now", "board", "office", "spec-plan", "preview", "ship", "projects", "xray", "combination"]);

const EMPTY_NODES: readonly never[] = [];
const EMPTY_EDGES: readonly never[] = [];
const EMPTY_LAYOUT: readonly never[] = [];

// Referentially-stable cache for parsed architecture payloads so CanvasApp never
// re-runs layout or re-renders ReactFlow on unrelated daemon heartbeats.
const ARCH_PARSE_CACHE = new WeakMap<object, ReturnType<typeof parseArchitecturePayload>>();

function getCachedArchitecture(raw: unknown): ReturnType<typeof parseArchitecturePayload> {
  if (!raw || typeof raw !== "object") return null;
  const hit = ARCH_PARSE_CACHE.get(raw);
  if (hit !== undefined) return hit;
  const parsed = parseArchitecturePayload(raw);
  ARCH_PARSE_CACHE.set(raw, parsed);
  return parsed;
}

const MemoCanvasApp = memo(CanvasApp);

// Constant fallbacks: a new function or list on every draw would redraw the Connections tab each time.
const NO_CONNECTIONS_RPC = async (): Promise<Record<string, never>> => ({});
const NO_CLI_LOGS: readonly never[] = [];

/**
 * Unified EF Dashboard combining Canvas, Office, Board, Spec / Plan, Preview, Ship,
 * Diagnostics, All Projects, X-Ray, Combination, and Reef under one sleek header with
 * pure text tabs and a smooth GPU-accelerated sliding underline indicator.
 */
export function DashboardShell(props: DashboardProps) {
  const {
    activeTab,
    view,
    projects,
    projectsLoad = "loading",
    canvasStatus,
    latestCanvasReply,
    onSelectTab,
    onCommand,
    onDispatchCanvasRpc,
    onSendPointToFix,
    onOpenProject,
    onCallConnectionsRpc,
    cliLogsLive,
    activity,
    theme = "dark",
  } = props;

  const pageHidden = usePageHidden();
  const scenic = SCENIC_TABS.has(activeTab);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const closeTask = useCallback(() => setOpenTaskId(null), []);
  // A task belongs to one project.
  useEffect(() => setOpenTaskId(null), [view.projectInfo?.projectId]);

  // The activity history, once per project and connection; live lines arrive on their own.
  const historyKey = view.projectInfo?.projectId ?? "";
  useEffect(() => {
    if (historyKey) onCommand("activity:load");
  }, [historyKey, view.streamEpoch, onCommand]);

  const parsedArch = useMemo(() => getCachedArchitecture(view.architecture ?? null), [view.architecture]);
  const projectName = view.projectInfo?.title ?? view.project.name ?? "EF Harness";
  const projectId = view.projectInfo?.projectId ?? view.project.id ?? "";
  const waitingCount = view.needs
    ? view.needs.permissions.length + view.needs.questions.length
    : view.inbox.filter((item) => item.bucket === "needs-you" && item.unread).length;
  const failedCount = useMemo(
    () => boardModel({ board: view.board, plan: view.plan }).cards.filter((card) => card.state === "ESCALATED" || card.state === "EXHAUSTED").length,
    [view.board, view.plan],
  );
  const openProject = useCallback(
    (id: string) => {
      if (onOpenProject) onOpenProject(id);
      else onCommand(`projects:open:${id}`);
    },
    [onOpenProject, onCommand],
  );
  const liveBlocks = view.liveActivity?.thinkingBlocks ?? [];
  const latestThinking = liveBlocks.find((b) => b.status === "thinking") ?? liveBlocks[liveBlocks.length - 1] ?? null;
  const activeStageObj = (view.liveActivity?.stages ?? []).find((s) => s.status === "running") ?? null;
  const activePipelineStage = activeStageObj?.stage ?? latestThinking?.stage ?? view.plan?.stage ?? null;
  const isPipelineRunning =
    (view.work ? view.work.planning : view.liveActivity?.isRunning === true || view.plan?.status === "running") ||
    view.discoveryActivity?.active === true;
  const refreshState = useCallback(() => onCommand("state:refresh"), [onCommand]);
  const problem = useConnectionProblem(view.link, refreshState);
  const status = problem ? ({ key: "offline", label: "Not connected", tone: "red" } as const) : runStatus(view);
  // Before the first answer there is nothing to show. The Reef draws its own waiting state.
  const firstWait = view.link?.offline === true && view.link.lastUpdateAtMs === null && activeTab !== "swarm";
  const openedDesign = useOpenDesignOnce({
    projectId: view.projectInfo?.projectId ?? "",
    hasDesign: (parsedArch?.nodes.length ?? 0) > 0,
    planning: isPipelineRunning,
    stage: activePipelineStage,
    needsYou: waitingCount > 0,
    activeTab,
    onSelectTab,
  });
  useRememberedTab(view.projectInfo?.projectId ?? "", activeTab, onSelectTab, openedDesign);
  const isError = !isPipelineRunning && view.plan?.status === "rejected";

  const canvasLiveProgress = useMemo(() => {
    if (isPipelineRunning) {
      const stageName = activePipelineStage ?? latestThinking?.stage ?? "architecture";
      const headline =
        latestThinking?.label ||
        (stageName === "architecture"
          ? "Mapping existing code & synthesizing system architecture…"
          : stageName === "planning"
            ? "Compiling feature plans, tasks, and checks…"
            : "Updating project design graph…");
      const detail =
        latestThinking?.feature && latestThinking.feature !== stageName
          ? `Slice: ${latestThinking.feature}`
          : view.liveActivity?.createdFiles.length
            ? `Updated ${String(view.liveActivity.createdFiles.length)} artifact(s)`
            : "Graph refreshes automatically when this pass locks";
      return {
        active: true,
        stage: stageName,
        headline,
        detail,
        model: latestThinking?.model,
        stepCount: liveBlocks.length > 0 ? liveBlocks.length : undefined,
        error: null,
      };
    }
    if (isError && view.plan?.error) {
      return {
        active: false,
        stage: view.plan.stage ?? "architecture",
        headline: errorInfo(view.plan.error).plain,
        detail: view.plan.error,
        error: view.plan.error,
      };
    }
    return null;
  }, [isPipelineRunning, isError, activePipelineStage, latestThinking, liveBlocks.length, view.liveActivity?.createdFiles.length, view.plan?.error, view.plan?.stage]);

  const handleRetryPlan = useCallback(() => onCommand("plan-retry"), [onCommand]);

  const handleRetryCanvas = useCallback(
    () => onDispatchCanvasRpc("canvas.architecture.snapshot", {}),
    [onDispatchCanvasRpc],
  );
  const handleSwitchBoard = useCallback(() => onSelectTab("board"), [onSelectTab]);
  const handleOpenPreview = useCallback(() => onSelectTab("preview"), [onSelectTab]);
  const handleSwitchCanvas = useCallback(() => onSelectTab("canvas"), [onSelectTab]);

  return (
    <div className="ef-dash-root" data-ef-dashboard="true" data-active-tab={activeTab} data-offline={view.link?.offline === true} data-ocean={scenic || undefined} data-page-hidden={pageHidden || undefined}>
      <DashboardNav
        view={view}
        activeTab={activeTab}
        projects={projects}
        status={status}
        badges={{ now: waitingCount, build: failedCount }}
        onSelectTab={onSelectTab}
        onOpenProject={openProject}
      />

      <ConnectionStrip problem={problem} />
      <ReadOnlyBanner view={view} onCommand={onCommand} />
      <NewerDataBanner view={view} onCommand={onCommand} />
      <div className="ef-sr-only" role="status" aria-live="polite">
        {waitingCount > 0 ? `${String(waitingCount)} waiting for you.` : ""}
      </div>

      {/* Active Surface Body */}
      <div className="ef-dash-body">
        {scenic ? <ReefEdge /> : null}
        {firstWait ? (
          <Placeholder />
        ) : activeTab === "now" ? (
          <NowPanel onOpenTask={setOpenTaskId} view={view} activity={activity} onCommand={onCommand} onSelectTab={onSelectTab} />
        ) : null}
        {firstWait ? null : activeTab === "canvas" ? (
          <div className="ef-dash-canvas-host">
            <MemoCanvasApp
              projectName={projectName}
              projectId={projectId}
              nodes={parsedArch?.nodes ?? EMPTY_NODES}
              edges={parsedArch?.edges ?? EMPTY_EDGES}
              layout={parsedArch?.layout ?? EMPTY_LAYOUT}
              {...(parsedArch?.hasExistingCode !== undefined ? { hasExistingCode: parsedArch.hasExistingCode } : {})}
              theme={theme}
              connectionStatus={isPipelineRunning ? "updating" : parsedArch !== null ? "up_to_date" : canvasStatus}
              liveProgress={canvasLiveProgress}
              onRetryPlan={handleRetryPlan}
              latestRpcReply={latestCanvasReply}
              onDispatchRpc={onDispatchCanvasRpc}
              onRetryLoad={handleRetryCanvas}
            />
          </div>
        ) : activeTab === "office" ? (
          <OfficePanel view={view} onOpenTask={setOpenTaskId} activity={activity} onSwitchToBoard={handleSwitchBoard} onCommand={onCommand} />
        ) : activeTab === "spec-plan" ? (
          <SpecPlanPanel view={view} onCommand={onCommand} onOpenCanvas={handleSwitchCanvas} onSelectTab={onSelectTab} />
        ) : activeTab === "board" ? (
          <BoardPanel onOpenTask={setOpenTaskId} view={view} onCommand={onCommand} />
        ) : activeTab === "preview" ? (
          <PreviewPanel view={view} onSendPointToFix={onSendPointToFix} onCommand={onCommand} />
        ) : activeTab === "ship" ? (
          <ShipPanel view={view} onCommand={onCommand} onOpenApp={handleOpenPreview} />
        ) : activeTab === "diagnostics" ? (
          <DiagnosticsPanel view={view} projectCount={projects.length} activity={activity} onCommand={onCommand} />
        ) : activeTab === "models" ? (
          <ModelsPanel view={view} onCommand={onCommand} />
        ) : activeTab === "projects" ? (
          <ProjectsPanel view={view} projects={projects} load={projectsLoad} onCommand={onCommand} {...(onOpenProject ? { onOpenProject } : {})} />
        ) : activeTab === "xray" ? (
          <XrayPanel view={view} activity={activity} onCommand={onCommand} onSelectCanvas={handleSwitchCanvas} />
        ) : activeTab === "combination" ? (
          <CombinationPanel view={view} onCommand={onCommand} />
        ) : activeTab === "connections" ? (
          <ConnectionsPanel
            view={view}
            callRpc={onCallConnectionsRpc ?? NO_CONNECTIONS_RPC}
            cliLogsLive={cliLogsLive ?? NO_CLI_LOGS}
          />
        ) : (
          <ReefHost />
        )}
      </div>
      {openTaskId !== null ? (
        <TaskDrawer view={view} activity={activity} taskId={openTaskId} onClose={closeTask} onCommand={onCommand} />
      ) : null}
    </div>
  );
}
