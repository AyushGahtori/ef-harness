import { HEARTBEAT_KEYS, sameViewExcept } from "../shell/view-state.js";
import { memo, useMemo, useState } from "react";
import type { DashboardCommand } from "../shell/commands.js";
import type { DaemonView } from "../shell/types.js";
import { boardModel, type BoardTaskCard, type LaneId, laneLabel } from "./board-cards.js";
import { PLAN_ONLY_TEXT } from "../shell/run-status.js";
import { EmptyPage, Sign } from "../ocean/Ocean.js";
import type { SignName } from "../swarm/reef/atlas/props.js";

interface BoardPanelProps {
  readonly view: DaemonView;
  readonly onCommand: (command: DashboardCommand) => void;
  readonly onOpenTask: (taskId: string) => void;
}

const LANES: readonly { readonly id: LaneId; readonly tone: string; readonly badgeColor: string }[] = [
  { id: "Queued", tone: "", badgeColor: "var(--efd-text-muted)" },
  { id: "Working", tone: "tone-blue", badgeColor: "var(--efd-blue)" },
  { id: "Waiting on You", tone: "tone-amber", badgeColor: "var(--efd-amber)" },
  { id: "Held", tone: "tone-rose", badgeColor: "var(--efd-rose)" },
  { id: "Verifying", tone: "tone-cyan", badgeColor: "var(--efd-cyan)" },
  { id: "Integrating", tone: "tone-violet", badgeColor: "var(--efd-violet)" },
  { id: "Done", tone: "tone-emerald", badgeColor: "var(--efd-emerald)" },
];

/** The Reef's sign for a lane. A task that gave up shows "failed", whichever lane holds it. */
const LANE_SIGNS: Readonly<Partial<Record<LaneId, SignName>>> = {
  "Waiting on You": "waiting",
  Held: "blocked",
  Verifying: "checking",
  Done: "done",
};
const GAVE_UP: ReadonlySet<string> = new Set(["ESCALATED", "EXHAUSTED"]);

/** Bubbles rise in the fill, and burst once when every task is done. */
function TaskProgress({ done, total }: { readonly done: number; readonly total: number }) {
  return (
    <div className="ef-board-progress" aria-hidden="true">
      <div className="ef-progress-track">
        <div className="ef-progress-fill" style={{ width: `${String(Math.round((done / total) * 100))}%` }} />
      </div>
      {done === total ? (
        <span className="ef-burst">
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
      ) : null}
    </div>
  );
}

/** "Write code ✓ → Tests ● → Review ○ → Merge ○": where the task really is, not a percentage. */
function Steps({ card }: { readonly card: BoardTaskCard }) {
  if (card.steps.length === 0 || card.lane === "Done") return null;
  const marks = { done: "✓", now: "●", waiting: "○" } as const;
  return (
    <div className="ef-task-steps">
      {card.steps.map((step, index) => (
        <span key={step.label} data-state={step.state}>
          {index > 0 ? "→ " : ""}
          {step.label} {marks[step.state]}
        </span>
      ))}
      {card.attempt !== null || card.elapsed !== null ? (
        <span>{[card.attempt !== null ? `attempt ${String(card.attempt)}` : null, card.elapsed].filter(Boolean).join(" · ")}</span>
      ) : null}
    </div>
  );
}

/** "0/—" says nothing about the limit, so only the number in use is shown. */
const knownCount = (text: string): string => text.replace(/\/—$/, "");

