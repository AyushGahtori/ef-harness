import { createElement as h, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import type { SwarmModel, WorkerRecord } from "../../store/model.js";
import { graphNodeIds, handoffEdges, mentionEdges, type GraphEdge } from "../../store/graph.js";
import { displayStatus, liveWorkers, workerTaskTitle, WORKER_STATUS_WORD } from "../../store/selectors.js";
import { hueFor } from "../common/pixelOctopus.js";
import { plural } from "../format.js";
import type { PanelActions } from "../types.js";
import { CENTER_CLEAR, GRAPH_SIZE, hiveLayout, mentionsLayout, NODE_RADIUS, type GraphLayout, type HiveGroup } from "./layout.js";

export type GraphMode = "hive" | "mentions";

export const GRAPH_MODE_LABEL: Readonly<Record<GraphMode, string>> = { hive: "Hive", mentions: "Mentions" };

/** Colours from the spec tokens (§5). The graph is dark only, like the rest of the panel. */
const BLUE = "var(--blue, #3b82f6)";
const GREEN = "var(--green, #7cc36b)";
const AMBER = "var(--amber, #e0b44c)";
const TEXT_1 = "var(--text-1, #ececef)";
const TEXT_2 = "var(--text-2, #9a9aa2)";
const BORDER = "var(--border, #26262a)";
const SURFACE = "var(--surface, #141416)";

/**
 * The node that arrow keys move to. Arrow keys and Home and End clamp at the ends. Null for any other key.
 */
export function nextGraphIndex(current: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return Math.min(current + 1, count - 1);
    case "ArrowLeft":
    case "ArrowUp":
      return Math.max(current - 1, 0);
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

/** A percentage of the square, to two decimals, so node positions stay stable across renders. */
function percent(value: number): string {
  return `${((value / GRAPH_SIZE) * 100).toFixed(3)}%`;
}

/** The sentence for one link, shared by the list fallback and the tests. */
export function linkText(edge: GraphEdge, handles: ReadonlyMap<string, string>): string {
  const from = `@${handles.get(edge.from) ?? edge.from}`;
  const to = `@${handles.get(edge.to) ?? edge.to}`;
  if (edge.kind === "waiting") return `${from} waits on ${to}`;
  return `${from} hands context to ${to}, ${plural(edge.count, "time")}`;
}

export interface GraphTabProps {
  readonly model: SwarmModel;
  readonly selectedWorkerId: string | null;
  readonly actions: PanelActions;
  /** The mode the tab opens in. Hive by default. */
  readonly initialMode?: GraphMode;
}

/**
 * The Graph tab (spec §4.4): the Hive layout, or Mentions. Each worker is a real button, so it can be reached and
 * selected from the keyboard (arrows move between nodes, Enter selects). A plain list gives the same facts to a
 * screen reader, so the picture is never the only place they appear.
 */
export function GraphTab(props: GraphTabProps) {
  const { model, actions } = props;
  const [mode, setMode] = useState<GraphMode>(props.initialMode ?? "hive");
  /** The node that holds the tab stop once the user has moved within the graph. Null until then (see focusIndex). */
  const [focus, setFocus] = useState<number | null>(null);

  const workers = liveWorkers(model);
  const selectedIndex = workers.findIndex((worker) => worker.id === props.selectedWorkerId);
  const handles = new Map(workers.map((worker) => [worker.id, worker.handle] as const));
  const threads = model.threadOrder.flatMap((id) => {
    const thread = model.threads[id];
    return thread === undefined ? [] : [{ id: thread.id, title: thread.title, done: thread.status === "done" }];
  });
  const layout: GraphLayout =
    mode === "hive"
      ? hiveLayout(
          workers.map((worker) => ({ id: worker.id, threadId: worker.threadId })),
          threads,
        )
      : mentionsLayout(graphNodeIds(model));
  const edges = mode === "hive" ? handoffEdges(model) : mentionEdges(model);
  // The tab stop starts on the selected worker, or the first node when nothing is selected.
  const focusIndex = Math.min(focus ?? Math.max(0, selectedIndex), Math.max(0, workers.length - 1));

  const modeButtons = (["hive", "mentions"] as const).map((item) =>
    h(
      "button",
      {
        key: item,
        type: "button",
        className: "swarm-graph-mode",
        "aria-pressed": mode === item ? "true" : "false",
        style: modeButtonStyle(mode === item),
        onClick: () => {
          setMode(item);
        },
      },
      GRAPH_MODE_LABEL[item],
    ),
  );

  if (workers.length === 0) {
    return h(
      "div",
      { className: "swarm-graph", "data-graph": mode },
      h("div", { role: "group", "aria-label": "Graph mode", style: { display: "flex", gap: "8px" } }, ...modeButtons),
      h("p", { style: mutedStyle() }, "No workers yet. The graph fills in as the run spawns them."),
    );
  }

  const stage = h(
    "div",
    {
      className: "swarm-graph-stage",
      "data-graph-stage": mode,
      style: {
        position: "relative",
        width: "100%",
        aspectRatio: "1 / 1",
        border: `1px solid ${BORDER}`,
        borderRadius: "12px",
        background: SURFACE,
        overflow: "hidden",
      },
    },
    h(
      "svg",
      {
        viewBox: `0 0 ${String(GRAPH_SIZE)} ${String(GRAPH_SIZE)}`,
        "aria-hidden": "true",
        focusable: "false",
        style: { position: "absolute", inset: 0, width: "100%", height: "100%" },
      },
      ...(mode === "hive" ? groupOutlines(layout.groups) : []),
      ...edgeLines(edges, layout.positions),
      mode === "hive" ? centreMark() : null,
    ),
    ...workers.map((worker, index) =>
      nodeButton(worker, index, workers.length, layout, focusIndex, mode, props.selectedWorkerId, model, actions, setFocus),
    ),
  );

  return h(
    "div",
    { className: "swarm-graph", "data-graph": mode, style: { display: "flex", flexDirection: "column", gap: "12px" } },
    h("div", { role: "group", "aria-label": "Graph mode", style: { display: "flex", gap: "8px" } }, ...modeButtons),
    mode === "hive" && !layout.fit
      ? h(
          "p",
          { style: mutedStyle() },
          "The threads are too many to draw as clusters, so every worker is shown in one spiral.",
        )
      : null,
    stage,
    legend(mode),
    h(
      "ul",
      { className: "swarm-graph-list", "aria-label": "Members in the graph", style: listStyle() },
      ...workers.map((worker) => h("li", { key: worker.id }, memberLine(worker, model, edges))),
    ),
    edges.length === 0
      ? h("p", { style: mutedStyle() }, mode === "hive" ? "No hand-offs yet." : "No links yet.")
      : h(
          "ul",
          { className: "swarm-graph-links", "aria-label": "Links", style: listStyle() },
          ...edges.map((edge) => h("li", { key: `${edge.kind}:${edge.from}:${edge.to}` }, linkText(edge, handles))),
        ),
  );
}

function nodeButton(
  worker: WorkerRecord,
  index: number,
  count: number,
  layout: GraphLayout,
  focusIndex: number,
  mode: GraphMode,
  selectedWorkerId: string | null,
  model: SwarmModel,
  actions: PanelActions,
  setFocus: (index: number) => void,
): ReactNode {
  const point = layout.positions[worker.id];
  if (point === undefined) return null;
  const selected = selectedWorkerId === worker.id;
  const word = WORKER_STATUS_WORD[displayStatus(worker)];
  return h(
    "button",
    {
      key: worker.id,
      type: "button",
      className: "swarm-graph-node",
      "data-graph-node": worker.id,
      "data-mode": mode,
      "aria-pressed": selected ? "true" : "false",
      "aria-label": `@${worker.handle}, ${word}, ${workerTaskTitle(model, worker)}`,
      tabIndex: index === focusIndex ? 0 : -1,
      title: `@${worker.handle}`,
      style: nodeStyle(worker, point, selected),
      onClick: () => {
        actions.select(worker.id);
      },
      onFocus: () => {
        setFocus(index);
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        const next = nextGraphIndex(index, event.key, count);
        if (next === null) return;
        event.preventDefault();
        setFocus(next);
        const nodes = event.currentTarget.parentElement?.querySelectorAll<HTMLElement>("[data-graph-node]");
        nodes?.item(next)?.focus();
      },
    },
    worker.handle.slice(0, 1).toUpperCase(),
  );
}

function groupOutlines(groups: readonly HiveGroup[]): ReactNode[] {
  return groups.map((group) =>
    h("circle", {
      key: `group:${group.key}`,
      cx: group.center.x,
      cy: group.center.y,
      r: group.extent + NODE_RADIUS + 6,
      fill: "none",
      stroke: group.done ? GREEN : BORDER,
      strokeWidth: group.done ? 2 : 1,
    }),
  );
}

function centreMark(): ReactNode {
  return h("circle", { cx: GRAPH_SIZE / 2, cy: GRAPH_SIZE / 2, r: CENTER_CLEAR - 8, fill: "none", stroke: BORDER, strokeWidth: 1 });
}

function edgeLines(edges: readonly GraphEdge[], positions: Readonly<Record<string, { x: number; y: number }>>): ReactNode[] {
  const lines: ReactNode[] = [];
  for (const edge of edges) {
    const from = positions[edge.from];
    const to = positions[edge.to];
    if (from === undefined || to === undefined) continue;
    lines.push(
      h("line", {
        key: `${edge.kind}:${edge.from}:${edge.to}`,
        x1: from.x,
        y1: from.y,
        x2: to.x,
        y2: to.y,
        stroke: edge.kind === "waiting" ? AMBER : BLUE,
        strokeWidth: 1 + Math.min(edge.count, 4),
        strokeDasharray: edge.kind === "waiting" ? "6 4" : undefined,
        strokeLinecap: "round",
      }),
    );
  }
  return lines;
}

function legend(mode: GraphMode): ReactNode {
  const items = [
    "Solid blue line: context hand-off. Thicker lines mean more hand-offs.",
    "Dashed amber line: waiting on another worker.",
    mode === "hive" ? "Green outline: thread done. Inko, the coordinator, is at the centre." : "Lines point from the worker to the one it refers to.",
  ];
  return h(
    "ul",
    { className: "swarm-graph-legend", "aria-label": "Legend", style: listStyle() },
    ...items.map((text) => h("li", { key: text }, text)),
  );
}

function memberLine(worker: WorkerRecord, model: SwarmModel, edges: readonly GraphEdge[]): string {
  const out = edges.filter((edge) => edge.kind === "handoff" && edge.from === worker.id).reduce((sum, edge) => sum + edge.count, 0);
  const received = edges.filter((edge) => edge.kind === "handoff" && edge.to === worker.id).reduce((sum, edge) => sum + edge.count, 0);
  return `@${worker.handle}: ${WORKER_STATUS_WORD[displayStatus(worker)]}, ${workerTaskTitle(model, worker)}. Hands off ${String(out)}, receives ${String(received)}.`;
}

function nodeStyle(worker: WorkerRecord, point: { x: number; y: number }, selected: boolean): Record<string, string | number> {
  const size = NODE_RADIUS * 2;
  return {
    position: "absolute",
    left: percent(point.x),
    top: percent(point.y),
    width: `${String(size)}px`,
    height: `${String(size)}px`,
    marginLeft: `${String(-NODE_RADIUS)}px`,
    marginTop: `${String(-NODE_RADIUS)}px`,
    borderRadius: "999px",
    border: `${selected ? "3px" : "2px"} solid ${hueFor(worker.hueSlot)}`,
    background: SURFACE,
    color: TEXT_1,
    fontSize: "11px",
    lineHeight: "1",
    padding: 0,
    cursor: "pointer",
    boxShadow: selected ? `0 0 0 2px ${TEXT_1}` : "none",
  };
}

function modeButtonStyle(active: boolean): Record<string, string> {
  return {
    padding: "4px 10px",
    borderRadius: "999px",
    border: `1px solid ${active ? TEXT_1 : BORDER}`,
    background: active ? SURFACE : "transparent",
    color: active ? TEXT_1 : TEXT_2,
    fontSize: "13px",
    cursor: "pointer",
  };
}

function mutedStyle(): CSSProperties {
  return { color: TEXT_2, fontSize: "13px", margin: 0 };
}

function listStyle(): CSSProperties {
  return { color: TEXT_2, fontSize: "13px", margin: 0, paddingLeft: "18px" };
}
