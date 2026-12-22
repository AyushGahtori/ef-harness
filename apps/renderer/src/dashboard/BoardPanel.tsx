import { memo, useMemo, useState } from "react";
import type { DaemonView } from "../shell/types.js";

interface BoardPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: string) => void;
}

type LaneId = "Queued" | "Working" | "Waiting on You" | "Held" | "Verifying" | "Integrating" | "Done";

interface BoardTaskCard {
  readonly id: string;
  readonly title: string;
  readonly feature: string;
  readonly level: string;
  readonly lane: LaneId;
  readonly writeScope: readonly string[];
  readonly statusDetail: string;
  readonly progressPct: number;
  readonly costLabel: string | null;
  readonly model: string | null;
  readonly holdReason: string | null;
}

const LANES: readonly { readonly id: LaneId; readonly tone: string; readonly badgeColor: string }[] = [
  { id: "Queued", tone: "", badgeColor: "#94a3b8" },
  { id: "Working", tone: "tone-blue", badgeColor: "#60a5fa" },
  { id: "Waiting on You", tone: "tone-amber", badgeColor: "#fbbf24" },
  { id: "Held", tone: "tone-rose", badgeColor: "#f43f5e" },
  { id: "Verifying", tone: "tone-cyan", badgeColor: "#22d3ee" },
  { id: "Integrating", tone: "tone-violet", badgeColor: "#a78bfa" },
  { id: "Done", tone: "tone-emerald", badgeColor: "#34d399" },
];

function laneFromRaw(rawLane: unknown, rawState: unknown): LaneId {
  const lane = String(rawLane ?? "").toLowerCase();
  if (lane === "done") return "Done";
  if (lane === "integrating") return "Integrating";
  if (lane === "verifying") return "Verifying";
  if (lane === "held") return "Held";
  if (lane === "waiting_on_you") return "Waiting on You";
  if (lane === "working") return "Working";
  if (lane === "queued") return "Queued";

  const s = String(rawState ?? "").toUpperCase();
  if (s === "ACCEPTED" || s === "MERGED_TO_FEATURE" || s === "DONE") return "Done";
  if (s.includes("INTEGRAT")) return "Integrating";
  if (s === "CLEAN_VERIFY" || s === "STATIC_AUDIT" || s.includes("VERIF")) return "Verifying";
  if (s === "PARKED" || s === "ESCALATED" || s === "EXHAUSTED" || s.includes("HOLD") || s.includes("HELD")) return "Held";
  if (s === "WAITING_INPUT" || s === "HUMAN_OWNED") return "Waiting on You";
  if (s === "LEASED" || s === "CODING" || s.includes("WORK") || s.includes("RUN")) return "Working";
  return "Queued";
}