export const BoardPanel = memo(function BoardPanel({ view, onOpenTask }: BoardPanelProps) {
  const [filter, setFilter] = useState<"all" | "active" | "attention" | "held">("all");

  const boardMeta = useMemo(() => boardModel({ board: view.board, plan: view.plan, work: view.work }), [view.board, view.plan, view.work]);

  const filteredCards = useMemo(() => {
    if (filter === "active") return boardMeta.cards.filter((c) => c.lane === "Working" || c.lane === "Verifying" || c.lane === "Integrating");
    if (filter === "attention") return boardMeta.cards.filter((c) => c.lane === "Waiting on You" || c.lane === "Held");
    if (filter === "held") return boardMeta.cards.filter((c) => c.lane === "Held");
    return boardMeta.cards;
  }, [boardMeta.cards, filter]);

  const attentionCount = boardMeta.cards.filter((c) => c.lane === "Waiting on You" || c.lane === "Held").length;
  const activeCount = boardMeta.cards.filter((c) => c.lane === "Working" || c.lane === "Verifying" || c.lane === "Integrating").length;
  const doneCount = boardMeta.cards.filter((c) => c.lane === "Done").length;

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
            Needs you ({attentionCount})
          </button>
          <button type="button" className={`ef-seg-btn ${filter === "held" ? "active" : ""}`} onClick={() => setFilter("held")}>
            On hold
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          {boardMeta.workers ? <span className="ef-pill-badge">Workers: {knownCount(boardMeta.workers)}</span> : null}
          {boardMeta.runSlots ? <span className="ef-pill-badge">Running: {knownCount(boardMeta.runSlots)}</span> : null}
          <span className={`ef-pill-badge ${doneCount > 0 ? "emerald" : ""}`}>Done: {doneCount}/{boardMeta.cards.length}</span>
        </div>
      </div>

      {view.discovery?.planOnly ? <p className="ef-muted-line" role="status">{PLAN_ONLY_TEXT}.{boardMeta.cards.length > 0 ? " These are the planned tasks." : ""}</p> : null}

      {boardMeta.cards.length === 0 ? (
        <EmptyPage title="No tasks yet" line={view.discovery?.planOnly ? "Tasks show up here when there is a plan." : "The crew wakes up when your plan is ready."} />
      ) : (
      <div>
        <TaskProgress done={doneCount} total={boardMeta.cards.length} />
        <div className="ef-kanban-grid" role="region" aria-label="Task Kanban Board">
          {LANES.map((lane) => {
            const laneCards = filteredCards.filter((c) => c.lane === lane.id);
            return (
              <div key={lane.id} className={`ef-kanban-lane${laneCards.length === 0 && filteredCards.length > 0 ? " empty" : ""}`}>
                <div className="ef-kanban-lane-head">
                  <span className="ef-signed" style={{ color: "var(--efd-text)" }}>
                    {LANE_SIGNS[lane.id] ? <Sign name={LANE_SIGNS[lane.id]!} /> : null}
                    {laneLabel(lane.id)}
                  </span>
                  <span
                    style={{
                      fontSize: 13,
                      padding: "1px 7px",
                      borderRadius: 999,
                      background: `color-mix(in srgb, ${lane.badgeColor} 14%, transparent)`,
                      color: lane.badgeColor,
                      fontVariantNumeric: "tabular-nums",
                    }}
                  >
                    {laneCards.length}
                  </span>
                </div>
                {laneCards.length === 0 ? (
                  filteredCards.length > 0 ? null : <div className="ef-muted-line" style={{ textAlign: "center" }}>No tasks</div>
                ) : (
                  laneCards.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      className={`ef-task-card ${lane.tone}`}
                      onClick={() => onOpenTask(card.id)}
                    >
                      <div style={{ fontSize: 14, fontWeight: 600, color: "var(--efd-text)", lineHeight: 1.35 }}>
                        {GAVE_UP.has(card.state) ? <Sign name="failed" /> : null}{GAVE_UP.has(card.state) ? " " : null}
                        {card.title}
                      </div>
                      <div style={{ fontSize: 13, color: "var(--efd-text-muted)", marginTop: 4 }}>
                        {card.level} · {card.feature}
                      </div>
                      {card.writeScope.length > 0 ? (
                        <div
                          style={{
                            fontSize: 13,
                            color: "var(--efd-text-dim)",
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
                      {card.reasons[0] ? <div className="ef-task-reason">{card.reasons[0]}</div> : null}
                      <Steps card={card} />
                      {card.costLabel ? (
                        <div style={{ fontSize: 13, color: "var(--efd-emerald)", marginTop: 5 }}>{card.costLabel}</div>
                      ) : null}
                    </button>
                  ))
                )}
              </div>
            );
          })}
        </div>
      </div>
      )}
    </div>
  );
}, sameViewExcept(HEARTBEAT_KEYS));
