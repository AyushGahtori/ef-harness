import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ReefViewSwitcher } from "../../src/swarm/ReefViewSwitcher.js";
import { SwarmView } from "../../src/swarm/SwarmView.js";
import { ReefViewStore, reefViewStorageKey, type ReefViewId, type ReefViewStorage } from "../../src/swarm/reefViews.js";
import { createSwarmStore } from "../../src/swarm/store/swarmStore.js";
import { PROJECT, T0 } from "./fixtures.js";

function memory(initial: Record<string, string> = {}): ReefViewStorage {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

interface TabRow {
  readonly view: string;
  readonly label: string;
  readonly role: string | null;
  readonly selected: string | null;
  readonly tabIndex: string | null;
}

/** The switcher's tabs as the static markup shows them: one row per `<button>`, with the attributes a user agent reads. */
function tabRows(markup: string): TabRow[] {
  const rows: TabRow[] = [];
  for (const match of markup.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)) {
    const attrs = match[1] ?? "";
    const view = /data-reef-view-tab="([^"]+)"/.exec(attrs)?.[1];
    if (view === undefined) continue;
    rows.push({
      view,
      label: match[2] ?? "",
      role: /role="([^"]+)"/.exec(attrs)?.[1] ?? null,
      selected: /aria-selected="([^"]+)"/.exec(attrs)?.[1] ?? null,
      tabIndex: /tabindex="(-?\d+)"/.exec(attrs)?.[1] ?? null,
    });
  }
  return rows;
}

function switcherMarkup(views: ReefViewStore): string {
  return renderToStaticMarkup(h(ReefViewSwitcher, { views }));
}

function panelMarkup(view: ReefViewId, storage: ReefViewStorage | null = null): string {
  const store = createSwarmStore({ now: () => T0 });
  const views = new ReefViewStore(storage);
  views.setProject(PROJECT);
  views.select(view);
  return renderToStaticMarkup(h(SwarmView, { store, views }));
}

describe("ReefViewSwitcher: the tablist markup", () => {
  it("renders a labelled tablist with the four views in order", () => {
    const markup = switcherMarkup(new ReefViewStore(null));
    expect(markup).toContain('role="tablist"');
    expect(markup).toContain('aria-label="Reef views"');
    expect(tabRows(markup).map((row) => [row.view, row.label, row.role])).toEqual([
      ["reef", "Reef", "tab"],
      ["swarm", "Swarm", "tab"],
      ["office", "Office", "tab"],
      ["board", "Board", "tab"],
    ]);
  });

  it("marks only the selected view aria-selected and in the tab order (roving tabindex)", () => {
    const views = new ReefViewStore(null);
    views.select("office");
    const rows = tabRows(switcherMarkup(views));
    expect(rows.map((row) => [row.view, row.selected, row.tabIndex])).toEqual([
      ["reef", "false", "-1"],
      ["swarm", "false", "-1"],
      ["office", "true", "0"],
      ["board", "false", "-1"],
    ]);
  });

  it("shows the view remembered for the project, not the default", () => {
    const storage = memory({ [reefViewStorageKey("proj-remembered")]: "board" });
    const views = new ReefViewStore(storage);
    views.setProject("proj-remembered");
    const selected = tabRows(switcherMarkup(views)).find((row) => row.selected === "true");
    expect(selected?.view).toBe("board");
  });
});

describe("SwarmView: the views and the pause on hide", () => {
  it("mounts the Reef stage only in the Reef view", () => {
    const markup = panelMarkup("reef");
    expect(markup).toContain('data-reef-view="reef"');
    expect(markup).toContain("reef-root");
  });

  it.each(["swarm", "office", "board"] as const)("leaves the Reef stage (and its ticker) unmounted in the %s view", (view) => {
    const markup = panelMarkup(view);
    expect(markup).toContain(`data-reef-view="${view}"`);
    expect(markup).not.toContain("reef-root");
    expect(markup).not.toContain("reef-stage");
  });

  it("renders the switcher above the panel in every view", () => {
    for (const view of ["reef", "swarm", "office", "board"] as const) {
      const rows = tabRows(panelMarkup(view));
      expect(rows.map((row) => row.view)).toEqual(["reef", "swarm", "office", "board"]);
      expect(rows.find((row) => row.selected === "true")?.view).toBe(view);
    }
  });

  it("sizes the side panel by its width in the Reef view and leaves it to the CSS in the Swarm view", () => {
    const reef = panelMarkup("reef");
    const swarm = panelMarkup("swarm");
    expect(reef).toMatch(/id="swarm-panel-wrap"[^>]*style="width:380px"/);
    expect(swarm).not.toMatch(/id="swarm-panel-wrap"[^>]*style="width/);
  });

  it("keeps the selection the store was given after a fresh render (persistence reaches the view)", () => {
    const storage = memory();
    const first = new ReefViewStore(storage);
    first.setProject(PROJECT);
    first.select("swarm");
    const second = new ReefViewStore(storage);
    second.setProject(PROJECT);
    const markup = renderToStaticMarkup(h(SwarmView, { store: createSwarmStore({ now: () => T0 }), views: second }));
    expect(markup).toContain('data-reef-view="swarm"');
  });
});