export const BoardPanel = memo(function BoardPanel({ view, onCommand }: BoardPanelProps) {
  const [filter, setFilter] = useState<"all" | "active" | "attention" | "held">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const boardMeta = useMemo(() => {
    const rawBoard = view.board as {
      tasks?: readonly Record<string, unknown>[];
      capacity?: { workersLeased?: number; workersMax?: number; runSlotsUsed?: number; runSlotsMax?: number; mergeQueueDepth?: number };
    } | null;

    const cards: BoardTaskCard[] = [];
    if (Array.isArray(rawBoard?.tasks) && rawBoard.tasks.length > 0) {
      for (const t of rawBoard.tasks) {
        const id = String(t.id ?? t.taskId ?? cards.length);
        const lane = laneFromRaw(t.lane, t.state);
        const scope = Array.isArray(t.writeScope)
          ? t.writeScope.map(String)
          : Array.isArray(t.files)
            ? t.files.map(String)
            : [];
        const holdObj = t.hold && typeof t.hold === "object" ? (t.hold as { summary?: unknown; reason?: unknown }) : null;
        const holdReason = holdObj ? String(holdObj.summary ?? holdObj.reason ?? "") : null;
        const spendMicro = typeof t.spendMicroUsd === "number" ? t.spendMicroUsd : null;
        cards.push({
          id,
          title: String(t.title ?? id),
          feature: String(t.featureTitle ?? t.featureId ?? t.feature ?? "Core"),
          level: String(t.level ?? "Mid"),
          lane,
          writeScope: scope,
          statusDetail: holdReason || String(t.statusText ?? t.state ?? lane),
          progressPct: lane === "Done" ? 100 : lane === "Integrating" ? 90 : lane === "Verifying" ? 75 : lane === "Working" ? 45 : 0,
          costLabel: spendMicro !== null && spendMicro > 0 ? `$${(spendMicro / 1_000_000).toFixed(2)}` : null,
          model: typeof t.model === "string" && t.model.length > 0 ? t.model : null,
          holdReason,
        });
      }
    } else if (view.plan && view.plan.tasks.length > 0) {
      for (const t of view.plan.tasks) {
        cards.push({
          id: t.taskId,
          title: t.title,
          feature: t.featureId,
          level: t.level,
          lane: "Queued",
          writeScope: t.writeScope,
          statusDetail: `${t.band} · Ready for build`,
          progressPct: 0,
          costLabel: null,
          model: null,
          holdReason: null,
        });
      }
    }

    return { cards, capacity: rawBoard?.capacity ?? null };
  }, [view.board, view.plan]);

  const filteredCards = useMemo(() => {
    if (filter === "active") return boardMeta.cards.filter((c) => c.lane === "Working" || c.lane === "Verifying" || c.lane === "Integrating");
    if (filter === "attention") return boardMeta.cards.filter((c) => c.lane === "Waiting on You" || c.lane === "Held");
    if (filter === "held") return boardMeta.cards.filter((c) => c.lane === "Held");
    return boardMeta.cards;
  }, [boardMeta.cards, filter]);

  const selectedTask = useMemo(
    () => filteredCards.find((c) => c.id === selectedId) ?? null,
    [filteredCards, selectedId],
  );

  const attentionCount = boardMeta.cards.filter((c) => c.lane === "Waiting on You" || c.lane === "Held").length;
  const activeCount = boardMeta.cards.filter((c) => c.lane === "Working" || c.lane === "Verifying" || c.lane === "Integrating").length;
  const doneCount = boardMeta.cards.filter((c) => c.lane === "Done").length;
  const cap = boardMeta.capacity;

  return (
    <div className="ef-dash-panel" data-panel="board">
      <div className="ef-sub-bar">
        <div className="ef-seg-group">
          <button type="button" className={`ef-seg-btn ${filter === "all" ? "active" : ""}`} onClick={() => setFilter("all")}>
            All ({boardMeta.cards.length})
          </button>
          <button type="button" className={`ef-seg-btn ${filter === "active" ? "active" : ""}`} onClick={() => setFilter("active")}>
            Active ({activeCount})
          </button>
          <button type="button" className={`ef-seg-btn ${filter === "attention" ? "active" : ""}`} onClick={() => setFilter("attention")}>
            Needs Attention ({attentionCount})
          </button>
          <button type="button" className={`ef-seg-btn ${filter === "held" ? "active" : ""}`} onClick={() => setFilter("held")}>
            Held
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span className="ef-pill-badge">
            Workers: {cap?.workersLeased ?? view.workers.length}{cap?.workersMax ? `/${String(cap.workersMax)}` : ""}
          </span>
          {cap?.runSlotsMax ? (
            <span className="ef-pill-badge">
              Run Slots: {cap.runSlotsUsed ?? 0}/{cap.runSlotsMax}
            </span>
          ) : null}
          <span className="ef-pill-badge emerald">Done: {doneCount}/{boardMeta.cards.length}</span>
        </div>
      </div>

      <div className={selectedTask ? "ef-split-with-drawer" : ""}>
        <div className="ef-kanban-grid" role="region" aria-label="Task Kanban Board">
          {LANES.map((lane) => {
            const laneCards = filteredCards.filter((c) => c.lane === lane.id);
            return (
              <div key={lane.id} className="ef-kanban-lane">
                <div className="ef-kanban-lane-head">
                  <span style={{ color: "#e2e8f0" }}>{lane.id}</span>
                  <span
                    style={{
                      fontSize: 11,
                      padding: "1px 7px",
                      borderRadius: 999,
                      background: `${lane.badgeColor}22`,
                      color: lane.badgeColor,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {laneCards.length}
                  </span>
                </div>
                {laneCards.length === 0 ? (
                  <div style={{ fontSize: 11.5, color: "#475569", padding: "12px 4px", textAlign: "center" }}>
                    No tasks
                  </div>
                ) : (
                  laneCards.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      className={`ef-task-card ${lane.tone}`}
                      style={selectedTask?.id === card.id ? { outline: "2px solid #22d3ee" } : undefined}
                      onClick={() => setSelectedId((prev) => (prev === card.id ? null : card.id))}
                    >
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: "#f8fafc", lineHeight: 1.35 }}>
                        {card.title}
                      </div>
                      <div style={{ fontSize: 11, color: "#94a3b8", marginTop: 4 }}>
                        {card.level} · {card.feature}
                      </div>
                      {card.writeScope.length > 0 ? (
                        <div
                          style={{
                            fontSize: 10.5,
                            color: "#64748b",
                            marginTop: 5,
                            fontFamily: "var(--efd-mono)",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                          title={card.writeScope.join(", ")}
                        >
                          {card.writeScope[0]}
                        </div>
                      ) : null}
                      {card.progressPct > 0 && card.progressPct < 100 ? (
                        <div className="ef-progress-track" style={{ marginTop: 7 }}>
                          <div className="ef-progress-fill" style={{ width: `${String(card.progressPct)}%` }} />
                        </div>
                      ) : null}
                      {card.costLabel ? (
                        <div style={{ fontSize: 11, color: "#6ee7b7", marginTop: 5 }}>{card.costLabel}</div>
                      ) : null}
                    </button>
                  ))
                )}
              </div>
            );
          })}
        </div>

        {selectedTask ? (
          <aside className="ef-drawer" aria-label="Task Inspector">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
              <div className="ef-section-kicker" style={{ margin: 0 }}>TASK INSPECTOR</div>
              <button type="button" className="ef-btn" style={{ padding: "2px 8px" }} onClick={() => setSelectedId(null)}>
                ✕
              </button>
            </div>
            <h3 style={{ margin: "0 0 8px", fontSize: 14.5, color: "#fff" }}>{selectedTask.title}</h3>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
              <span className="ef-pill-badge cyan">{selectedTask.lane}</span>
              <span className="ef-pill-badge indigo">{selectedTask.level}</span>
              <span className="ef-pill-badge">{selectedTask.feature}</span>
            </div>

            <div className="ef-section-kicker">Owned Write Scope</div>
            <div className="ef-code-box" style={{ marginBottom: 12, color: "#93c5fd" }}>
              {selectedTask.writeScope.length > 0 ? selectedTask.writeScope.join("\n") : "No files assigned"}
            </div>

            <div className="ef-section-kicker">Live Status</div>
            <div className="ef-code-box" style={{ marginBottom: 14 }}>
              <div>Task ID: {selectedTask.id}</div>
              <div>State: {selectedTask.statusDetail}</div>
              {selectedTask.model ? <div>Model: {selectedTask.model}</div> : null}
              {selectedTask.holdReason ? <div style={{ color: "#fda4af" }}>Hold: {selectedTask.holdReason}</div> : null}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <button type="button" className="ef-btn" onClick={() => onCommand("pause-build")}>
                ⏸ Pause Build
              </button>
              <button type="button" className="ef-btn primary-cyan" onClick={() => onCommand("plan-approve-start")}>
                ▶ Start / Resume
              </button>
            </div>
          </aside>
        ) : null}
      </div>
    </div>
  );
});
