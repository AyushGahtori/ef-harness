// covers: AREA-UI — W2.2 EF Center assumptions, installProgress, and auditProof observability
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { DaemonStore, createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { NowPanel } from "../../src/dashboard/NowPanel.js";
import { ShipPanel } from "../../src/dashboard/ShipPanel.js";

function makeClock() {
  const callbacks: Array<(t: number) => void> = [];
  return {
    now: () => 1000,
    hidden: () => false,
    requestFrame: (cb: (t: number) => void) => {
      callbacks.push(cb);
      return callbacks.length;
    },
    cancelFrame: () => undefined,
    flush() {
      while (callbacks.length > 0) callbacks.shift()!(1000);
    },
  };
}

describe("W2.2 EF Center observability (assumptions, installProgress, auditProof)", () => {
  it("applies state.patch for assumptions & auditProof and build.install_* events, then renders in Now & Result panels", () => {
    const clock = makeClock();
    const store = new DaemonStore({
      clock,
      initial: createDaemonSnapshot({
        project: { id: "proj-1", name: "LocalCraft", branch: "main" },
        streamEpoch: "1",
      }),
    });
    store.ingest({
      seq: 1,
      streamEpoch: "1",
      type: "state.patch",
      projectId: "proj-1",
      payload: {
        projectId: "proj-1",
        section: "project",
        rev: 1,
        value: {
          projectId: "proj-1",
          workItemId: "WI-1",
          workspaceDir: "C:/work/localcraft",
          title: "LocalCraft",
          phase: "building",
          stateDbPath: "C:/work/state.db",
          turnCount: 2,
          hasActiveCard: false,
        },
      },
    });
    store.ingest({
      seq: 2,
      streamEpoch: "1",
      type: "state.patch",
      projectId: "proj-1",
      payload: {
        projectId: "proj-1",
        section: "assumptions",
        rev: 1,
        value: [
          {
            id: "asm-1",
            taskId: "T-CAT-1",
            feature: "F-Catalog",
            topic: "toast duration",
            assumption: "Dismiss toast after 3 seconds",
            impact: "low",
            status: "open",
            createdAt: 100,
          },
        ],
      },
    });
    store.ingest({
      seq: 3,
      streamEpoch: "1",
      type: "state.patch",
      projectId: "proj-1",
      payload: {
        projectId: "proj-1",
        section: "auditProof",
        rev: 1,
        value: {
          appState: "ready",
          kbSearchesRecorded: 14,
          cachedChecksPassed: 9,
          assumptionsOpen: 1,
          assumptionsEscalated: 0,
        },
      },
    });
    store.ingest({
      seq: 4,
      streamEpoch: "1",
      type: "build.install_started",
      projectId: "proj-1",
      payload: { manager: "pnpm", manifests: 1 },
    });
    clock.flush();

    const view = store.view();
    expect(view.installProgress).toEqual({ active: true, manager: "pnpm" });
    expect(view.assumptions).toHaveLength(1);
    expect(view.auditProof?.kbSearchesRecorded).toBe(14);

    const nowHtml = renderToStaticMarkup(
      createElement(NowPanel, {
        view,
        activity: new ActivityStore(),
        onCommand: () => undefined,
        onSelectTab: () => undefined,
        onOpenTask: () => undefined,
      }),
    );
    expect(nowHtml).toContain("Installing dependencies");
    expect(nowHtml).toContain("Worker assumptions (1)");
    expect(nowHtml).toContain("toast duration");

    const shipHtml = renderToStaticMarkup(
      createElement(ShipPanel, {
        view,
        onCommand: () => undefined,
      }),
    );
    expect(shipHtml).toContain("VERIFICATION &amp; KNOWLEDGE PROOF");
    expect(shipHtml).toContain("KB lookups: 14");
    expect(shipHtml).toContain("Cached checks passed: 9");
  });
});
