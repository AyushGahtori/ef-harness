import { createElement as h } from "react";
import type { SwarmModel, WorkerRecord } from "../../store/model.js";
import {
  coordinatorView,
  displayStatus,
  isResting,
  liveWorkers,
  pipelineView,
  runningRows,
  taskTotals,
  tasksDone,
  threadRows,
  workerById,
  workerTaskTitle,
  workerTone,
  WORKER_STATUS_WORD,
  type TaskTotals,
} from "../../store/selectors.js";
import { readableText } from "../../store/words.js";
import { MOOD_WORD, type Mood } from "../../mood/moodEngine.js";
import { Avatar } from "../common/Avatar.js";
import { Clamp } from "../common/Clamp.js";
import { TONE_COLOR } from "../common/StatusDot.js";
import { GoalCard, PipelineStrip, RunningCard, ScopeNotice, TasksDoneCard, ThreadsList, type TaskDoneRow } from "./OverviewCards.js";
import { domId, type PanelProps } from "../types.js";

/**
 * The Overview: what is running now, then Pipeline, Goal, Tasks done, Threads and The team. Selecting a
 * worker filters every list that can be filtered to that worker.
 */
export function OverviewTab(props: PanelProps) {
  const { model, ui, actions } = props;
  const selected = workerById(model, ui.selectedWorkerId);
  const scope = selected === null ? null : selected.id;
  const titleOf = (worker: WorkerRecord): string => workerTaskTitle(model, worker);
  const totals: TaskTotals = taskTotals(model);
  const doneRows: TaskDoneRow[] = tasksDone(model, scope)
    .slice()
    .reverse()
    .map((entry) => {
      const worker = workerById(model, entry.workerId);
      return {
        key: `${String(entry.seq)}-${entry.taskId}`,
        title: worker === null ? entry.taskId : titleOf(worker),
        summary: readableText(entry.summary) ?? "Finished its task",
        worker,
        handle: worker?.handle ?? entry.workerId,
      };
    });
  return h(
    "div",
    { className: "swarm-stack", "data-tab-content": "overview" },
    selected === null ? null : h(ScopeNotice, { handle: selected.handle, onShowAll: () => actions.select(null) }),
    h(RunningCard, { rows: runningRows(model, scope), scopeHandle: selected?.handle ?? null }),
    h(PipelineStrip, { pipeline: pipelineView(model) }),
    h(GoalCard, { goal: model.goal }),
    h(TasksDoneCard, { totals, rows: doneRows }),
    h(ThreadsList, { rows: threadRows(model, scope), titleOf, openCount: totals.openThreads }),
    h(TeamCard, { model, selectedId: scope, onSelect: actions.select, mood: ui.mood.mood }),
  );
}

/**
 * The team: the coordinator card first (Inko's latest instruction and current mood), then one avatar per worker,
 * with "All" first. An avatar is a button that filters the Overview. Its name is the accessible label.
 */
function TeamCard(props: {
  readonly model: SwarmModel;
  readonly selectedId: string | null;
  readonly onSelect: (id: string | null) => void;
  readonly mood: Mood;
}) {
  const coordinator = coordinatorView(props.model);
  const workers = liveWorkers(props.model);
  return h(
    "section",
    { className: "swarm-card", "aria-labelledby": "swarm-team-heading" },
    h("p", { className: "swarm-overline", id: "swarm-team-heading" }, "The team"),
    h(
      "div",
      { className: "swarm-coordinator" },
      h(Avatar, { seed: "coordinator", hueSlot: 0, size: 48, variant: "head" }),
      h(
        "div",
        { className: "swarm-row-body" },
        h("p", { className: "swarm-row-title" }, coordinator.name, h("span", { className: "swarm-muted" }, ` · Coordinator · ${MOOD_WORD[props.mood]}`)),
        coordinator.instruction === null
          ? h("p", { className: "swarm-muted" }, "No instruction yet.")
          : h(Clamp, { text: coordinator.instruction, lines: 2, tag: "p", className: "swarm-muted" }),
      ),
    ),
    h(
      "div",
      { className: "swarm-team-row", role: "group", "aria-label": "Workers" },
      h(
        "button",
        {
          type: "button",
          className: "swarm-team-all",
          "aria-pressed": props.selectedId === null ? "true" : "false",
          onClick: () => {
            props.onSelect(null);
          },
        },
        "All",
      ),
      ...workers.map((worker) => {
        const status = displayStatus(worker);
        const word = WORKER_STATUS_WORD[status];
        const resting = isResting(worker);
        return h(
          "button",
          {
            key: worker.id,
            type: "button",
            id: domId("swarm-team", worker.id),
            className: "swarm-team-avatar",
            "aria-pressed": props.selectedId === worker.id ? "true" : "false",
            "aria-label": `@${worker.handle}, ${word}`,
            title: `@${worker.handle} · ${word} · ${workerTaskTitle(props.model, worker)}`,
            onClick: () => {
              props.onSelect(worker.id);
            },
          },
          h(Avatar, { seed: worker.id, hueSlot: worker.hueSlot, size: 48, dimmed: resting }),
          h("span", { className: "swarm-avatar-dot", "aria-hidden": "true", style: { background: TONE_COLOR[workerTone(status)] } }),
          resting ? h("span", { className: "swarm-zzz", "aria-hidden": "true" }, "z") : null,
        );
      }),
    ),
    workers.length === 0 ? h("p", { className: "swarm-muted" }, "No workers yet. The coordinator spawns them when work starts.") : null,
  );
}
