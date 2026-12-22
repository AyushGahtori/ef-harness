import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { LiveRegion } from "../../src/swarm/LiveRegion.js";
import { SwarmPanel } from "../../src/swarm/panel/SwarmPanel.js";
import { initialSwarmState, reduceSwarmState, type PanelTab, type SwarmState } from "../../src/swarm/store/swarmStore.js";
import { envelope, PROJECT, scriptedRun, T0 } from "./fixtures.js";

const NOW = T0 + 30_000;
const ACTIONS = { select: () => undefined, setTab: () => undefined };

/** A state with the events applied in order from seq 1, as the backfill path would apply them. */
function connectedWith(events: readonly SwarmEvent[], connection: "live" | "reconnecting" = "live"): SwarmState {
  let state = reduceSwarmState(initialSwarmState(NOW), { type: "reset", projectId: PROJECT, projectTitle: "Reef run", now: NOW });
  state = reduceSwarmState(state, {
    type: "events",
    origin: "backfill",
    items: events.map((event, index) => envelope(index + 1, event)),
  });
  return reduceSwarmState(state, { type: "sync", connection, hydrating: false });
}

function scripted(): SwarmState {
  return connectedWith(scriptedRun().map((item) => item.event));
}

function spawn(id: string, handle: string): SwarmEvent {
  return { t: "worker.spawned", at: T0, worker: { id, handle, hueSlot: 0, role: "builder", model: "model-z", threadId: null } };
}

function render(state: SwarmState, tab?: PanelTab): string {
  const ui = tab === undefined ? state.ui : { ...state.ui, activeTab: tab };
  return renderToStaticMarkup(h(SwarmPanel, { model: state.model, ui, actions: ACTIONS }));
}

function count(markup: string, pattern: RegExp): number {
  return markup.match(pattern)?.length ?? 0;
}

