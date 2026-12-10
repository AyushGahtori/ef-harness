import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { ContextTab } from "../../src/swarm/panel/context/ContextTab.js";
import { GRAPH_MODE_LABEL, GraphTab, linkText, nextGraphIndex } from "../../src/swarm/panel/graph/GraphTab.js";
import { SwarmPanel } from "../../src/swarm/panel/SwarmPanel.js";
import { Timeline, timelineStatus } from "../../src/swarm/panel/replay/Timeline.js";
import type { PanelActions } from "../../src/swarm/panel/types.js";
import { createSwarmStore, type SwarmUi } from "../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

const NOW = T0 + 60_000;

/** Panel actions with the replay controls left out, as a host that has not wired them would pass. */
const PLAIN: PanelActions = { select: () => undefined, setTab: () => undefined };
/** Panel actions with every replay control wired to a no-op. */
const WIRED: PanelActions = {
  select: () => undefined,
  setTab: () => undefined,
  replay: {
    start: () => undefined,
    seek: () => undefined,
    play: () => undefined,
    pause: () => undefined,
    setSpeed: () => undefined,
    goLive: () => undefined,
  },
};

const spawn = (id: string, handle: string, threadId: string | null = null): SwarmEvent => ({
  t: "worker.spawned",
  at: T0,
  worker: { id, handle, hueSlot: 0, role: "builder", model: "model-z", threadId },
});
const thread = (id: string): SwarmEvent => ({
  t: "thread.upserted",
  at: T0,
  thread: { id, title: `Thread ${id}`, phase: "build", status: "moving", description: "", done: 0, total: 6 },
});
const ask = (id: string, requestId: string, topic: string): SwarmEvent => ({ t: "context.request", at: T0, id, topic, requestId });
const deliver = (id: string, requestId: string): SwarmEvent => ({
  t: "context.deliver",
  at: T0,
  id,
  requestId,
  itemIds: ["item-1"],
  kind: "spec",
});
const waitOn = (id: string, on: string): SwarmEvent => ({ t: "waiting.on", at: T0, id, on, reason: "blocked" });
const budget = (usedUsd: number, limitUsd: number): SwarmEvent => ({ t: "budget.updated", at: T0, usedUsd, limitUsd, tokens: 1_000 });

/** A store that has backfilled the events from seq 1, the way a reopened run does. */
function storeWith(events: readonly SwarmEvent[]) {
  const store = createSwarmStore({ now: () => NOW });
  store.dispatch({ type: "reset", projectId: PROJECT, now: NOW });
  store.dispatch({ type: "events", origin: "backfill", items: events.map((event, index) => envelope(index + 1, event)) });
  return store;
}

/** Live events with explicit seqs, as they arrive after the backfill. */
function liveEvents(store: ReturnType<typeof storeWith>, events: readonly SwarmEvent[], startSeq: number): void {
  events.forEach((event, index) => {
    store.dispatch({ type: "events", origin: "live", items: [envelope(startSeq + index, event)] });
  });
}

/** The opening tags of every element named `name`, so attributes can be read without depending on their order. */
function tags(markup: string, name: string): string[] {
  return markup.match(new RegExp(`<${name}[^>]*>`, "g")) ?? [];
}

/** The node buttons of the graph, as their opening tags. */
function nodeTags(markup: string): string[] {
  return tags(markup, "button").filter((tag) => tag.includes("data-graph-node="));
}

function nodeId(tag: string): string | undefined {
  return /data-graph-node="([^"]+)"/.exec(tag)?.[1];
}

/** The opening tag of the button whose text is exactly `text`, or "" when there is no such button. */
function buttonWithText(markup: string, text: string): string {
  const end = markup.indexOf(`>${text}</button>`);
  if (end < 0) return "";
  return markup.slice(markup.lastIndexOf("<button", end), end);
}

