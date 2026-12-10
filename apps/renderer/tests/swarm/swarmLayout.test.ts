import { describe, expect, it } from "vitest";
import {
  clampPanelWidth,
  DRAWER_BREAKPOINT_PX,
  PANEL_DEFAULT_WIDTH_PX,
  PANEL_MAX_WIDTH_PX,
  PANEL_MIN_WIDTH_PX,
  resizeWidthForKey,
} from "../../src/swarm/SwarmView.js";
import { connectionView, nextTabIndex } from "../../src/swarm/panel/SwarmPanel.js";

describe("swarm layout: the panel width", () => {
  it("is 380 px by default and resizable between 320 and 560 px", () => {
    expect(PANEL_DEFAULT_WIDTH_PX).toBe(380);
    expect(PANEL_MIN_WIDTH_PX).toBe(320);
    expect(PANEL_MAX_WIDTH_PX).toBe(560);
  });

  it("clamps a dragged width into the range and rounds it to whole pixels", () => {
    expect(clampPanelWidth(100)).toBe(320);
    expect(clampPanelWidth(900)).toBe(560);
    expect(clampPanelWidth(400.4)).toBe(400);
    expect(clampPanelWidth(400.6)).toBe(401);
    expect(clampPanelWidth(320)).toBe(320);
    expect(clampPanelWidth(560)).toBe(560);
  });

  it("a width that is not a finite number falls back to the default", () => {
    expect(clampPanelWidth(Number.NaN)).toBe(380);
    expect(clampPanelWidth(Number.POSITIVE_INFINITY)).toBe(380);
  });

  it("the drawer breakpoint is 900 px", () => {
    expect(DRAWER_BREAKPOINT_PX).toBe(900);
  });
});

describe("swarm layout: the resizer keyboard handle", () => {
  it("arrows step the width by 16 px in the direction of the panel edge", () => {
    expect(resizeWidthForKey(380, "ArrowLeft")).toBe(396);
    expect(resizeWidthForKey(380, "ArrowRight")).toBe(364);
  });

  it("arrows stop at the limits and never leave the range", () => {
    expect(resizeWidthForKey(560, "ArrowLeft")).toBe(560);
    expect(resizeWidthForKey(320, "ArrowRight")).toBe(320);
  });

  it("Home and End jump to the minimum and the maximum", () => {
    expect(resizeWidthForKey(400, "Home")).toBe(320);
    expect(resizeWidthForKey(400, "End")).toBe(560);
  });

  it("any other key is not a resize key", () => {
    expect(resizeWidthForKey(380, "a")).toBeNull();
    expect(resizeWidthForKey(380, "Enter")).toBeNull();
  });
});

describe("swarm panel: the tab keyboard pattern", () => {
  it("arrow keys move between tabs and wrap at both ends", () => {
    expect(nextTabIndex(0, "ArrowRight", 5)).toBe(1);
    expect(nextTabIndex(4, "ArrowRight", 5)).toBe(0);
    expect(nextTabIndex(0, "ArrowLeft", 5)).toBe(4);
    expect(nextTabIndex(3, "ArrowLeft", 5)).toBe(2);
  });

  it("Home and End go to the first and last tab", () => {
    expect(nextTabIndex(2, "Home", 5)).toBe(0);
    expect(nextTabIndex(2, "End", 5)).toBe(4);
  });

  it("a key that is not a tab key, or no tabs at all, returns null", () => {
    expect(nextTabIndex(0, "Enter", 5)).toBeNull();
    expect(nextTabIndex(0, "ArrowRight", 0)).toBeNull();
  });
});

describe("swarm panel: the connection pill", () => {
  it("live is green and says Live", () => {
    expect(connectionView("live")).toEqual({ tone: "green", word: "Live" });
  });

  it("reconnecting and paused are grey and say what is happening", () => {
    expect(connectionView("reconnecting")).toEqual({ tone: "grey", word: "Reconnecting…" });
    expect(connectionView("paused")).toEqual({ tone: "grey", word: "Paused" });
  });
});
