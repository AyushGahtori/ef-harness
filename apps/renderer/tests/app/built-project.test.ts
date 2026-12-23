// covers: AREA-CENTER — a finished project is not offered a first build again
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DashboardShell } from "../../src/dashboard/DashboardShell.js";
import { CONTROLS } from "../../src/shell/controls.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore, type DaemonSnapshot } from "../../src/shell/daemon-store.js";
import type { CenterTabId } from "../../src/shell/types.js";

const finished = {
  projectInfo: { projectId: "p", title: "Standup", phase: "complete" },
  planPreview: { available: true, approved: true, waitingForExplicitStart: false, message: "Start build", taskCount: 3 },
} as unknown as Partial<DaemonSnapshot>;

function words(activeTab: CenterTabId): string {
  const view = new DaemonStore({ clock: new ManualClock(), initial: { ...createDaemonSnapshot(), ...finished } }).view();
  return renderToStaticMarkup(
    createElement(DashboardShell, {
      activeTab, view, projects: [], canvasStatus: "connected", latestCanvasReply: null,
      onSelectTab: () => {}, onCommand: () => {}, onDispatchCanvasRpc: () => {}, onSendPointToFix: () => false,
      activity: new ActivityStore(),
    }),
  ).replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ");
}

describe("a finished project", () => {
  it("offers no first build on the Preview tab", () => {
    const text = words("preview");
    expect(text).not.toMatch(/Start Build|Waiting for build/);
    expect(text).toContain("Preview not running");
  });

  it("is not called ready to build on the plan tab", () => {
    const text = words("spec-plan");
    expect(text).not.toContain("Ready to build");
    expect(text).toContain("Built. Open Result to try the app.");
  });
});

describe("the launch audit", () => {
  it("is not left saying it is still auditing", () => {
    const view = new DaemonStore({
      clock: new ManualClock(),
      initial: { ...createDaemonSnapshot(), combination: { runId: "r", status: "auditing", radar: [], chunks: [], findings: [], logs: [] } } as unknown as DaemonSnapshot,
    }).view();
    const html = renderToStaticMarkup(
      createElement(DashboardShell, {
        activeTab: "combination", view, projects: [], canvasStatus: "connected", latestCanvasReply: null,
        onSelectTab: () => {}, onCommand: () => {}, onDispatchCanvasRpc: () => {}, onSendPointToFix: () => false,
        activity: new ActivityStore(),
      }),
    );
    expect(html).toContain("Status: checked");
  });
});

describe("a fresh snapshot", () => {
  it("keeps what a panel read for itself", () => {
    const store = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot() });
    store.setReply("models.roles.get", "p", { roles: {} });
    store.hydrate(createDaemonSnapshot());
    expect(store.view().replies?.["models.roles.get"]).toMatchObject({ projectId: "p" });
  });
});

describe("after the build is put into the branch", () => {
  it("asks again whether it is ready to publish", () => {
    expect(CONTROLS["landing.execute"].then).toContain("ship.readiness");
    expect(CONTROLS["landing.undo"].then).toContain("ship.readiness");
  });
});