describe("GraphTab: nodes, the roving tab stop and the list fallback", () => {
  it("renders one node button per live worker, in spawn order, each labelled with its handle", () => {
    const store = storeWith([spawn("w-a", "alpha"), spawn("w-b", "beta"), spawn("w-c", "gamma")]);
    const markup = renderToStaticMarkup(h(GraphTab, { model: store.getState().model, selectedWorkerId: null, actions: PLAIN }));
    expect(nodeTags(markup)).toHaveLength(3);
    expect(markup.indexOf('aria-label="@alpha, ')).toBeLessThan(markup.indexOf('aria-label="@beta, '));
    expect(markup.indexOf('aria-label="@beta, ')).toBeLessThan(markup.indexOf('aria-label="@gamma, '));
  });

  it("with nothing selected, the first node holds the tab stop; with a selection, that node does", () => {
    const store = storeWith([spawn("w-a", "alpha"), spawn("w-b", "beta"), spawn("w-c", "gamma")]);
    const model = store.getState().model;

    const none = renderToStaticMarkup(h(GraphTab, { model, selectedWorkerId: null, actions: PLAIN }));
    const noneStops = nodeTags(none).filter((tag) => tag.includes('tabindex="0"')).map(nodeId);
    expect(noneStops).toEqual(["w-a"]);

    const picked = renderToStaticMarkup(h(GraphTab, { model, selectedWorkerId: "w-b", actions: PLAIN }));
    const pickedStops = nodeTags(picked).filter((tag) => tag.includes('tabindex="0"')).map(nodeId);
    expect(pickedStops).toEqual(["w-b"]);
  });

  it("the selected node reports aria-pressed, and the others do not", () => {
    const store = storeWith([spawn("w-a", "alpha"), spawn("w-b", "beta")]);
    const markup = renderToStaticMarkup(h(GraphTab, { model: store.getState().model, selectedWorkerId: "w-b", actions: PLAIN }));
    const pressed = Object.fromEntries(nodeTags(markup).map((tag) => [nodeId(tag), tag.includes('aria-pressed="true"')]));
    expect(pressed).toEqual({ "w-a": false, "w-b": true });
  });

  it("the picture is hidden from assistive technology, and the list names every member", () => {
    const store = storeWith([spawn("w-a", "alpha"), spawn("w-b", "beta")]);
    const markup = renderToStaticMarkup(h(GraphTab, { model: store.getState().model, selectedWorkerId: null, actions: PLAIN }));
    const svg = tags(markup, "svg");
    expect(svg.length).toBeGreaterThan(0);
    for (const tag of svg) expect(tag).toContain('aria-hidden="true"');
    expect(markup).toContain('aria-label="Members in the graph"');
    expect(markup).toContain("@alpha");
    expect(markup).toContain("@beta");
  });

  it("a team of sixty, in ten threads, gets sixty nodes", () => {
    const events: SwarmEvent[] = Array.from({ length: 10 }, (_, index) => thread(`t${String(index)}`));
    for (let index = 0; index < 60; index += 1) {
      events.push(spawn(`w${String(index)}`, `worker-${String(index)}`, `t${String(index % 10)}`));
    }
    const store = storeWith(events);
    const markup = renderToStaticMarkup(h(GraphTab, { model: store.getState().model, selectedWorkerId: null, actions: PLAIN }));
    expect(nodeTags(markup)).toHaveLength(60);
  });

  it("the empty run has no nodes and no crash", () => {
    const markup = renderToStaticMarkup(h(GraphTab, { model: storeWith([]).getState().model, selectedWorkerId: null, actions: PLAIN }));
    expect(nodeTags(markup)).toHaveLength(0);
  });
});

describe("GraphTab: Hive and Mentions in words", () => {
  it("Hive lists a hand-off as who gave context to whom, and how often", () => {
    const store = storeWith([spawn("a", "alpha"), spawn("b", "beta"), ask("b", "r1", "gateway spec"), deliver("a", "r1")]);
    const markup = renderToStaticMarkup(h(GraphTab, { model: store.getState().model, selectedWorkerId: null, actions: PLAIN }));
    expect(markup).toContain("@alpha hands context to @beta, 1 time");
  });

  it("Mentions shows who waits on whom, and leaves out the hand-offs' own wording", () => {
    const store = storeWith([spawn("a", "alpha"), spawn("b", "beta"), waitOn("a", "b")]);
    const markup = renderToStaticMarkup(
      h(GraphTab, { model: store.getState().model, selectedWorkerId: null, actions: PLAIN, initialMode: "mentions" }),
    );
    expect(markup).toContain("@alpha waits on @beta");
    expect(markup).toContain(GRAPH_MODE_LABEL.mentions);
  });

  it("a link sentence names both ends by handle, and pluralises the count", () => {
    const handles = new Map([
      ["a", "alpha"],
      ["b", "beta"],
    ]);
    expect(linkText({ kind: "waiting", from: "a", to: "b", count: 1 }, handles)).toBe("@alpha waits on @beta");
    expect(linkText({ kind: "handoff", from: "a", to: "b", count: 1 }, handles)).toBe("@alpha hands context to @beta, 1 time");
    expect(linkText({ kind: "handoff", from: "a", to: "b", count: 2 }, handles)).toBe("@alpha hands context to @beta, 2 times");
  });
});

