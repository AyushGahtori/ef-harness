// covers: EF Center plan B12 — an unscanned project shows no health claims
import type { ActivityItem } from "@ef-harness/shared-contracts";
import { describeActivity } from "@ef-harness/shared-contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { XrayPanel } from "../../src/dashboard/XrayPanel.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";

function render(items: readonly ActivityItem[] = []): string {
  const activity = new ActivityStore();
  activity.show("p1");
  activity.add("p1", items);
  const view = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot({}) }).view();
  return renderToStaticMarkup(createElement(XrayPanel, { view, activity, onCommand: () => {}, onSelectCanvas: () => {} }));
}

describe("X-Ray before a scan", () => {
  it("says it is not scanned, with no health counts and no Scan button while there is no code", () => {
    const html = render();
    expect(html).toContain("This project has not been scanned. These are the planned parts.");
    for (const claim of ["Healthy", "Degraded", "Broken", "Anomalies", "Scan now"]) expect(html).not.toContain(claim);
  });

  it("offers Cancel while a scan is running", () => {
    const started = describeActivity("brownfield.service.started", {});
    expect(started).not.toBeNull();
    const html = render([{ ...started!, id: 1, at: 1 } as ActivityItem]);
    expect(html).toContain("Cancel scan");
  });
});
