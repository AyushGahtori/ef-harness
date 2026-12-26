// covers: EF Center plan Phase 6 — with nothing known, no tab shows a guess, a zero or a green "all good"
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardShell } from "../../src/dashboard/DashboardShell.js";
import { DASHBOARD_GROUPS } from "../../src/dashboard/groups.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";
import type { CenterTabId } from "../../src/shell/types.js";

const tabs: CenterTabId[] = [...DASHBOARD_GROUPS.flatMap((group) => group.pages.flatMap((page) => [page.id, ...(page.also ?? [])])), "projects"];

/** The page's words and styling for one tab of an empty project. */
function page(activeTab: CenterTabId): string {
  const view = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot() }).view();
  return renderToStaticMarkup(
    createElement(DashboardShell, {
      activeTab,
      view,
      projects: [],
      canvasStatus: "connected",
      latestCanvasReply: null,
      onSelectTab: () => {},
      onCommand: () => {},
      onDispatchCanvasRpc: () => {},
      onSendPointToFix: () => false,
      activity: new ActivityStore(),
    }),
  );
}

describe.each(tabs.filter((tab) => tab !== "canvas"))("an empty project on the %s tab", (tab) => {
  it("shows no money, percentage or success claim", () => {
    const html = page(tab);
    const words = html.replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ");
    expect(words).not.toMatch(/\$\s?\d/);
    expect(words).not.toMatch(/\b\d+(\.\d+)?\s?%/);
    expect(words).not.toMatch(/\b(Passed|Healthy|Ready to ship|All good|Verified|Complete)\b/);
    expect(html).not.toMatch(/ef-pill-badge emerald|glow-emerald|data-tone="green"/);
  });
});

describe("the Result group", () => {
  it("opens on the finished app's own card, under a plain name", () => {
    expect(DASHBOARD_GROUPS.find((group) => group.id === "result")?.pages[0]).toEqual({ id: "ship", label: "Your app" });
  });
});