describe("nextGraphIndex: the arrow keys move between nodes", () => {
  it("arrows step one node, and clamp at either end", () => {
    expect(nextGraphIndex(0, "ArrowRight", 3)).toBe(1);
    expect(nextGraphIndex(0, "ArrowDown", 3)).toBe(1);
    expect(nextGraphIndex(2, "ArrowRight", 3)).toBe(2);
    expect(nextGraphIndex(2, "ArrowLeft", 3)).toBe(1);
    expect(nextGraphIndex(2, "ArrowUp", 3)).toBe(1);
    expect(nextGraphIndex(0, "ArrowLeft", 3)).toBe(0);
  });

  it("Home and End go to the first and last node", () => {
    expect(nextGraphIndex(1, "Home", 5)).toBe(0);
    expect(nextGraphIndex(1, "End", 5)).toBe(4);
  });

  it("other keys do nothing, and an empty graph has nowhere to go", () => {
    expect(nextGraphIndex(1, "a", 5)).toBeNull();
    expect(nextGraphIndex(1, "Enter", 5)).toBeNull();
    expect(nextGraphIndex(0, "ArrowRight", 0)).toBeNull();
  });
});

describe("ContextTab: topics, who asked, and the budget", () => {
  it("lists each topic as needed while open, and as delivered once a hand-off answers it, with who asked", () => {
    const store = storeWith([
      spawn("a", "alpha"),
      spawn("b", "beta"),
      ask("b", "r1", "gateway spec"),
      ask("b", "r2", "auth"),
      deliver("a", "r2"),
    ]);
    const markup = renderToStaticMarkup(h(ContextTab, { model: store.getState().model, now: NOW }));
    expect(markup).toContain("Need: gateway spec");
    expect(markup).toContain("Open");
    expect(markup).toContain(">auth<");
    expect(markup).not.toContain("Need: auth");
    expect(markup).toContain("Delivered");
    expect(markup).toContain("beta");
  });

  it("the warning words appear at 80% and at 100%, and not under 80%", () => {
    const at80 = renderToStaticMarkup(h(ContextTab, { model: storeWith([budget(8, 10)]).getState().model, now: NOW }));
    expect(at80).toContain("Warning: 80% of budget used");
    const at100 = renderToStaticMarkup(h(ContextTab, { model: storeWith([budget(10, 10)]).getState().model, now: NOW }));
    expect(at100).toContain("Budget reached: 100% or more used");
    const under = renderToStaticMarkup(h(ContextTab, { model: storeWith([budget(7.9, 10)]).getState().model, now: NOW }));
    expect(under).toContain("Within budget: 79% used");
    expect(under).not.toContain("Warning:");
  });

  it("a budget with no limit says so, and reports the spend without a cap", () => {
    const markup = renderToStaticMarkup(h(ContextTab, { model: storeWith([budget(500, 0)]).getState().model, now: NOW }));
    expect(markup).toContain("No limit set");
    expect(markup).toContain("Spent $500.00 (no limit set). 1000 tokens.");
  });

  it("with no budget event yet, the budget says nothing has been reported", () => {
    const markup = renderToStaticMarkup(h(ContextTab, { model: storeWith([]).getState().model, now: NOW }));
    expect(markup).toContain("No usage reported yet.");
  });

  it("the sparkline draws the budget samples as a line", () => {
    const two = renderToStaticMarkup(
      h(ContextTab, { model: storeWith([budget(1, 10), budget(2, 10)]).getState().model, now: NOW }),
    );
    expect(two).toContain("<polyline");
  });
});

