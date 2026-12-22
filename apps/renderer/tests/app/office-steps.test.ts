// covers: EF Center plan B1 — the Office shows only what was recorded
import type { ActivityItem } from "@ef-harness/shared-contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { agentsAt, officeSteps } from "../../src/dashboard/office-steps.js";
import { OfficePanel } from "../../src/dashboard/OfficePanel.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";

const item = (id: number, fields: Partial<ActivityItem>): ActivityItem => ({
  id,
  at: id * 1_000,
  stage: "planning",
  kind: "step",
  status: "done",
  text: `line ${String(id)}`,
  ...fields,
});

function office(items: readonly ActivityItem[]): string {
  const activity = new ActivityStore();
  activity.show("p1");
  activity.add("p1", items);
  const view = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot({}) }).view();
  return renderToStaticMarkup(createElement(OfficePanel, { view, activity, onSwitchToBoard: () => {}, onCommand: () => {}, onOpenTask: () => {} }));
}

describe("Office floor", () => {
  it("is empty, with no invented steps, when nothing was recorded", () => {
    expect(officeSteps([])).toEqual([]);
    const html = office([]);
    expect(html).toContain("No activity recorded for this project yet.");
    for (const invented of ["Verified stack contracts", "Captured", "deepseek", "Principal", "Proud"]) expect(html).not.toContain(invented);
  });

  it("calls a task by its name where one is known, not by its id", () => {
    const names = new Map([["integration-F-Core", "Join the core screens. Verify every listed behaviour of the app."]]);
    const [step, unknown] = officeSteps(
      [
        item(1, { stage: "merging", taskId: "integration-F-Core", text: "Task integration-F-Core is waiting." }),
        item(2, { stage: "coding", taskId: "t-unknown" }),
      ],
      names,
    );
    expect(step).toMatchObject({ agentName: "Join the core screens", action: "Join the core screens is waiting.", target: "Join the core screens" });
    expect(unknown?.agentName).toBe("Task t-unknown");
  });

  it("places each recorded step in its room, with a model and time only when known", () => {
    const steps = officeSteps([
      item(1, { stage: "research" }),
      item(2, { stage: "coding", taskId: "t1", model: "m-1", durationMs: 18_000 }),
      item(3, { stage: "coding", taskId: "t1", kind: "permission", status: "waiting" }),
      item(4, { stage: "system" }),
      item(5, { hidden: true }),
    ]);
    expect(steps.map((step) => [step.agentName, step.room, step.model])).toEqual([
      ["Research", "research", null],
      ["Task t1", "engineering", "m-1"],
      ["Task t1", "waiting", null],
    ]);
    expect(agentsAt(steps, 2).map((step) => step.id)).toEqual([1, 3]);
    expect(agentsAt(steps, 0).map((step) => step.id)).toEqual([1]);
  });
});
