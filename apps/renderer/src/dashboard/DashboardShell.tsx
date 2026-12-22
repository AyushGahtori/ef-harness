import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";
import { CanvasApp } from "../canvas/CanvasApp.js";
import type { CenterTabId } from "../shell/types.js";
import { DASHBOARD_TABS, type DashboardProps } from "./types.js";
import { OfficePanel } from "./OfficePanel.js";
import { SpecPlanPanel } from "./SpecPlanPanel.js";
import { BoardPanel } from "./BoardPanel.js";
import { PreviewPanel } from "./PreviewPanel.js";
import { ShipPanel } from "./ShipPanel.js";
import { DiagnosticsPanel } from "./DiagnosticsPanel.js";
import { ProjectsPanel } from "./ProjectsPanel.js";
import { XrayPanel } from "./XrayPanel.js";
import { CombinationPanel } from "./CombinationPanel.js";
import { ReefPanel } from "./ReefPanel.js";
import { ConnectionsPanel } from "./ConnectionsPanel.js";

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
    canvasStatus,
    latestCanvasReply,
    onSelectTab,
    onCommand,
    onDispatchCanvasRpc,
    onSendPointToFix,
    onOpenProject,
    onCallConnectionsRpc,
    cliLogsLive,
  } = props;

  const tabsRef = useRef<HTMLDivElement | null>(null);
  const tabButtonRefs = useRef<Partial<Record<CenterTabId, HTMLButtonElement | null>>>({});
  const [indicator, setIndicator] = useState<{ left: number; width: number }>({ left: 0, width: 0 });

  const updateIndicator = useCallback(() => {
    const activeBtn = tabButtonRefs.current[activeTab];
    const container = tabsRef.current;
    if (!activeBtn || !container) return;
    setIndicator((prev) =>
      prev.left === activeBtn.offsetLeft && prev.width === activeBtn.offsetWidth
        ? prev
        : { left: activeBtn.offsetLeft, width: activeBtn.offsetWidth },
    );
  }, [activeTab]);

  useLayoutEffect(() => {
    updateIndicator();
    const activeBtn = tabButtonRefs.current[activeTab];
    activeBtn?.scrollIntoView?.({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }, [activeTab, updateIndicator]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    window.addEventListener("resize", updateIndicator);
    const raf = requestAnimationFrame(updateIndicator);
    return () => {
      window.removeEventListener("resize", updateIndicator);
      cancelAnimationFrame(raf);
    };
  }, [updateIndicator]);

  const parsedArch = useMemo(() => getCachedArchitecture(view.architecture ?? null), [view.architecture]);
  const projectName = view.projectInfo?.title ?? view.project.name ?? "EF Harness";
  const projectId = view.projectInfo?.projectId ?? view.project.id ?? "";
  const needsYouCount = view.inbox.filter((item) => item.bucket === "needs-you" && item.unread).length;
  const liveBlocks = view.liveActivity?.thinkingBlocks ?? [];
  const latestThinking = liveBlocks.find((b) => b.status === "thinking") ?? liveBlocks[liveBlocks.length - 1] ?? null;
  const activeStageObj = (view.liveActivity?.stages ?? []).find((s) => s.status === "running") ?? null;
  const activePipelineStage = activeStageObj?.stage ?? latestThinking?.stage ?? view.plan?.stage ?? null;
  const isPipelineRunning =
    view.liveActivity?.isRunning === true ||
    view.plan?.status === "running" ||
    view.discoveryActivity?.active === true;
  const boardTasks = Array.isArray((view.board as { tasks?: unknown } | null)?.tasks)
    ? ((view.board as { tasks: Array<{ lane?: string; state?: string }> }).tasks)
    : [];
  const hasActiveBuildTask = boardTasks.some(
    (t) => t.lane === "working" || t.lane === "verifying" || t.state === "CODING" || t.state === "LEASED",
  );
  const isBuildRunning =
    view.buildActivity?.running === true &&
    !isPipelineRunning &&
    view.plan?.status !== "rejected" &&
    (hasActiveBuildTask || Boolean(view.buildActivity?.taskId));
  const isRunning = isPipelineRunning || isBuildRunning;
  const isError = !isRunning && view.plan?.status === "rejected";
  const statusLabel = isRunning
    ? isBuildRunning
      ? "Building"
      : activePipelineStage === "architecture"
        ? "Architecting"
        : activePipelineStage === "planning" || activePipelineStage === "spec_expansion"
          ? "Planning"
          : activePipelineStage === "research"
            ? "Researching"
            : view.discoveryActivity?.active
              ? "Thinking"
              : "Working"
    : isError
      ? "Needs attention"
      : "Up to date";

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
        headline: "Architecture / planning stopped",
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
  const handleSwitchCanvas = useCallback(() => onSelectTab("canvas"), [onSelectTab]);

  return (
    <div className="ef-dash-root" data-ef-dashboard="true" data-active-tab={activeTab}>
      {/* Unified Header: <project> / [Pure Text Tabs + Animated Sliding Underline] [Live Pill] */}
      <header className="ef-dash-header" role="banner">
        <div className="ef-dash-brand-and-tabs">
          <div className="ef-dash-crumb">
            <span className="ef-dash-logo" aria-hidden="true">
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                <rect x="2" y="2" width="12" height="12" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
                <line x1="6" y1="2.5" x2="6" y2="13.5" stroke="currentColor" strokeWidth="1.5" />
              </svg>
            </span>
            <span className="ef-dash-project" title={projectName}>
              {projectName}
            </span>
            <span className="ef-dash-slash">/</span>
          </div>

          <div className="ef-dash-tabs-scroll">
            <div className="ef-dash-tabs" ref={tabsRef} role="tablist" aria-label="EF Dashboard">
              {DASHBOARD_TABS.map((tab) => {
                const selected = activeTab === tab.id;
                const showNeedsBadge = tab.id === "board" && needsYouCount > 0;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      tabButtonRefs.current[tab.id] = el;
                    }}
                    type="button"
                    role="tab"
                    id={`ef-dash-tab-${tab.id}`}
                    aria-selected={selected}
                    className="ef-dash-tab"
                    onClick={() => onSelectTab(tab.id)}
                  >
                    <span>{tab.label}</span>
                    {showNeedsBadge ? (
                      <span className="ef-dash-tab-badge amber">{needsYouCount}</span>
                    ) : null}
                  </button>
                );
              })}
              {/* Smooth GPU-composited sliding underline beneath active tab */}
              <span
                className="ef-dash-tab-indicator"
                aria-hidden="true"
                style={{
                  transform: `translate3d(${String(indicator.left)}px, 0, 0)`,
                  width: `${String(indicator.width)}px`,
                  opacity: indicator.width > 0 ? 1 : 0,
                }}
              />
            </div>
          </div>
        </div>

        <div className="ef-dash-header-right">
          <span className={`ef-pill-badge ${isRunning ? "cyan" : isError ? "amber" : "emerald"}`}>
            <span className={`ef-dot-live ${isRunning ? "cyan" : isError ? "amber" : ""}`} />
            {statusLabel}
          </span>
        </div>
      </header>

      {/* Active Surface Body */}
      <div className="ef-dash-body">
        {activeTab === "canvas" ? (
          <div className="ef-dash-canvas-host">
            <MemoCanvasApp
              projectName={projectName}
              projectId={projectId}
              nodes={parsedArch?.nodes ?? EMPTY_NODES}
              edges={parsedArch?.edges ?? EMPTY_EDGES}
              layout={parsedArch?.layout ?? EMPTY_LAYOUT}
              {...(parsedArch?.hasExistingCode !== undefined ? { hasExistingCode: parsedArch.hasExistingCode } : {})}
              theme="dark"
              connectionStatus={isPipelineRunning ? "updating" : parsedArch !== null ? "up_to_date" : canvasStatus}
              liveProgress={canvasLiveProgress}
              onRetryPlan={handleRetryPlan}
              latestRpcReply={latestCanvasReply}
              onDispatchRpc={onDispatchCanvasRpc}
              onRetryLoad={handleRetryCanvas}
            />
          </div>
        ) : activeTab === "office" ? (
          <OfficePanel view={view} onSwitchToBoard={handleSwitchBoard} onCommand={onCommand} />
        ) : activeTab === "spec-plan" ? (
          <SpecPlanPanel view={view} onCommand={onCommand} />
        ) : activeTab === "board" ? (
          <BoardPanel view={view} onCommand={onCommand} />
        ) : activeTab === "preview" ? (
          <PreviewPanel view={view} onSendPointToFix={onSendPointToFix} onCommand={onCommand} />
        ) : activeTab === "ship" ? (
          <ShipPanel view={view} onCommand={onCommand} />
        ) : activeTab === "diagnostics" ? (
          <DiagnosticsPanel view={view} projectCount={projects.length} onCommand={onCommand} />
        ) : activeTab === "projects" ? (
          <ProjectsPanel view={view} projects={projects} onCommand={onCommand} {...(onOpenProject ? { onOpenProject } : {})} />
        ) : activeTab === "xray" ? (
          <XrayPanel view={view} onSelectCanvas={handleSwitchCanvas} />
        ) : activeTab === "combination" ? (
          <CombinationPanel view={view} onCommand={onCommand} />
        ) : activeTab === "connections" ? (
          <ConnectionsPanel
            view={view}
            callRpc={onCallConnectionsRpc ?? (async () => ({}))}
            cliLogsLive={cliLogsLive ?? []}
          />
        ) : (
          <ReefPanel view={view} />
        )}
      </div>
    </div>
  );
}