describe("Timeline: the scrubber", () => {
  it("says what the view is showing, in words", () => {
    const empty = storeWith([]).getState().ui;
    expect(timelineStatus(empty)).toBe("No events yet. Replay starts once the run has events.");

    const live = storeWith([spawn("a", "alpha")]).getState().ui;
    expect(timelineStatus(live)).toBe("Live, event 1");

    const store = storeWith([spawn("a", "alpha"), spawn("b", "beta"), spawn("c", "gamma")]);
    store.dispatch({ type: "replaySeek", seq: 2 });
    liveEvents(store, [spawn("d", "delta"), spawn("e", "epsilon")], 4);
    const replaying = timelineStatus(store.getState().ui);
    expect(replaying).toContain("Replay at event 2 of 5,");
    expect(replaying).toContain("2 new held until Go live");
  });

  it("with no replay actions wired, every control is disabled", () => {
    const ui = storeWith([spawn("a", "alpha")]).getState().ui;
    const markup = renderToStaticMarkup(h(Timeline, { ui, actions: PLAIN }));
    expect(tags(markup, "button").find((tag) => tag.includes('aria-label="Play replay"'))).toContain("disabled");
    expect(tags(markup, "input").find((tag) => tag.includes('aria-label="Replay position"'))).toContain("disabled");
    for (const tag of tags(markup, "button").filter((item) => item.includes('aria-pressed='))) {
      expect(tag).toContain("disabled");
    }
  });

  it("with replay actions wired and events to show, the play control is enabled", () => {
    const ui = storeWith([spawn("a", "alpha")]).getState().ui;
    const markup = renderToStaticMarkup(h(Timeline, { ui, actions: WIRED }));
    expect(tags(markup, "button").find((tag) => tag.includes('aria-label="Play replay"'))).not.toContain("disabled");
  });

  it("the empty run has nothing to play, so the control is disabled even when wired", () => {
    const ui = storeWith([]).getState().ui;
    const markup = renderToStaticMarkup(h(Timeline, { ui, actions: WIRED }));
    expect(tags(markup, "button").find((tag) => tag.includes('aria-label="Play replay"'))).toContain("disabled");
  });

  it("Go live says how many held events it will release, and is only enabled while replaying", () => {
    const live = renderToStaticMarkup(h(Timeline, { ui: storeWith([spawn("a", "alpha")]).getState().ui, actions: WIRED }));
    expect(buttonWithText(live, "Go live")).toContain("disabled");

    const store = storeWith([spawn("a", "alpha"), spawn("b", "beta"), spawn("c", "gamma")]);
    store.dispatch({ type: "replaySeek", seq: 1 });
    liveEvents(store, [spawn("d", "delta")], 4);
    const replaying = renderToStaticMarkup(h(Timeline, { ui: store.getState().ui, actions: WIRED }));
    expect(buttonWithText(replaying, "Go live (1)")).not.toContain("disabled");
  });
});

describe("SwarmPanel while replaying", () => {
  it("the header reads Paused during a replay, and Live when the view follows the run", () => {
    const store = storeWith([spawn("a", "alpha"), spawn("b", "beta"), spawn("c", "gamma")]);
    const live = renderToStaticMarkup(h(SwarmPanel, { model: store.getState().model, ui: store.getState().ui, actions: WIRED }));
    expect(live).not.toContain("Paused");

    store.dispatch({ type: "replaySeek", seq: 1 });
    const replaying = renderToStaticMarkup(h(SwarmPanel, { model: store.getState().model, ui: store.getState().ui, actions: WIRED }));
    expect(replaying).toContain("Paused");
  });

  it("the panels show the replayed state: the graph has the workers spawned by that point, and live again after Go live", () => {
    const events = Array.from({ length: 10 }, (_, index) => spawn(`w${String(index)}`, `worker-${String(index)}`));
    const store = storeWith(events);
    const graphTab = (ui: SwarmUi) =>
      renderToStaticMarkup(h(SwarmPanel, { model: store.getState().model, ui: { ...ui, activeTab: "graph" as const }, actions: WIRED }));

    expect(nodeTags(graphTab(store.getState().ui))).toHaveLength(10);

    store.dispatch({ type: "replaySeek", seq: 3 });
    expect(nodeTags(graphTab(store.getState().ui))).toHaveLength(3);

    store.dispatch({ type: "goLive" });
    expect(nodeTags(graphTab(store.getState().ui))).toHaveLength(10);
  });

  it("the scrubber is disabled on the panel when the host has not wired replay", () => {
    const store = storeWith([spawn("a", "alpha")]);
    const markup = renderToStaticMarkup(h(SwarmPanel, { model: store.getState().model, ui: store.getState().ui, actions: PLAIN }));
    expect(tags(markup, "button").find((tag) => tag.includes('aria-label="Play replay"'))).toContain("disabled");
  });
});
