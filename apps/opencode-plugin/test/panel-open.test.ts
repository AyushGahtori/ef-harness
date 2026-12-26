import { describe, expect, it } from "vitest";
import { focusOrOpenPanel, openConnect, panelRequestTargetsWindow, type PanelLayout, type PanelStateLike } from "../src/gui/panel-open.js";

/**
 * `focusOrOpenPanel` decides whether `/reef` adds the panel's tab or focuses the one already open. The layout is a named
 * double that records its calls in order, so the test can see that the state is read before the open.
 */

interface LayoutCall {
  readonly call: "state" | "open";
  readonly key: string;
  readonly session: string;
  readonly tab?: "select";
}

function LayoutDouble(state: PanelStateLike): { layout: PanelLayout<string>; calls: LayoutCall[] } {
  const calls: LayoutCall[] = [];
  const layout: PanelLayout<string> = {
    state(key, session) {
      calls.push({ call: "state", key, session });
      return state;
    },
    open(key, session, options) {
      calls.push({ call: "open", key, session, tab: options.tab });
    },
  };
  return { layout, calls };
}

const KEY = "ef-harness:swarm";

describe("focusOrOpenPanel: the Reef panel in a session's side strip", () => {
  it("adds the panel's tab when the panel is closed, and reports it as opened", () => {
    const { layout, calls } = LayoutDouble("closed");
    expect(focusOrOpenPanel(layout, KEY, "session-1")).toBe("opened");
    expect(calls).toEqual([
      { call: "state", key: KEY, session: "session-1" },
      { call: "open", key: KEY, session: "session-1", tab: "select" },
    ]);
  });

  it.each(["open", "active", "visible"] as const)(
    "selects the existing tab when the panel is already %s, and reports it as focused",
    (state) => {
      const { layout, calls } = LayoutDouble(state);
      expect(focusOrOpenPanel(layout, KEY, "session-1")).toBe("focused");
      // The window still selects the tab (the focus); the key is the same one, so no second tab is added.
      expect(calls.filter((call) => call.call === "open")).toEqual([{ call: "open", key: KEY, session: "session-1", tab: "select" }]);
    },
  );

  it("reads the state before it opens, so the decision is made on what was open", () => {
    const { layout, calls } = LayoutDouble("open");
    focusOrOpenPanel(layout, KEY, "session-1");
    expect(calls.map((call) => call.call)).toEqual(["state", "open"]);
  });

  it("passes the session and key through unchanged, so two sessions keep their own Reef", () => {
    const { layout, calls } = LayoutDouble("closed");
    focusOrOpenPanel(layout, KEY, "session-2");
    expect(calls.every((call) => call.session === "session-2" && call.key === KEY)).toBe(true);
  });
});

describe("panelRequestTargetsWindow: which window shows a panel request", () => {
  const DIR = "C:/projects/kitchen-app";

  it("a /reef request goes to the window that shows the asking session, and no other", () => {
    const request = { directory: DIR, sessionID: "S1" };
    expect(panelRequestTargetsWindow(request, { sessionID: "S1", directory: DIR })).toBe(true);
    expect(panelRequestTargetsWindow(request, { sessionID: "S2", directory: DIR })).toBe(false);
  });

  it("a window with no session shows nothing, and a window in another folder ignores the request", () => {
    expect(panelRequestTargetsWindow({ directory: DIR, sessionID: "S1" }, { sessionID: null, directory: DIR })).toBe(false);
    expect(panelRequestTargetsWindow({ directory: DIR, sessionID: "S1" }, { sessionID: "S1", directory: "C:/other" })).toBe(false);
  });

  it("a request with no session (the broadcast /office, /board) reaches every window showing the folder", () => {
    const request = { directory: DIR, sessionID: null };
    expect(panelRequestTargetsWindow(request, { sessionID: "S1", directory: DIR })).toBe(true);
    expect(panelRequestTargetsWindow(request, { sessionID: "S2", directory: DIR })).toBe(true);
    expect(panelRequestTargetsWindow(request, { sessionID: "S3", directory: "C:/other" })).toBe(false);
  });

  it("with no directory on the request, the session alone decides (the menu items)", () => {
    expect(panelRequestTargetsWindow({ directory: null, sessionID: null }, { sessionID: "S1", directory: DIR })).toBe(true);
    expect(panelRequestTargetsWindow({ directory: null, sessionID: null }, { sessionID: null, directory: null })).toBe(false);
  });
});

describe("openConnect: where \"Connect a model\" leads", () => {
  it("opens the connections page, and the settings only when no panel can open", () => {
    const opened: string[] = [];
    openConnect((panel) => (opened.push(panel), true), () => opened.push("settings"));
    openConnect(() => false, () => opened.push("settings"));
    expect(opened).toEqual(["connections", "settings"]);
  });
});
