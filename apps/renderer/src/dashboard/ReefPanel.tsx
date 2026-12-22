import { memo, useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionVerb,
  ContextKind,
  PipelinePhase,
  SwarmEvent,
  SwarmEventEnvelope,
  WorkerRole,
} from "@ef-harness/shared-contracts";
import type { DaemonView } from "../shell/types.js";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";
import { isDiagramNode } from "../canvas/categories.js";
import { ReefStage2D, type ReefStageOverlayMeta } from "./ReefStage2D.js";
import { createSwarmStore, useSwarmState, type SwarmStore } from "../swarm/store/swarmStore.js";
import { hueFor, OCTOPUS_EYE, octopusSprite } from "../swarm/panel/common/pixelOctopus.js";
import { buildReplayTimeline } from "./replay-engine.js";
import type { ReplayStep } from "./types.js";

interface ReefPanelProps {
  readonly view: DaemonView;
}

const STAGE_ORDER: readonly { readonly id: string; readonly label: string; readonly match: readonly string[] }[] = [
  { id: "discovery", label: "Discovery", match: ["discovery", "spec_expansion"] },
  { id: "research", label: "Research", match: ["research"] },
  { id: "architecture", label: "Architecture", match: ["architecture"] },
  { id: "planning", label: "Planning", match: ["planning"] },
  { id: "coding", label: "Build", match: ["coding", "verifying", "integrating"] },
];

function verbForStep(step: ReplayStep): ActionVerb {
  const action = step.action.toLowerCase();
  if (action.includes("read") || action.includes("scan") || action.includes("captured")) return "Read";
  if (action.includes("test") || action.includes("verif") || step.stage === "verifying") return "Test";
  if (action.includes("research") || step.stage === "research") return "Search";
  if (action.includes("decompos") || action.includes("mapped") || step.stage === "planning" || step.stage === "architecture") return "Plan";
  if (action.includes("authored") || action.includes("created") || action.includes("implement")) return "Write";
  if (action.includes("edit")) return "Edit";
  return "Think";
}

function workerRoleForStep(step: ReplayStep): WorkerRole {
  if (step.stage === "discovery") return "discovery";
  if (step.stage === "spec_expansion" || step.stage === "research") return "spec";
  if (step.stage === "architecture") return "architect";
  if (step.stage === "planning") return "planner";
  if (step.stage === "verifying") return "tester";
  return "builder";
}

function contextKindForStep(step: ReplayStep): ContextKind {
  if (step.stage === "discovery") return "discovery";
  if (step.stage === "architecture") return "architecture";
  if (step.stage === "planning" || step.stage === "spec_expansion") return "spec";
  if (step.stage === "coding" || step.stage === "verifying") return "code";
  return "file";
}

function shortBubbleObject(step: ReplayStep): string {
  const file = step.artifact.split(/[/\\]/).pop() || step.artifact;
  if (file.length > 0 && file.length <= 28) return file;
  return step.action.slice(0, 28);
}

