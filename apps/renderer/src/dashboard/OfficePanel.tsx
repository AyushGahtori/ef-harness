import { memo, useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from "react";
import { formatElapsed } from "@ef-harness/shared-contracts/activity-text.js";
import { ActionButton } from "./ActionButton.js";
import { ThemeSelect } from "./ThemeSelect.js";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";
import { OCTOPUS_CROWN, OCTOPUS_EYE, octopusSprite } from "../swarm/panel/common/pixelOctopus.js";
import type { ActivityStore } from "../shell/activity-store.js";
import type { OfficeRoomId } from "./types.js";
import { boardModel } from "./board-cards.js";
import { agentsAt, officeSteps, type OfficeStep } from "./office-steps.js";

interface OfficePanelProps {
  readonly view: DaemonView;
  readonly activity: ActivityStore;
  readonly onOpenTask: (taskId: string) => void;
  readonly onSwitchToBoard: () => void;
  readonly onSwitchToReef?: () => void;
  readonly onCommand: (command: DashboardCommand) => void;
}

interface RoomSpec {
  readonly id: OfficeRoomId;
  readonly title: string;
  readonly subtitle: string;
  readonly accent: string;
  readonly group: "discovery" | "planning" | "engineering" | "ops";
}

const ROOMS: readonly RoomSpec[] = [
  { id: "discovery", title: "Discovery Lounge", subtitle: "Questions & decisions", accent: "var(--efd-cyan)", group: "discovery" },
  { id: "research", title: "Research Library", subtitle: "Stack & API contracts", accent: "var(--efd-indigo)", group: "discovery" },
  { id: "architecture", title: "Architecture Studio", subtitle: "System map & seams", accent: "var(--efd-violet)", group: "planning" },
  { id: "planning", title: "Planning War Room", subtitle: "Features & task briefs", accent: "var(--efd-blue)", group: "planning" },
  { id: "engineering", title: "Engineering Bullpen", subtitle: "Scoped code builders", accent: "#38bdf8", group: "engineering" },
  { id: "qa", title: "QA Verification Lab", subtitle: "Clean-worktree checks", accent: "#2dd4bf", group: "engineering" },
  { id: "integration", title: "Integration Merge Bay", subtitle: "Feature landing & wiring", accent: "var(--efd-emerald)", group: "engineering" },
  { id: "waiting", title: "Waiting on You", subtitle: "Decisions & holds", accent: "var(--efd-amber)", group: "ops" },
  { id: "break", title: "Break Room", subtitle: "Idle / rate-limit wait", accent: "var(--efd-text-dim)", group: "ops" },
];

function OctopusIcon({ color, seed }: { readonly color: string; readonly seed: string }) {
  const sprite = useMemo(() => octopusSprite(seed, "octopus"), [seed]);
  return (
    <svg
      width="22"
      height="22"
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
          fill={cell.kind === "eye" ? OCTOPUS_EYE : cell.kind === "crown" ? OCTOPUS_CROWN : color}
        />
      ))}
    </svg>
  );
}

