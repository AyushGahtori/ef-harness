import { createElement as h, useState, type ReactNode } from "react";
import type { GoalInfo, WorkerRecord } from "../../store/model.js";
import type { PipelineView, RunningRow, TaskTotals, ThreadRow } from "../../store/selectors.js";
import { Clamp } from "../common/Clamp.js";
import { MiniProgress } from "../common/MiniProgress.js";
import { StatusDot, TONE_COLOR } from "../common/StatusDot.js";
import { WorkerChip } from "../common/WorkerChip.js";
import { domId } from "../types.js";

/** GOAL: overline, bold title, one grey line (spec §4.1). */
export function GoalCard(props: { readonly goal: GoalInfo | null }) {
  const body: ReactNode =
    props.goal === null
      ? h("p", { className: "swarm-muted" }, "No goal yet. The coordinator posts one when a run starts.")
      : h(
          "div",
          null,
          h(Clamp, { text: props.goal.title, lines: 2, tag: "h3", className: "swarm-card-title" }),
          h(Clamp, { text: props.goal.summary, lines: 2, tag: "p", className: "swarm-muted" }),
        );
  return h("section", { className: "swarm-card", "aria-labelledby": "swarm-goal-heading" }, h("p", { className: "swarm-overline", id: "swarm-goal-heading" }, "Goal"), body);
}

const STEP_GLYPH = { done: "✓", current: "●", upcoming: "○" } as const;
const STEP_WORD = { done: "done", current: "in progress", upcoming: "upcoming" } as const;

/** The five-step pipeline strip. The current step is marked and labelled, and done steps are checked (spec §4.1). */
export function PipelineStrip(props: { readonly pipeline: PipelineView }) {
  return h(
    "section",
    { className: "swarm-card", "aria-label": "Pipeline" },
    h(
      "ol",
      { className: "swarm-steps" },
      ...props.pipeline.steps.map((step) =>
        h(
          "li",
          {
            key: step.phase,
            className: `swarm-step swarm-step-${step.state}`,
            "aria-current": step.state === "current" ? "step" : undefined,
          },
          h("span", { className: "swarm-step-mark", "aria-hidden": "true" }, STEP_GLYPH[step.state]),
          h("span", { className: "swarm-step-label" }, step.label),
          h("span", { className: "swarm-sr" }, `, ${STEP_WORD[step.state]}`),
        ),
      ),
    ),
  );
}

function Spinner() {
  return h("span", { className: "swarm-spinner", "aria-hidden": "true" });
}

/** Running N: blue dot and "Running", one row per worker in progress (spec §4.1). */
export function RunningCard(props: { readonly rows: readonly RunningRow[]; readonly scopeHandle: string | null }) {
  const head = h(
    "header",
    { className: "swarm-card-head" },
    h(StatusDot, { tone: "blue", word: "Running" }),
    h("span", { className: "swarm-count", "aria-label": `${String(props.rows.length)} running` }, String(props.rows.length)),
  );
  if (props.rows.length === 0) {
    const empty = props.scopeHandle === null ? "Nothing is running right now." : `Nothing is running for @${props.scopeHandle} right now.`;
    return h("section", { className: "swarm-card", "aria-label": "Running" }, head, h("p", { className: "swarm-muted" }, empty));
  }
  return h(
    "section",
    { className: "swarm-card", "aria-label": "Running" },
    head,
    h(
      "ul",
      { className: "swarm-list" },
      ...props.rows.map((row) =>
        h(
          "li",
          { key: row.worker.id, className: "swarm-row" },
          h(Spinner),
          h(
            "div",
            { className: "swarm-row-body" },
            h(Clamp, { text: row.title, lines: 1, tag: "p", className: "swarm-row-title" }),
            row.now === null ? null : h(Clamp, { text: `Now: ${row.now}`, tag: "p", className: "swarm-muted" }),
          ),
          h(WorkerChip, { handle: row.worker.handle, seed: row.worker.id, hueSlot: row.worker.hueSlot }),
        ),
      ),
    ),
  );
}

/** A small ring that fills with done / total (spec §4.1 "ring progress icon"). */
function RingIcon(props: { readonly done: number; readonly total: number }) {
  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const fraction = props.total === 0 ? 0 : Math.min(1, props.done / props.total);
  return h(
    "svg",
    { viewBox: "0 0 20 20", width: 20, height: 20, "aria-hidden": "true", focusable: "false", className: "swarm-ring" },
    h("circle", { cx: 10, cy: 10, r: radius, fill: "none", stroke: "#26262a", strokeWidth: 2 }),
    h("circle", {
      cx: 10,
      cy: 10,
      r: radius,
      fill: "none",
      stroke: TONE_COLOR.green,
      strokeWidth: 2,
      strokeDasharray: `${String(circumference * fraction)} ${String(circumference)}`,
      transform: "rotate(-90 10 10)",
    }),
  );
}

export interface TaskDoneRow {
  readonly key: string;
  readonly title: string;
  readonly summary: string;
  readonly worker: WorkerRecord | null;
  readonly handle: string;
}