function buildSwarmEnvelopes(
  projectId: string,
  projectTitle: string,
  timeline: readonly ReplayStep[],
  spendUsd: number,
  capUsd: number,
): { readonly envelopes: readonly SwarmEventEnvelope[]; readonly stepSeqs: readonly number[] } {
  const envelopes: SwarmEventEnvelope[] = [];
  const stepSeqs: number[] = [];
  let seq = 1;
  const push = (event: SwarmEvent): void => {
    envelopes.push({ seq, projectId, event });
    seq += 1;
  };

  const baseAt = timeline[0]?.timestampMs ?? Date.now() - 60_000;
  const phases: readonly { readonly phase: PipelinePhase; readonly title: string }[] = [
    { phase: "discovery", title: "Discovery" },
    { phase: "spec", title: "Spec" },
    { phase: "architecture", title: "Architecture" },
    { phase: "planning", title: "Planning" },
    { phase: "build", title: "Build" },
  ];

  push({
    t: "swarm.started",
    at: baseAt,
    goal: { title: `Plan & Build ${projectTitle}`, summary: `${String(timeline.length)} recorded milestones` },
    phases,
  });

  const spawned = new Map<string, number>();
  const contextItems: Array<{ id: string; kind: ContextKind; title: string; tokens: number; updatedAt: number }> = [];

  timeline.forEach((step, idx) => {
    const at = step.timestampMs || baseAt + (idx + 1) * 2_000;
    let hueSlot = spawned.get(step.agentId);
    if (hueSlot === undefined) {
      hueSlot = spawned.size % 10;
      spawned.set(step.agentId, hueSlot);
      push({
        t: "worker.spawned",
        at,
        worker: {
          id: step.agentId,
          handle: step.agentName.toLowerCase(),
          hueSlot,
          role: workerRoleForStep(step),
          model: step.model,
          threadId: step.stage,
        },
      });
    }

    push({
      t: "worker.status",
      at: at + 50,
      id: step.agentId,
      status: step.status === "failed" ? "error" : step.status === "waiting" ? "waiting" : "working",
    });

    push({
      t: "worker.action",
      at: at + 120,
      id: step.agentId,
      verb: verbForStep(step),
      object: shortBubbleObject(step),
    });

    const reqId = `ctx-${String(idx)}`;
    const itemId = `item-${String(idx)}`;
    const kind = contextKindForStep(step);
    contextItems.push({
      id: itemId,
      kind,
      title: step.artifact,
      tokens: 800 + (idx % 5) * 400,
      updatedAt: at + 180,
    });
    push({
      t: "context.updated",
      at: at + 180,
      fill: Math.min(1, 0.22 + ((idx + 1) / Math.max(1, timeline.length)) * 0.72),
      items: contextItems.slice(-10),
    });
    if (idx % 2 === 0 || idx === timeline.length - 1) {
      push({
        t: "context.request",
        at: at + 210,
        id: step.agentId,
        topic: shortBubbleObject(step),
        requestId: reqId,
      });
      push({
        t: "context.deliver",
        at: at + 260,
        id: step.agentId,
        requestId: reqId,
        itemIds: [itemId],
        kind,
      });
    }

    if (step.status === "completed") {
      push({
        t: "task.completed",
        at: at + 300,
        id: step.agentId,
        taskId: `step-${String(step.index)}`,
        summary: step.action,
      });
    }

    stepSeqs.push(seq - 1);
  });

  push({
    t: "budget.updated",
    at: Date.now(),
    usedUsd: spendUsd,
    limitUsd: capUsd,
    tokens: timeline.length * 4200,
  });

  return { envelopes, stepSeqs };
}

