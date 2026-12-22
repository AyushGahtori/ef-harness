import { memo, useEffect, useMemo, useState, type CSSProperties } from "react";
import type { DaemonView } from "../shell/types.js";
import { OCTOPUS_CROWN, OCTOPUS_EYE, octopusSprite } from "../swarm/panel/common/pixelOctopus.js";
import type { AgentRank, OfficeRoomId, ReplayStep } from "./types.js";
import { buildReplayTimeline } from "./replay-engine.js";

interface OfficePanelProps {
  readonly view: DaemonView;
  readonly onSwitchToBoard: () => void;
  readonly onCommand: (command: string) => void;
}

const RANK_COLOR: Record<AgentRank, string> = {
  Junior: "#22d3ee",
  Mid: "#60a5fa",
  Senior: "#818cf8",
  Principal: "#c084fc",
};

interface RoomSpec {
  readonly id: OfficeRoomId;
  readonly title: string;
  readonly subtitle: string;
  readonly accent: string;
  readonly group: "discovery" | "planning" | "engineering" | "ops";
}

const ROOMS: readonly RoomSpec[] = [
  { id: "discovery", title: "Discovery Lounge", subtitle: "Questions & decisions", accent: "#22d3ee", group: "discovery" },
  { id: "research", title: "Research Library", subtitle: "Stack & API contracts", accent: "#818cf8", group: "discovery" },
  { id: "architecture", title: "Architecture Studio", subtitle: "System map & seams", accent: "#c084fc", group: "planning" },
  { id: "planning", title: "Planning War Room", subtitle: "Features & task briefs", accent: "#60a5fa", group: "planning" },
  { id: "engineering", title: "Engineering Bullpen", subtitle: "Scoped code builders", accent: "#38bdf8", group: "engineering" },
  { id: "qa", title: "QA Verification Lab", subtitle: "Clean-worktree checks", accent: "#2dd4bf", group: "engineering" },
  { id: "integration", title: "Integration Merge Bay", subtitle: "Feature landing & wiring", accent: "#34d399", group: "engineering" },
  { id: "waiting", title: "Waiting on You", subtitle: "Decisions & holds", accent: "#fbbf24", group: "ops" },
  { id: "break", title: "Break Room", subtitle: "Idle / rate-limit wait", accent: "#64748b", group: "ops" },
];

