import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NowPanel } from "../../src/dashboard/NowPanel.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";
import type { DaemonSnapshot } from "../../src/shell/types.js";

function render(overrides: Partial<DaemonSnapshot>, activity = new ActivityStore()): string {
  const view = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot(overrides) }).view();
  return renderToStaticMarkup(createElement(NowPanel, { view, activity, onCommand: () => {}, onSelectTab: () => {} }));
}

describe("Now page markup", () => {
  it("draws an empty project without a single guess", () => {
    const html = render({});
    expect(html).toContain("No project is open yet.");
    expect(html).toContain("No activity recorded for this project yet.");
    expect(html).not.toContain("$0");
    expect(html).not.toContain("Stop");
  });

  it("draws permission, workers, errors and the feed", () => {
    const activity = new ActivityStore();
    activity.show("p1");
    activity.add("p1", [{ id: 1, at: 1, stage: "planning", kind: "problem", status: "failed", text: "Planning failed.", reason: "skeleton.ok is not allowed" }]);
    const html = render(
      {
        projectInfo: {
          projectId: "p1",
          workItemId: "w1",
          workspaceDir: "C:/work/todo",
          title: "todo",
          phase: "building",
          stateDbPath: "C:/profile/p1.db",
          turnCount: 0,
          hasActiveCard: false,
        },
        work: { planning: false, building: true, lastBuild: null },
        needs: { questions: [], permissions: [{ attemptId: "a1", taskId: "t1", requestId: "r1", tool: "bash", detail: "npm install", requestedAt: 1 }] },
      },
      activity,
    );
    for (const words of ["Allow once", "Deny", "npm install", "Stop", "Pause", "Planning failed.", "Build"]) expect(html).toContain(words);
  });

  it("reads architecture.revision.nodes for Canvas shortcut count and guards UndoCard preview replies", () => {
    const html = render({
      projectInfo: {
        projectId: "p1",
        workItemId: "w1",
        workspaceDir: "C:/work/todo",
        title: "todo",
        phase: "planning",
        stateDbPath: "C:/profile/p1.db",
        turnCount: 1,
        hasActiveCard: false,
      },
      architecture: { revision: { nodes: [{ id: "f1", kind: "feature", title: "Tasks" }, { id: "s1", kind: "service", title: "API" }] } } as never,
      replies: {
        "undo.list": { projectId: "p1", body: { features: [{ featureId: "f1", title: "f1", undoable: true, reason: null }] } },
        "undo.preview": { projectId: "p1", body: { featureId: "f1", plainEnglish: "Undo f1" } },
      } as never,
    });
    expect(html).toContain("2 system parts mapped");
    expect(html).toContain("Tasks");
  });
});
