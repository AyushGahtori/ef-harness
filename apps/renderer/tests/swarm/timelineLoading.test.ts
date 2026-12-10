import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Timeline, timelineLoading } from "../../src/swarm/panel/replay/Timeline.js";
import type { PanelActions } from "../../src/swarm/panel/types.js";
import { createSwarmStore, type SwarmUi } from "../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, T0 } from "./fixtures.js";

const ACTIONS: PanelActions = { select: () => undefined, setTab: () => undefined };

/** A store with a few live events, and its ui with the given replay state. */
function uiWithReplay(loadSeq: number | null): SwarmUi {
  const store = createSwarmStore({ now: () => T0 });
  store.dispatch({ type: "reset", projectId: PROJECT, projectTitle: "t", now: T0 });
  store.dispatch({
    type: "events",
    origin: "live",
    items: [1, 2, 3].map((seq) => envelope(seq, { t: "swarm.started", at: T0, goal: { title: "g", summary: "s" }, phases: [] } as never, PROJECT)),
  });
  const ui = store.getState().ui;
  return {
    ...ui,
    replay: { seq: 1, clock: T0, playing: false, lastTick: null, buffered: 0, loadSeq, resumePlay: false, older: null },
  };
}

describe("replay timeline: the loading state", () => {
  it("says it is loading older events while a load is pending", () => {
    const ui = uiWithReplay(500);
    expect(timelineLoading(ui)).toBe("Loading older events…");
    const markup = renderToStaticMarkup(h(Timeline, { ui, actions: ACTIONS }));
    expect(markup).toContain("Loading older events");
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
  });

  it("is silent, with the polite region still present, when nothing is loading", () => {
    const ui = uiWithReplay(null);
    expect(timelineLoading(ui)).toBe("");
    const markup = renderToStaticMarkup(h(Timeline, { ui, actions: ACTIONS }));
    expect(markup).not.toContain("Loading older events");
    expect(markup).toContain('aria-live="polite"');
  });

  it("is silent in live mode", () => {
    const store = createSwarmStore({ now: () => T0 });
    expect(timelineLoading(store.getState().ui)).toBe("");
  });
});