function OctopusIcon({ color, seed = "octling", isPrincipal = false }: { readonly color: string; readonly seed?: string; readonly isPrincipal?: boolean }) {
  const sprite = useMemo(() => octopusSprite(seed, isPrincipal ? "head" : "octopus"), [seed, isPrincipal]);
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

export const OfficePanel = memo(function OfficePanel({ view, onSwitchToBoard, onCommand }: OfficePanelProps) {
  const timeline = useMemo(() => buildReplayTimeline(view), [view]);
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
  const activeStep: ReplayStep | null = timeline[cursor] ?? null;

  const agents = useMemo(() => {
    const byId = new Map<string, ReplayStep>();
    for (const step of visibleSteps) {
      byId.set(step.agentId, step);
    }
    return [...byId.values()];
  }, [visibleSteps]);

  const visibleRooms = useMemo(() => {
    if (roomFilter === "all") return ROOMS;
    return ROOMS.filter((r) => r.group === roomFilter);
  }, [roomFilter]);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.agentId === selectedAgentId) ?? activeStep ?? agents[0] ?? null,
    [agents, selectedAgentId, activeStep],
  );

  const completedCount = visibleSteps.filter((s) => s.status === "completed").length;
  const verifyingCount = agents.filter((a) => a.room === "qa").length;
  const waitingCount = Math.max(
    agents.filter((a) => a.status === "waiting").length,
    view.inbox.filter((item) => item.bucket === "needs-you" && item.unread).length,
  );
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
          <span style={{ fontSize: 16, color: "#818cf8" }}>✦</span>
          <div>
            <div style={{ fontSize: 13.5, fontWeight: 600, color: "#eef2ff" }}>
              Active Floor Plan · {agents.length} Octopus {agents.length === 1 ? "Agent" : "Agents"} On-Site
            </div>
            <div style={{ fontSize: 12, color: "#94a3b8", marginTop: 2 }}>
              {visibleSteps.length} recorded {visibleSteps.length === 1 ? "step" : "steps"} ({completedCount} done) · {verifyingCount} verifying · {waitingCount} waiting on you
            </div>
          </div>
        </div>
        <span className={`ef-pill-badge ${view.governor.level === "RED" ? "rose" : "emerald"}`}>
          <span className="ef-dot-live" /> Memory: {memLabel} ({view.governor.level})
        </span>
      </div>

      {/* Controls Row */}
      <div className="ef-sub-bar">
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div className="ef-seg-group">
            <button type="button" className="ef-seg-btn active" aria-pressed="true">Office View</button>
            <button type="button" className="ef-seg-btn" onClick={onSwitchToBoard}>Board View</button>
          </div>

          <select
            aria-label="Filter office rooms"
            value={roomFilter}
            onChange={(e) => setRoomFilter(e.target.value)}
            style={{
              background: "#111622",
              color: "#e2e8f0",
              border: "1px solid rgba(148,163,184,0.22)",
              borderRadius: 8,
              padding: "5px 10px",
              fontSize: 12,
            }}
          >
            <option value="all">All Rooms (9)</option>
            <option value="discovery">Discovery &amp; Research</option>
            <option value="planning">Architecture &amp; Planning</option>
            <option value="engineering">Engineering, QA &amp; Merge</option>
            <option value="ops">Waiting &amp; Break Room</option>
          </select>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 12, fontSize: 11.5, color: "#94a3b8" }}>
          {(["Junior", "Mid", "Senior", "Principal"] as const).map((rank) => (
            <span key={rank} style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
              <span style={{ width: 8, height: 8, borderRadius: 2, background: RANK_COLOR[rank] }} />
              {rank}
            </span>
          ))}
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
          {followLive && !playing && timeline.length > 0 ? "LIVE · " : ""}Step {timeline.length === 0 ? 0 : cursor + 1}/{timeline.length}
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
                  <span style={{ fontSize: 10.5, color: "#64748b" }}>
                    {roomAgents.length > 0 ? `${String(roomAgents.length)} on-site` : room.subtitle}
                  </span>
                </div>

                <div className="ef-office-room-agents">
                  {roomAgents.length === 0 ? (
                    <div style={{ fontSize: 11.5, color: "#475569", padding: "14px 4px", textAlign: "center" }}>
                      {room.subtitle}
                    </div>
                  ) : (
                    roomAgents.map((agent) => {
                      const color = RANK_COLOR[agent.rank];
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
                            style={{ background: `${color}1c`, border: `1px solid ${color}55` }}
                          >
                            <OctopusIcon color={color} seed={agent.agentId} isPrincipal={agent.rank === "Principal"} />
                          </span>
                          <span className="ef-agent-meta">
                            <div className="ef-agent-name">
                              {agent.agentName}{" "}
                              <span style={{ fontWeight: 400, color: "#94a3b8", fontSize: 11 }}>({agent.rank})</span>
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

        {/* Right Drawer: Worker Inspector */}
        <aside className="ef-drawer" aria-label="Worker Inspector">
          <div className="ef-section-kicker">RIGHT DRAWER — WORKER INSPECTOR</div>
          {selectedAgent ? (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 11, marginTop: 8, marginBottom: 14 }}>
                <div
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: 11,
                    background: `${RANK_COLOR[selectedAgent.rank]}22`,
                    border: `1px solid ${RANK_COLOR[selectedAgent.rank]}66`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <OctopusIcon color={RANK_COLOR[selectedAgent.rank]} seed={selectedAgent.agentId} isPrincipal={selectedAgent.rank === "Principal"} />
                </div>
                <div>
                  <div style={{ fontSize: 14.5, fontWeight: 700, color: "#fff" }}>
                    {selectedAgent.agentName} ({selectedAgent.rank})
                  </div>
                  <div style={{ fontSize: 12, color: "#94a3b8" }}>{selectedAgent.role}</div>
                  <div style={{ fontSize: 11.5, color: "#67e8f9" }}>
                    {selectedAgent.mood} · {selectedAgent.model}
                  </div>
                </div>
              </div>

              <div className="ef-section-kicker">Current Task / Action</div>
              <div className="ef-code-box" style={{ marginBottom: 12, fontSize: 12 }}>
                {selectedAgent.action}
              </div>

              <div className="ef-section-kicker">Artifact / File</div>
              <div className="ef-code-box" style={{ marginBottom: 12, fontSize: 11.5, color: "#93c5fd" }}>
                {selectedAgent.artifact}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12, color: "#cbd5e1", marginBottom: 14 }}>
                <div>✦ Stage: <strong style={{ textTransform: "capitalize" }}>{selectedAgent.stage.replace("_", " ")}</strong></div>
                <div>⚡ Duration: <strong>{selectedAgent.elapsedLabel}</strong></div>
                <div>● Status: <strong style={{ color: selectedAgent.status === "failed" ? "#f43f5e" : "#34d399" }}>{selectedAgent.status}</strong></div>
                {selectedAgent.handoffFrom ? <div>↳ Hand-off from: <strong>{selectedAgent.handoffFrom}</strong></div> : null}
              </div>

              <div className="ef-section-kicker">Quick Actions</div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 6 }}>
                <button type="button" className="ef-btn" onClick={onSwitchToBoard}>View on Board</button>
                <button type="button" className="ef-btn" onClick={() => onCommand("pause-build")}>Pause Run</button>
              </div>
            </>
          ) : (
            <p style={{ fontSize: 12.5, color: "#94a3b8" }}>No worker activity recorded yet.</p>
          )}
        </aside>
      </div>
    </div>
  );
});
