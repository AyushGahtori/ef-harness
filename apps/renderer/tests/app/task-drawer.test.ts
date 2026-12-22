// covers: EF Center plan C5 — the drawer shows what is recorded and "—" for the rest
import type { ActivityItem } from "@ef-harness/shared-contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TaskDrawer } from "../../src/dashboard/TaskDrawer.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";

function render(items: ActivityItem[], setup: (store: DaemonStore) => void = () => {}): string {
  const activity = new ActivityStore();
  activity.show("p1");
  activity.add("p1", items);
  const store = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot({}) });
  setup(store);
  return renderToStaticMarkup(createElement(TaskDrawer, { view: store.view(), activity, taskId: "t1", onClose: () => {}, onCommand: () => {} }));
}

describe("task drawer", () => {
  it("claims nothing it has not read", () => {
    const html = render([]);
    for (const text of ["Not loaded.", "No check has run.", "No code changes saved yet.", "No activity recorded for this task."]) expect(html).toContain(text);
    expect(html).not.toContain("passed");
  });

  it("shows attempts, check output and the changes", () => {
    const check = { id: 1, at: 1, stage: "checking", kind: "check", status: "failed", text: "t1: check c1 fail.", taskId: "t1", detail: "expected 2 got 3" } as ActivityItem;
    const html = render([check], (store) =>
      store.setTaskDetail({
        taskId: "t1",
        attempts: [{ attemptId: "a1", n: 1, state: "rejected", outcome: "tests failed", model: "m-1", startedAt: 0, endedAt: 18_000 }],
        diff: { text: "+new line", files: ["src/a.ts"], truncated: false },
      }),
    );
    for (const text of ["check c1 fail.", "expected 2 got 3", "tests failed", "m-1", "src/a.ts", "+new line"]) expect(html).toContain(text);
  });
});