export const OfficePanel = memo(function OfficePanel({ view, activity, onSwitchToBoard, onSwitchToReef, onCommand, onOpenTask }: OfficePanelProps) {
  const items = useSyncExternalStore(activity.subscribe, activity.snapshot, activity.snapshot);
  const names = useMemo(() => new Map(boardModel(view).cards.map((card) => [card.id, card.title])), [view]);
  const timeline = useMemo(() => officeSteps(items, names), [items, names]);
  const [roomFilter, setRoomFilter] = useState<string>("all");
  const [playing, setPlaying] = useState(false);
  const [followLive, setFollowLive] = useState(true);
  const [speedMs, setSpeedMs] = useState(1100);
  const [cursor, setCursor] = useState(() => Math.max(0, timeline.length - 1));
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);

  useEffect(() => {
    const latest = Math.max(0, timeline.length - 1);
    setCursor((prev) => {
      if (timeline.length === 0) return 0;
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

  const visibleSteps = useMemo(() => timeline.slice(0, cursor + 1), [timeline, cursor]);
  const activeStep: OfficeStep | null = timeline[cursor] ?? null;
  const agents = useMemo(() => agentsAt(timeline, cursor), [timeline, cursor]);
  const accentOf = (room: OfficeRoomId) => ROOMS.find((entry) => entry.id === room)?.accent ?? "var(--efd-text-dim)";

  const visibleRooms = useMemo(() => {
    if (roomFilter === "all") return ROOMS;
    return ROOMS.filter((r) => r.group === roomFilter);
  }, [roomFilter]);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.agentId === selectedAgentId) ?? activeStep ?? agents[0] ?? null,
    [agents, selectedAgentId, activeStep],
  );

  const completedCount = visibleSteps.filter((s) => s.status === "done").length;
  const verifyingCount = agents.filter((a) => a.room === "qa").length;
  const waitingCount = Math.max(
    agents.filter((a) => a.status === "waiting").length,
    view.inbox.filter((item) => item.bucket === "needs-you" && item.unread).length,
  );
  const measured = view.governor.level !== "UNKNOWN";
  const memLabel = view.governor.level === "RED" ? "High" : view.governor.level === "ORANGE" ? "Elevated" : "Normal";

  return (
    <div className="ef-dash-panel" data-panel="office">
      {/* Live Summary Strip */}
      <div
        className="ef-card"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          marginBottom: 12,
          padding: "12px 16px",
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 16, color: "var(--efd-indigo)" }}>✦</span>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600, color: "var(--efd-text)" }}>
              {timeline.length === 0 ? "No activity recorded for this project yet." : `${String(agents.length)} on the floor`}
            </div>
            <div style={{ fontSize: 12, color: "var(--efd-text-muted)", marginTop: 2 }}>
              {visibleSteps.length} recorded {visibleSteps.length === 1 ? "step" : "steps"} ({completedCount} done) · {verifyingCount} verifying · {waitingCount} waiting on you
            </div>
          </div>
        </div>
        <span className={`ef-pill-badge ${view.governor.level === "RED" ? "rose" : measured ? "emerald" : ""}`}>
          {measured ? <><span className="ef-dot-live" /> Computer load: {memLabel.toLowerCase()}</> : "Computer load: not measured while idle"}
        </span>
      </div>

      {/* Controls Row */}
      <div className="ef-sub-bar">
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div className="ef-seg-group">
            {onSwitchToReef ? (
              <button type="button" className="ef-seg-btn" onClick={onSwitchToReef}>Octopus Reef</button>
            ) : null}
            <button type="button" className="ef-seg-btn active" aria-pressed="true">Office View</button>
            <button type="button" className="ef-seg-btn" onClick={onSwitchToBoard}>Board View</button>
          </div>

          <ThemeSelect
            aria-label="Filter office rooms"
            size="sm"
            value={roomFilter}
            options={[
              { value: "all", label: "All Rooms (9)" },
              { value: "discovery", label: "Discovery & Research" },
              { value: "planning", label: "Architecture & Planning" },
              { value: "engineering", label: "Engineering, QA & Merge" },
              { value: "ops", label: "Waiting & Break Room" },
            ]}
            onChange={(val) => setRoomFilter(val)}
          />
        </div>

      </div>

      {/* Smooth Play / Pause / Step / Scrub Replay Bar */}
      <div className="ef-replay-bar" data-testid="office-replay-bar">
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
          style={{ minWidth: 88 }}
        >
          {playing ? "⏸ Pause" : "▶ Replay"}
        </button>
        <button
          type="button"
          className="ef-btn"
          aria-label="Previous step"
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
          aria-label="Timeline replay scrubber"
          min={0}
          max={Math.max(0, timeline.length - 1)}
          value={cursor}
          style={{
            "--range-pct": `${timeline.length > 1 ? Math.round((cursor / (timeline.length - 1)) * 100) : 100}%`,
          } as CSSProperties}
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
          onClick={() => setSpeedMs((s) => (s === 1100 ? 550 : s === 550 ? 280 : 1100))}
          title="Replay speed"
        >
          {speedMs === 1100 ? "1x" : speedMs === 550 ? "2x" : "4x"}
        </button>
        {!followLive || playing ? (
          <button
            type="button"
            className="ef-btn primary-emerald"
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
        <span className="ef-pill-badge indigo" style={{ fontVariantNumeric: "tabular-nums" }}>
          {timeline.length === 0 ? "" : followLive && !playing ? "Live · " : "Replay · "}Step {timeline.length === 0 ? 0 : cursor + 1}/{timeline.length}
        </span>
      </div>

      {/* Main Split: Zero-Overlap Multi-Room Floor Plan + Right Worker Inspector */}
      <div className="ef-split-with-drawer">
        <div className="ef-office-floor" role="region" aria-label="EF Office Floor Plan">
          {visibleRooms.map((room) => {
            const roomAgents = agents.filter((a) => a.room === room.id);
            const isActiveRoom = activeStep?.room === room.id;
            return (
              <section
                key={room.id}
                className={`ef-office-room ${isActiveRoom ? "is-active-room" : ""}`}
                style={{ "--room-accent": room.accent } as CSSProperties}
              >
                <div className="ef-office-room-head">
                  <span className="ef-office-room-title">
                    <span className="ef-office-room-dot" style={{ background: room.accent }} />
                    {room.title}
                  </span>
                  <span style={{ fontSize: 12, color: "var(--efd-text-dim)" }}>
                    {roomAgents.length > 0 ? `${String(roomAgents.length)} on-site` : room.subtitle}
                  </span>
                </div>

                <div className="ef-office-room-agents">
                  {roomAgents.length === 0 ? (
                    <div style={{ fontSize: 12, color: "var(--efd-text-dim)", padding: "14px 4px", textAlign: "center", opacity: 0.72 }}>
                      No one here yet
                    </div>
                  ) : (
                    roomAgents.map((agent) => {
                      const color = accentOf(agent.room);
                      const isSelected = selectedAgent?.agentId === agent.agentId;
                      const isSpeaking = activeStep?.agentId === agent.agentId;
                      return (
                        <button
                          key={agent.agentId}
                          type="button"
                          className={`ef-agent-pod ${isSelected ? "is-selected" : ""} ${isSpeaking && playing ? "is-speaking" : ""}`}
                          style={{ "--agent-color": color } as CSSProperties}
                          onClick={() => setSelectedAgentId(agent.agentId)}
                        >
                          <span
                            className="ef-agent-avatar"
                            style={{ background: `color-mix(in srgb, ${color} 11%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 33%, transparent)` }}
                          >
                            <OctopusIcon color={color} seed={agent.agentId} />
                          </span>
                          <span className="ef-agent-meta">
                            <div className="ef-agent-name">
                              {agent.agentName}
                            </div>
                            <div className="ef-agent-action" title={agent.action}>
                              {agent.action}
                            </div>
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </section>
            );
          })}
        </div>

        {/* Right side: the chosen avatar's newest step */}
        <aside className="ef-drawer" aria-label="Worker Inspector">
          {selectedAgent ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 11, marginTop: 8, marginBottom: 14 }}>
                <OctopusIcon color={accentOf(selectedAgent.room)} seed={selectedAgent.agentId} />
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 700 }}>{selectedAgent.agentName}</div>
                  {selectedAgent.model ? <div style={{ fontSize: 12, color: "var(--efd-cyan)" }}>{selectedAgent.model}</div> : null}
                </div>
              </div>

              <div className="ef-code-box" style={{ marginBottom: 12, fontSize: 12 }}>
                {selectedAgent.action}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, marginBottom: 14 }}>
                {selectedAgent.target ? <div>About: <strong>{selectedAgent.target}</strong></div> : null}
                <div>When: <strong>{new Date(selectedAgent.at).toLocaleTimeString([], { hour12: false })}</strong></div>
                {selectedAgent.durationMs !== null ? <div>Took: <strong>{formatElapsed(selectedAgent.durationMs)}</strong></div> : null}
                <div>Status: <strong>{selectedAgent.status}</strong></div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                {selectedAgent.agentId.startsWith("task:") ? (
                  <button type="button" className="ef-btn" onClick={() => onOpenTask(selectedAgent.agentId.slice("task:".length))}>Open task</button>
                ) : null}
                <button type="button" className="ef-btn" onClick={onSwitchToBoard}>View on Board</button>
                {view.work?.building ? (
                  <ActionButton view={view} command="pause-build" onCommand={onCommand}>Pause Run</ActionButton>
                ) : null}
              </div>
            </>
          ) : (
            <p style={{ fontSize: 12.5, color: "var(--efd-text-muted)" }}>No activity recorded for this project yet.</p>
          )}
        </aside>
      </div>
    </div>
  );
});