describe("SwarmPanel: the tab set and its ARIA pattern", () => {
  it("has the five tabs in order", () => {
    const markup = render(scripted());
    const order = ["Overview", "Board", "Members", "Graph", "Context"].map((label) => markup.indexOf(label));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("exactly one tab is selected and holds the tab stop, and the others are -1", () => {
    const markup = render(scripted());
    const tabs = markup.match(/<button[^>]*role="tab"[^>]*>/g) ?? [];
    expect(tabs).toHaveLength(5);
    expect(tabs.filter((tab) => tab.includes('aria-selected="true"'))).toHaveLength(1);
    expect(tabs.filter((tab) => tab.includes('tabindex="0"'))).toHaveLength(1);
    expect(tabs.filter((tab) => tab.includes('tabindex="-1"'))).toHaveLength(4);
  });

  it("each tab controls its panel, and each panel is labelled by its tab", () => {
    const markup = render(scripted());
    for (const tab of ["overview", "board", "members", "graph", "context"]) {
      expect(markup).toContain(`aria-controls="swarm-tabpanel-${tab}"`);
      expect(markup).toContain(`id="swarm-tabpanel-${tab}"`);
      expect(markup).toContain(`aria-labelledby="swarm-tab-${tab}"`);
    }
    expect(count(markup, /role="tabpanel"/g)).toBe(5);
  });

  it("inactive tab panels are hidden, so only the active panel is read", () => {
    const markup = render(scripted(), "board");
    expect(count(markup, /role="tabpanel"[^>]*hidden=""/g) + count(markup, /hidden=""[^>]*role="tabpanel"/g)).toBe(4);
  });
});

describe("SwarmPanel: Overview with the scripted run", () => {
  it("shows the goal, the pipeline with its current step, the running worker, threads and the team", () => {
    const markup = render(scripted(), "overview");
    expect(markup).toContain("Ship the model gateway");
    expect(markup).toContain('aria-current="step"');
    expect(markup).toContain("3 of 5 started tasks done");
    expect(markup).toContain("1 thread open");
    expect(markup).toContain("Gateway spec");
    expect(markup).toContain("Now: Read state.sql");
    expect(markup).toContain("@spec-writer, Working");
    expect(markup).toContain("Inko");
  });

  it("a worker selection shows the scope notice and filters the running list", () => {
    const state = reduceSwarmState(scripted(), { type: "select", workerId: "w-spec" });
    expect(render(state, "overview")).toContain("Showing @spec-writer");
  });

  it("an empty run shows its empty states, and the Head is curious", () => {
    const markup = render(connectedWith([]), "overview");
    expect(markup).toContain("No goal yet");
    expect(markup).toContain("No workers yet");
    expect(markup).toContain("Nothing is running right now");
    expect(markup).toContain("No instruction yet");
    expect(markup).toContain("Curious");
  });

  it("with no project open the header says so", () => {
    const markup = render(initialSwarmState(NOW));
    expect(markup).toContain("No project open");
  });

  it("every worker on a team of fourteen gets an avatar, in spawn order", () => {
    const events: SwarmEvent[] = [];
    for (let index = 0; index < 14; index += 1) events.push(spawn(`w${String(index)}`, `worker-${String(index)}`));
    const markup = render(connectedWith(events), "overview");
    expect(count(markup, /aria-label="@worker-\d+, /g)).toBe(14);
    expect(markup.indexOf("@worker-0,")).toBeLessThan(markup.indexOf("@worker-13,"));
  });
});

describe("SwarmPanel: the other tabs", () => {
  it("the board shows each post clamped to four lines, with the full text in title and a Show more control", () => {
    const markup = render(scripted(), "board");
    expect(markup).toContain('title="Write the **gateway** spec. Use `routes.ts` as the anchor."');
    expect(markup).toContain("swarm-post-clamp");
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain("Show more");
  });

  it("the members tab groups the team into buckets", () => {
    const markup = render(scripted(), "members");
    expect(markup).toContain("ACTIVE");
    expect(markup).toContain("spec-writer");
    expect(markup).not.toContain("@builder");
  });

  it("Graph shows the Hive picture with a list fallback, and Context shows the bottle and budget", () => {
    const graph = render(scripted(), "graph");
    expect(graph).toContain('aria-label="Members in the graph"');
    expect(graph).toContain('data-graph-node="w-spec"');
    const context = render(scripted(), "context");
    expect(context).toContain("Bottle");
    expect(context).toContain("Budget");
  });
});

describe("SwarmPanel: connection, long text and live announcements", () => {
  it("a reconnecting run says Reconnecting and marks the root", () => {
    const markup = render(connectedWith([], "reconnecting"));
    expect(markup).toContain("Reconnecting…");
    expect(markup).toContain('data-connection="reconnecting"');
  });

  it("very long text is clamped in CSS but kept whole, with the full text in title", () => {
    const long = "x".repeat(5_000);
    const markup = render(connectedWith([{ t: "swarm.started", at: T0, goal: { title: "G", summary: long }, phases: [] }]), "overview");
    expect(markup).toContain(`title="${long}"`);
    expect(count(markup, new RegExp(long, "g"))).toBeGreaterThanOrEqual(2);
  });

  it("the live region is polite and atomic, and announces the text it is given", () => {
    const markup = renderToStaticMarkup(h(LiveRegion, { announcement: { id: 2, text: "Worker @builder failed" } }));
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain('aria-atomic="true"');
    expect(markup).toContain('data-announcement="2"');
    expect(markup).toContain("Worker @builder failed");
  });

  it("the live region is silent when there is no announcement", () => {
    const markup = renderToStaticMarkup(h(LiveRegion, { announcement: null }));
    expect(markup).toContain('data-announcement="0"');
  });
});

describe("swarm tokens: contrast", () => {
  /** WCAG 2.x contrast ratio between two #rrggbb colours. */
  function contrast(a: string, b: string): number {
    const luminance = (hex: string): number => {
      const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
      const [r, g, bl] = channels.map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
      return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (bl ?? 0);
    };
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  }

  it("text-2 meets WCAG AA (4.5:1) on the surface, so informational text uses it", () => {
    expect(contrast("#9a9aa2", "#141416")).toBeGreaterThanOrEqual(4.5);
  });

  it("text-3 does not meet AA on the surface, so it is never used for information", () => {
    expect(contrast("#6b6b73", "#141416")).toBeLessThan(4.5);
    const css = readFileSync(new URL("../../src/swarm/swarm.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/\.swarm-muted\s*\{[^}]*var\(--text-3\)/);
  });
});