function PixelOctopusMini({ seed, hueSlot, size = 24 }: { readonly seed: string; readonly hueSlot: number; readonly size?: number }) {
  const sprite = useMemo(() => octopusSprite(seed, "octopus"), [seed]);
  const fill = hueFor(hueSlot);
  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${String(sprite.width)} ${String(sprite.height)}`}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      {sprite.cells.map((cell, i) => (
        <rect
          key={i}
          x={cell.x}
          y={cell.y}
          width="1"
          height="1"
          fill={cell.kind === "eye" ? OCTOPUS_EYE : fill}
        />
      ))}
    </svg>
  );
}

export const ReefPanel = memo(function ReefPanel({ view }: ReefPanelProps) {
  const [subTab, setSubTab] = useState<"stage" | "members" | "context">("stage");
  const [fullscreen, setFullscreen] = useState(false);
  const timeline = useMemo(() => buildReplayTimeline(view), [view]);
  const [playing, setPlaying] = useState(false);
  const [followLive, setFollowLive] = useState(true);
  const [speedMs, setSpeedMs] = useState(1100);
  const [cursor, setCursor] = useState(() => Math.max(0, timeline.length - 1));

  const storeRef = useRef<SwarmStore | null>(null);
  if (storeRef.current === null) {
    storeRef.current = createSwarmStore();
  }
  const store = storeRef.current;
  const swarmState = useSwarmState(store);

  const projectId = view.projectInfo?.projectId ?? view.project.id ?? "project";
  const projectTitle = view.projectInfo?.title ?? view.project.name ?? "Project";
  const spendUsd = view.spend.active.kind === "api" ? view.spend.active.spentUsd : 0;
  const capUsd = view.spend.active.kind === "api" ? view.spend.active.capUsd : 16;

  // Real architecture & plan metrics from daemon state
  const metrics = useMemo(() => {
    const parsedArch = parseArchitecturePayload(view.architecture ?? null);
    const archNodes = parsedArch?.nodes ?? [];
    const realArchFeatures = archNodes.filter(
      (n) => n.kind === "feature" && n.id !== "phase0-foundation" && !n.id.startsWith("feature.wi_"),
    ).length;
    const planFeatureCount = Array.isArray(view.plan?.features) ? view.plan.features.length : 0;
    const features = planFeatureCount > 0 ? planFeatureCount : realArchFeatures;
    const diagrams = archNodes.filter(isDiagramNode).length;
    const checksFromArch = archNodes.filter((n) => {
      const k = String(n.kind);
      return k === "check" || k === "verification" || k === "test";
    }).length;
    const planRec = view.plan as unknown as { checks?: unknown[]; tasks?: unknown[]; totalChecks?: number; taskCount?: number; traceabilityPassed?: boolean } | null;
    const previewRec = view.planPreview as unknown as { tasks?: unknown[]; taskCount?: number; checksCount?: number; totalTasks?: number } | null;
    const boardRec = view.board as { tasks?: unknown[] } | null;
    const checksFromPlan = Array.isArray(planRec?.checks)
      ? planRec.checks.length
      : typeof planRec?.totalChecks === "number"
        ? planRec.totalChecks
        : typeof previewRec?.checksCount === "number"
          ? previewRec.checksCount
          : 0;
    const planTasks = Math.max(
      Array.isArray(planRec?.tasks) ? planRec.tasks.length : 0,
      typeof planRec?.taskCount === "number" ? planRec.taskCount : 0,
      Array.isArray(previewRec?.tasks) ? previewRec.tasks.length : 0,
      typeof previewRec?.taskCount === "number" ? previewRec.taskCount : 0,
      typeof previewRec?.totalTasks === "number" ? previewRec.totalTasks : 0,
      Array.isArray(boardRec?.tasks) ? boardRec.tasks.length : 0,
      archNodes.filter((n) => String(n.kind) === "task").length,
    );
    const checks = Math.max(checksFromArch, checksFromPlan, planRec?.traceabilityPassed === true ? planTasks : 0);
    return {
      features,
      diagrams,
      checks,
      tasks: planTasks,
      nodes: archNodes.length,
    };
  }, [view.architecture, view.plan, view.planPreview, view.board]);

  useEffect(() => {
    const latest = Math.max(0, timeline.length - 1);
    setCursor((prev) => {
      if (timeline.length === 0) return 0;
      // Stay pinned to the live head whenever followLive is on (not manually scrubbed back or replaying)
      if (followLive && !playing) return latest;
      return Math.min(prev, latest);
    });
  }, [timeline.length, followLive, playing]);

  useEffect(() => {
    if (!playing || timeline.length <= 1) return undefined;
    const id = window.setInterval(() => {
      setCursor((prev) => (prev + 1 >= timeline.length ? 0 : prev + 1));
    }, speedMs);
    return () => window.clearInterval(id);
  }, [playing, speedMs, timeline.length]);

  const { envelopes, stepSeqs } = useMemo(
    () => buildSwarmEnvelopes(projectId, projectTitle, timeline, spendUsd, capUsd),
    [projectId, projectTitle, timeline, spendUsd, capUsd],
  );

  useEffect(() => {
    const now = Date.now();
    store.dispatch({ type: "reset", projectId, projectTitle, now });
    store.dispatch({ type: "sync", connection: "live", hydrating: false });
    store.dispatch({ type: "events", items: envelopes, origin: "live" });
  }, [store, projectId, projectTitle, envelopes]);

  useEffect(() => {
    if (stepSeqs.length === 0) return;
    if (cursor >= stepSeqs.length - 1 && !playing) {
      store.dispatch({ type: "goLive" });
      return;
    }
    const targetSeq = stepSeqs[cursor] ?? stepSeqs[stepSeqs.length - 1] ?? 1;
    if (store.getState().ui.replay === null) {
      store.dispatch({ type: "replayStart" });
    }
    store.dispatch({ type: "replaySeek", seq: targetSeq });
  }, [store, stepSeqs, cursor, playing]);

  const activeStep = timeline[cursor] ?? null;
  const visibleSteps = useMemo(() => timeline.slice(0, cursor + 1), [timeline, cursor]);
  const workers = Object.values(swarmState.model.workers);
  const contextItems = swarmState.model.context?.items ?? [];
  const contextFill = swarmState.model.context?.fill ?? 0;
  const selectedWorker = swarmState.ui.selectedWorkerId
    ? swarmState.model.workers[swarmState.ui.selectedWorkerId] ?? null
    : null;

  const selectedWorkerSteps = useMemo(() => {
    if (!selectedWorker) return [];
    return timeline.filter((s) => s.agentId === selectedWorker.id);
  }, [selectedWorker, timeline]);

  const stageSummary = useMemo(() => {
    return STAGE_ORDER.map((stageDef) => {
      const matching = timeline.filter((s) => stageDef.match.includes(s.stage));
      const completed = visibleSteps.filter((s) => stageDef.match.includes(s.stage)).length;
      const firstIdx = matching[0]?.index ?? -1;
      const isCurrent = activeStep ? stageDef.match.includes(activeStep.stage) : false;
      return {
        ...stageDef,
        total: matching.length,
        completed,
        firstIdx,
        isCurrent,
      };
    });
  }, [timeline, visibleSteps, activeStep]);

  const stageMeta: ReefStageOverlayMeta = useMemo(
    () => ({
      projectTitle,
      activeStage: activeStep?.stage ?? "ready",
      activeAction: activeStep?.action ?? "Standing by at the Reef coral table",
      activeArtifact: activeStep?.artifact ?? "",
      activeAgentName: activeStep?.agentName ?? "Inko",
      activeModel: activeStep?.model ?? "deepseek-chat",
      stepIndex: cursor,
      totalSteps: timeline.length,
      featureCount: metrics.features,
      taskCount: metrics.tasks,
      checkCount: metrics.checks,
      contextCount: contextItems.length,
      spendUsd,
      capUsd,
      playing,
    }),
    [projectTitle, activeStep, cursor, timeline.length, metrics, contextItems.length, spendUsd, capUsd, playing],
  );

  return (
    <div
      className={`ef-dash-panel ${subTab === "stage" ? "ef-reef-panel" : ""}`}
      data-panel="swarm"
    >
      {/* Compact Top Bar: Sub-tabs + Live Telemetry + Fullscreen Toggle */}
      <div className="ef-reef-topbar">
        <div className="ef-seg-group">
          <button type="button" className={`ef-seg-btn ${subTab === "stage" ? "active" : ""}`} onClick={() => setSubTab("stage")}>
            EF Reef Stage
          </button>
          <button type="button" className={`ef-seg-btn ${subTab === "members" ? "active" : ""}`} onClick={() => setSubTab("members")}>
            Octlings ({workers.length})
          </button>
          <button type="button" className={`ef-seg-btn ${subTab === "context" ? "active" : ""}`} onClick={() => setSubTab("context")}>
            Knowledge Bottle ({contextItems.length})
          </button>
        </div>

        <div className="ef-reef-telemetry-inline">
          <span className="ef-reef-stat-chip">
            <span style={{ color: "#22d3ee" }}>◎</span> <strong>{metrics.features}</strong> features · <strong>{metrics.tasks}</strong> tasks · <strong>{metrics.checks}</strong> checks
          </span>
          <span className="ef-reef-stat-chip">
            Spend <strong style={{ color: "#fff" }}>${spendUsd.toFixed(2)}</strong>{capUsd > 0 ? ` / $${capUsd.toFixed(2)}` : ""}
          </span>
          <span className="ef-pill-badge emerald">
            <span className="ef-dot-live" /> Inko: {swarmState.ui.mood.mood} · {workers.length} {workers.length === 1 ? "Octling" : "Octlings"}
          </span>
          {subTab === "stage" ? (
            <button
              type="button"
              className={`ef-btn ${fullscreen ? "primary-cyan" : ""}`}
              style={{ padding: "5px 10px", fontSize: 11.5 }}
              onClick={() => setFullscreen((f) => !f)}
              title={fullscreen ? "Show Inspector Drawer" : "Expand Reef Stage Fullscreen"}
            >
              {fullscreen ? "⤡ Split View" : "⤢ Fullscreen"}
            </button>
          ) : null}
        </div>
      </div>

      {/* Compact Replay Scrubber Bar */}
      <div className="ef-replay-bar ef-reef-replay-bar">
        <button
          type="button"
          className={`ef-btn ${playing ? "amber" : "primary-cyan"}`}
          onClick={() => {
            if (!playing) {
              setFollowLive(false);
              if (cursor >= timeline.length - 1) setCursor(0);
            }
            setPlaying((p) => !p);
          }}
          style={{ minWidth: 108, padding: "5px 10px" }}
        >
          {playing ? "⏸ Pause" : "▶ Replay Reef"}
        </button>
        <button
          type="button"
          className="ef-btn"
          aria-label="Previous step"
          style={{ padding: "5px 9px" }}
          onClick={() => {
            setPlaying(false);
            setFollowLive(false);
            setCursor((c) => Math.max(0, c - 1));
          }}
        >
          ⏮
        </button>
        <button
          type="button"
          className="ef-btn"
          aria-label="Next step"
          style={{ padding: "5px 9px" }}
          onClick={() => {
            setPlaying(false);
            const latest = Math.max(0, timeline.length - 1);
            setCursor((c) => {
              const next = Math.min(latest, c + 1);
              if (next >= latest) setFollowLive(true);
              return next;
            });
          }}
        >
          ⏭
        </button>
        <input
          type="range"
          className="ef-replay-slider"
          aria-label="Reef swarm replay scrubber"
          min={0}
          max={Math.max(0, timeline.length - 1)}
          value={cursor}
          onChange={(e) => {
            setPlaying(false);
            const next = Number(e.target.value);
            setCursor(next);
            setFollowLive(next >= Math.max(0, timeline.length - 1));
          }}
        />
        <button
          type="button"
          className="ef-btn"
          style={{ padding: "5px 9px" }}
          onClick={() => setSpeedMs((s) => (s === 1100 ? 550 : s === 550 ? 280 : 1100))}
        >
          {speedMs === 1100 ? "1x" : speedMs === 550 ? "2x" : "4x"}
        </button>
        {!followLive || playing ? (
          <button
            type="button"
            className="ef-btn primary-emerald"
            style={{ padding: "5px 10px", fontSize: 11.5 }}
            onClick={() => {
              setPlaying(false);
              setFollowLive(true);
              setCursor(Math.max(0, timeline.length - 1));
            }}
            title="Jump to latest live step"
          >
            ● Live
          </button>
        ) : null}
        <span className="ef-pill-badge cyan">
          {followLive && !playing && timeline.length > 0 ? "LIVE · " : ""}
          {activeStep ? `${activeStep.agentName} · ${activeStep.stage} (${String(cursor + 1)}/${String(timeline.length)})` : "Ready"}
        </span>
      </div>

      {subTab === "stage" ? (
        <div className={`ef-reef-stage-grid ${fullscreen ? "fullscreen" : ""}`}>
          {/* Full-Height, Full-Bleed HiDPI Pixel-Art Reef Stage */}
          <div className="ef-reef-canvas-shell">
            <ReefStage2D
              store={store}
              meta={stageMeta}
              onOpenContext={() => setSubTab("context")}
              onOpenCoordinator={() => store.dispatch({ type: "select", workerId: null })}
            />

            {/* Floating Top-Left Interactive Stage Pills */}
            <div className="ef-reef-hud-top">
              {stageSummary.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  disabled={st.firstIdx < 0}
                  className={`ef-reef-stage-pill ${st.isCurrent ? "current" : st.completed > 0 ? "done" : ""}`}
                  onClick={() => {
                    if (st.firstIdx >= 0) {
                      setPlaying(false);
                      setFollowLive(st.firstIdx >= Math.max(0, timeline.length - 1));
                      setCursor(st.firstIdx);
                    }
                  }}
                >
                  <span className="ef-reef-stage-dot" />
                  {st.label}
                  {st.total > 0 ? <span className="ef-reef-stage-count">{st.completed}/{st.total}</span> : null}
                </button>
              ))}
            </div>

            {/* Floating Bottom Action Bar — Always Visible Even in Fullscreen */}
            <div className="ef-reef-hud-bottom">
              <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                <span className="ef-pill-badge cyan" style={{ padding: "2px 8px", fontSize: 10.5 }}>
                  {activeStep?.agentName ?? "Inko"}
                </span>
                <span style={{ fontSize: 12, fontWeight: 600, color: "#f8fafc", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {activeStep?.action ?? "Standing by"}
                </span>
                {activeStep?.artifact ? (
                  <span style={{ fontSize: 11, color: "#7dd3fc", fontFamily: "var(--efd-mono)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {activeStep.artifact}
                  </span>
                ) : null}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0, fontSize: 11, color: "#94a3b8" }}>
                <span>Model: <strong style={{ color: "#e2e8f0" }}>{activeStep?.model ?? "deepseek-chat"}</strong></span>
                <span>Bottle: <strong style={{ color: "#67e8f9" }}>{Math.round(contextFill * 100)}%</strong></span>
              </div>
            </div>
          </div>

          {/* Rich Right Inspector Drawer (hidden in Fullscreen mode) */}
          {!fullscreen ? (
            <aside className="ef-drawer ef-reef-drawer" aria-label="Reef Inspector">
              {/* Mini KPI Summary */}
              <div className="ef-reef-kpi-grid">
                <div className="ef-reef-kpi">
                  <div className="ef-reef-kpi-val">{metrics.features}</div>
                  <div className="ef-reef-kpi-lbl">Features</div>
                </div>
                <div className="ef-reef-kpi">
                  <div className="ef-reef-kpi-val">{metrics.tasks}</div>
                  <div className="ef-reef-kpi-lbl">Tasks</div>
                </div>
                <div className="ef-reef-kpi">
                  <div className="ef-reef-kpi-val">{metrics.checks}</div>
                  <div className="ef-reef-kpi-lbl">Checks</div>
                </div>
                <div className="ef-reef-kpi">
                  <div className="ef-reef-kpi-val" style={{ color: "#67e8f9" }}>{Math.round(contextFill * 100)}%</div>
                  <div className="ef-reef-kpi-lbl">Bottle</div>
                </div>
              </div>

              <div className="ef-section-kicker" style={{ marginTop: 10 }}>
                {selectedWorker ? `SELECTED OCTLING · @${selectedWorker.handle}` : "INKO · LIVE DISPATCHER"}
              </div>
              {selectedWorker ? (
                <div className="ef-reef-agent-card">
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
                    <div style={{ padding: 6, borderRadius: 9, background: "#09101d", border: "1px solid rgba(34,211,238,0.3)" }}>
                      <PixelOctopusMini seed={selectedWorker.id} hueSlot={selectedWorker.hueSlot} size={32} />
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13.5, color: "#fff" }}>@{selectedWorker.handle}</div>
                      <div style={{ fontSize: 11.5, color: "#94a3b8" }}>{selectedWorker.role} · {selectedWorker.model}</div>
                    </div>
                    <span className="ef-pill-badge cyan" style={{ fontSize: 10, padding: "2px 7px" }}>{selectedWorker.status}</span>
                  </div>
                  <div className="ef-code-box" style={{ marginBottom: 8, fontSize: 11.5 }}>
                    {selectedWorker.lastAction
                      ? `${selectedWorker.lastAction.verb}: ${selectedWorker.lastAction.object}`
                      : selectedWorker.status}
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 11, color: "#94a3b8", marginBottom: 8 }}>
                    <span>Milestones owned: <strong style={{ color: "#fff" }}>{selectedWorkerSteps.length}</strong></span>
                    <button type="button" className="ef-btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={() => store.dispatch({ type: "select", workerId: null })}>
                      Back to Inko
                    </button>
                  </div>
                </div>
              ) : (
                <div className="ef-reef-agent-card">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 4 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700, color: "#67e8f9" }}>{activeStep?.agentName ?? "Inko"}</span>
                    <span className="ef-pill-badge indigo" style={{ padding: "1px 7px", fontSize: 10 }}>{activeStep?.stage ?? "idle"}</span>
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: "#f1f5f9", lineHeight: 1.35, marginBottom: 5 }}>
                    {activeStep ? activeStep.action : "Standing by at the Reef coral table"}
                  </div>
                  {activeStep?.artifact ? (
                    <div style={{ fontSize: 11, color: "#93c5fd", fontFamily: "var(--efd-mono)", wordBreak: "break-all", marginBottom: 6 }}>
                      {activeStep.artifact}
                    </div>
                  ) : null}
                  <div style={{ display: "flex", gap: 10, fontSize: 11, color: "#94a3b8" }}>
                    <span>Model: <strong style={{ color: "#e2e8f0" }}>{activeStep?.model ?? "deepseek-chat"}</strong></span>
                    <span>Elapsed: <strong style={{ color: "#e2e8f0" }}>{activeStep?.elapsedLabel ?? "—"}</strong></span>
                  </div>
                </div>
              )}

              {/* Activity & Hand-offs Feed (scrollable inside drawer) */}
              <div className="ef-section-kicker" style={{ marginTop: 10, display: "flex", justifyContent: "space-between" }}>
                <span>{selectedWorker ? "AGENT MILESTONES" : "ACTIVITY & HAND-OFFS"}</span>
                <span style={{ color: "#64748b" }}>{selectedWorker ? selectedWorkerSteps.length : visibleSteps.length} steps</span>
              </div>
              <div className="ef-reef-feed">
                {(selectedWorker ? selectedWorkerSteps : visibleSteps).slice(-14).reverse().map((s) => {
                  const isHandoff = Boolean(s.handoffFrom && s.handoffFrom !== s.agentName);
                  return (
                    <button
                      key={s.index}
                      type="button"
                      className={`ef-reef-feed-item ${s.index === cursor ? "active" : ""}`}
                      onClick={() => {
                        setPlaying(false);
                        setFollowLive(s.index >= Math.max(0, timeline.length - 1));
                        setCursor(s.index);
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span style={{ fontSize: 11.5, fontWeight: 600, color: isHandoff ? "#67e8f9" : "#c7d2fe" }}>
                          {isHandoff ? `${s.handoffFrom} → ${s.agentName}` : `#${String(s.index + 1)} · ${s.agentName}`}
                        </span>
                        <span style={{ fontSize: 10, color: "#64748b", textTransform: "uppercase" }}>{s.stage}</span>
                      </div>
                      <div style={{ fontSize: 11, color: "#cbd5e1", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {s.action}
                      </div>
                      {s.artifact ? (
                        <div style={{ fontSize: 10, color: "#64748b", fontFamily: "var(--efd-mono)", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {s.artifact}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </aside>
          ) : null}
        </div>
      ) : subTab === "members" ? (
        <div className="ef-grid-2">
          <div className="ef-card">
            <h3 className="ef-section-title">Active Octlings ({workers.length})</h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {workers.map((w) => (
                <div key={w.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 11px", borderRadius: 9, background: "#0d1119", border: "1px solid rgba(148,163,184,0.14)" }}>
                  <PixelOctopusMini seed={w.id} hueSlot={w.hueSlot} size={28} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      @{w.handle} <span className="ef-pill-badge" style={{ marginLeft: 4, fontSize: 10 }}>{w.role}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: "#94a3b8", marginTop: 2 }}>
                      {w.lastAction ? `${w.lastAction.verb} ${w.lastAction.object}` : w.status}
                    </div>
                  </div>
                  <span className="ef-pill-badge cyan">{w.status}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="ef-card">
            <h3 className="ef-section-title">Coordination Log</h3>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {visibleSteps.slice(-10).reverse().map((s) => {
                const isHandoff = Boolean(s.handoffFrom && s.handoffFrom !== s.agentName);
                return (
                  <div key={s.index} style={{ padding: "8px 11px", borderRadius: 9, background: "#0d1119", borderLeft: "3px solid #22d3ee" }}>
                    <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                      {isHandoff ? `${s.handoffFrom} → ${s.agentName}` : `#${String(s.index + 1)} · ${s.agentName}`}
                    </div>
                    <div style={{ fontSize: 11.5, color: "#94a3b8", marginTop: 2 }}>{s.action}</div>
                    <div style={{ fontSize: 10.5, color: "#64748b", fontFamily: "var(--efd-mono)", marginTop: 2 }}>{s.artifact}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="ef-card">
          <h3 className="ef-section-title">Knowledge Bottle — Delivered Context ({contextItems.length})</h3>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))", gap: 10 }}>
            {contextItems.map((item) => (
              <div key={item.id} className="ef-card" style={{ padding: "10px 12px", background: "#0d1119" }}>
                <span className="ef-pill-badge cyan">{item.kind}</span>
                <div style={{ fontWeight: 600, fontSize: 12.5, marginTop: 6, fontFamily: "var(--efd-mono)", wordBreak: "break-all" }}>
                  {item.title}
                </div>
                <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 4 }}>{item.tokens.toLocaleString()} tokens</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});
