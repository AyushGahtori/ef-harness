import { createElement as h, type ReactNode } from "react";
import type { SwarmModel } from "../store/model.js";
import { liveWorkers, taskTotals } from "../store/selectors.js";
import type { ConnectionState, PanelTab, SwarmUi } from "../store/swarmStore.js";
import { PANEL_TABS } from "../store/swarmStore.js";
import { BoardTab } from "./board/BoardTab.js";
import { StatusDot } from "./common/StatusDot.js";
import { ContextTab } from "./context/ContextTab.js";
import { GraphTab } from "./graph/GraphTab.js";
import { MembersTab } from "./members/MembersTab.js";
import { OverviewTab } from "./overview/OverviewTab.js";
import { Timeline } from "./replay/Timeline.js";
import type { PanelActions } from "./types.js";

export const TAB_LABEL: Readonly<Record<PanelTab, string>> = {
  overview: "Overview",
  board: "Board",
  members: "Members",
  graph: "Graph",
  context: "Context",
};

/** Counts shown in grey next to a tab label. Graph and Context have none yet. */
export function tabCount(tab: PanelTab, model: SwarmModel): number | null {
  if (tab === "board") return model.board.length;
  if (tab === "members") return liveWorkers(model).length;
  return null;
}

export function tabElementId(tab: PanelTab): string {
  return `swarm-tab-${tab}`;
}

export function tabPanelId(tab: PanelTab): string {
  return `swarm-tabpanel-${tab}`;
}

/** The "Live" pill: green when live, grey "Reconnecting…" or "Paused" otherwise (spec §4). */
export function connectionView(connection: ConnectionState): { tone: "green" | "grey"; word: string } {
  switch (connection) {
    case "live":
      return { tone: "green", word: "Live" };
    case "reconnecting":
      return { tone: "grey", word: "Reconnecting…" };
    case "paused":
      return { tone: "grey", word: "Paused" };
  }
}

/** The pill during a replay: it says whether the past is playing or held still, and never claims to be live. */
export function replayView(playing: boolean): { tone: "grey"; word: string } {
  return { tone: "grey", word: playing ? "Replaying" : "Paused replay" };
}

/**
 * The next tab index for a key, or null when the key is not a tab key. Arrow keys wrap, Home and End jump.
 * This is the ARIA tabs keyboard pattern: only the active tab sits in the tab order.
 */
export function nextTabIndex(current: number, key: string, count: number): number | null {
  if (count <= 0) return null;
  switch (key) {
    case "ArrowRight":
      return (current + 1) % count;
    case "ArrowLeft":
      return (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

export interface SwarmPanelProps {
  readonly model: SwarmModel;
  readonly ui: SwarmUi;
  readonly actions: PanelActions;
  readonly onToggleCollapse?: () => void;
  readonly collapseControlsId?: string;
}

export function SwarmPanel(props: SwarmPanelProps) {
  const { model, ui, actions } = props;
  // While replaying, the pill says so in grey: the view shows the past, not the live run.
  const pill = ui.replay !== null ? replayView(ui.replay.playing) : connectionView(ui.connection);
  const title = ui.projectTitle ?? (ui.projectId === null ? "No project open" : "Project");
  const totals = taskTotals(model);
  return h(
    "div",
    { className: "swarm-panel-inner", "data-connection": ui.connection },
    h(
      "header",
      { className: "swarm-header" },
      h(
        "div",
        { className: "swarm-title-row" },
        h("h2", { className: "swarm-project", title }, title),
        h("span", { className: "swarm-live-pill" }, h(StatusDot, { tone: pill.tone, word: pill.word })),
        props.onToggleCollapse === undefined
          ? null
          : h(
              "button",
              {
                type: "button",
                className: "swarm-collapse",
                "aria-label": "Collapse swarm panel",
                "aria-expanded": "true",
                "aria-controls": props.collapseControlsId,
                onClick: props.onToggleCollapse,
              },
              "◧",
            ),
      ),
      h("p", { className: "swarm-muted swarm-summary" }, totals.total === 0 ? "No tasks started yet" : `${String(totals.done)} of ${String(totals.total)} started tasks done`),
    ),
    h(Tabs, { model, active: ui.activeTab, onSelect: actions.setTab }),
    ...PANEL_TABS.map((tab) =>
      h(
        "div",
        {
          key: tab,
          role: "tabpanel",
          id: tabPanelId(tab),
          "aria-labelledby": tabElementId(tab),
          tabIndex: 0,
          className: "swarm-tabpanel",
          hidden: tab === ui.activeTab ? undefined : true,
        },
        tab === ui.activeTab ? renderTab(tab, props) : null,
      ),
    ),
    // The scrubber sits at the foot, so what is happening now comes first.
    h(Timeline, { ui, actions }),
  );
}

function renderTab(tab: PanelTab, props: SwarmPanelProps): ReactNode {
  const panelProps = { model: props.model, ui: props.ui, actions: props.actions };
  switch (tab) {
    case "overview":
      return h(OverviewTab, panelProps);
    case "board":
      return h(BoardTab, panelProps);
    case "members":
      return h(MembersTab, panelProps);
    case "graph":
      return h(GraphTab, { model: props.model, selectedWorkerId: props.ui.selectedWorkerId, actions: props.actions });
    case "context":
      return h(ContextTab, { model: props.model, now: props.ui.now });
  }
}

function Tabs(props: { readonly model: SwarmModel; readonly active: PanelTab; readonly onSelect: (tab: PanelTab) => void }) {
  return h(
    "div",
    { className: "swarm-tabs", role: "tablist", "aria-label": "Swarm sections" },
    ...PANEL_TABS.map((tab, index) => {
      const count = tabCount(tab, props.model);
      const selected = tab === props.active;
      return h(
        "button",
        {
          key: tab,
          type: "button",
          role: "tab",
          id: tabElementId(tab),
          className: "swarm-tab",
          "aria-selected": selected ? "true" : "false",
          "aria-controls": tabPanelId(tab),
          tabIndex: selected ? 0 : -1,
          "data-testid": `ef-reef-tab-${tab}`,
          "data-active": selected ? "true" : undefined,
          onClick: () => {
            props.onSelect(tab);
          },
          onKeyDown: (event: { key: string; preventDefault(): void; currentTarget: HTMLElement }) => {
            const next = nextTabIndex(index, event.key, PANEL_TABS.length);
            if (next === null) return;
            event.preventDefault();
            const nextTab = PANEL_TABS[next];
            if (nextTab === undefined) return;
            props.onSelect(nextTab);
            const sibling = event.currentTarget.parentElement?.children.item(next);
            if (sibling instanceof HTMLElement) sibling.focus();
          },
        },
        TAB_LABEL[tab],
        count === null ? null : h("span", { className: "swarm-tab-count" }, ` ${String(count)}`),
      );
    }),
  );
}