/** "X of Y tasks done", collapsible, with "N threads open" on the right (spec §4.1). */
export function TasksDoneCard(props: { readonly totals: TaskTotals; readonly rows: readonly TaskDoneRow[] }) {
  const { done, total, openThreads } = props.totals;
  const summary = h(
    "summary",
    { className: "swarm-card-head swarm-disclosure" },
    h(RingIcon, { done, total }),
    h("span", { className: "swarm-card-title" }, total === 0 ? "No tasks yet" : `${String(done)} of ${String(total)} started tasks done`),
    h("span", { className: "swarm-muted swarm-threads-open" }, `${String(openThreads)} ${openThreads === 1 ? "thread" : "threads"} open`),
  );
  const list =
    props.rows.length === 0
      ? h("p", { className: "swarm-muted" }, "Finished tasks appear here as workers complete them.")
      : h(
          "ul",
          { className: "swarm-list" },
          ...props.rows.map((row) =>
            h(
              "li",
              { key: row.key, className: "swarm-row" },
              h("span", { className: "swarm-check", "aria-hidden": "true" }, "✓"),
              h("span", { className: "swarm-sr" }, "Done: "),
              h(
                "div",
                { className: "swarm-row-body" },
                h(Clamp, { text: row.title, lines: 2, tag: "p", className: "swarm-row-title" }),
                h(Clamp, { text: row.summary, lines: 1, tag: "p", className: "swarm-muted" }),
              ),
              row.worker === null
                ? h(WorkerChip, { handle: row.handle })
                : h(WorkerChip, { handle: row.worker.handle, seed: row.worker.id, hueSlot: row.worker.hueSlot }),
            ),
          ),
        );
  return h("details", { className: "swarm-card", open: true }, summary, list);
}

function ThreadItem(props: { readonly row: ThreadRow; readonly titleOf: (worker: WorkerRecord) => string }) {
  const [open, setOpen] = useState(false);
  const { thread, statusWord, tone, members, now } = props.row;
  const regionId = domId("swarm-thread-body", thread.id);
  const running = members.filter((worker) => worker.lastAction !== null && worker.status === "working");
  return h(
    "li",
    { className: "swarm-thread", "data-tone": tone },
    h(
      "button",
      {
        type: "button",
        className: "swarm-thread-head",
        "aria-expanded": open ? "true" : "false",
        "aria-controls": regionId,
        onClick: () => {
          setOpen(!open);
        },
      },
      h("span", { className: "swarm-thread-dot", "aria-hidden": "true", style: { background: TONE_COLOR[tone] } }),
      h(Clamp, { text: thread.title, lines: 1, className: "swarm-thread-title" }),
      h(StatusDot, { tone, word: statusWord }),
      thread.total === 0 ? null : h(MiniProgress, { done: thread.done, total: thread.total, tone, label: `${String(thread.done)} of ${String(thread.total)} tasks` }),
      h("span", { className: "swarm-chevron", "aria-hidden": "true" }, open ? "▾" : "▸"),
    ),
    h(
      "div",
      { id: regionId, className: "swarm-thread-body", hidden: !open ? true : undefined },
      thread.description.length === 0 ? null : h(Clamp, { text: thread.description, lines: 4, tag: "p", className: "swarm-muted" }),
      now === null ? null : h("p", { className: "swarm-muted" }, `Now: ${now}`),
      ...running.map((worker) =>
        h(
          "div",
          { key: worker.id, className: "swarm-row" },
          h(WorkerChip, { handle: worker.handle, seed: worker.id, hueSlot: worker.hueSlot }),
          h(Clamp, { text: props.titleOf(worker), lines: 1, className: "swarm-muted" }),
        ),
      ),
    ),
  );
}

/** Threads: dot, bold title, status word, mini bar n/m, chevron. Expanded: description, Now line, running rows. */
export function ThreadsList(props: {
  readonly rows: readonly ThreadRow[];
  readonly titleOf: (worker: WorkerRecord) => string;
  readonly openCount: number;
}) {
  return h(
    "section",
    { className: "swarm-card", "aria-label": "Threads" },
    h("header", { className: "swarm-card-head" }, h("span", { className: "swarm-card-title" }, "Threads"), h("span", { className: "swarm-muted" }, `${String(props.openCount)} open`)),
    props.rows.length === 0
      ? h("p", { className: "swarm-muted" }, "No threads yet. Each pipeline phase opens one when it starts.")
      : h("ul", { className: "swarm-list" }, ...props.rows.map((row) => h(ThreadItem, { key: row.thread.id, row, titleOf: props.titleOf }))),
  );
}

/** Shown above the Overview when a worker is selected. "All" clears the selection. */
export function ScopeNotice(props: { readonly handle: string; readonly onShowAll: () => void }) {
  return h(
    "div",
    { className: "swarm-scope" },
    h("span", null, `Showing @${props.handle}`),
    h("button", { type: "button", className: "swarm-link", onClick: props.onShowAll }, "All"),
  );
}
