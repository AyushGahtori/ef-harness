// covers: EF Center plan B8 — the Diagnostics screen shows real results, and "—" where nothing is known
import type { ActivityItem } from "@ef-harness/shared-contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DiagnosticsPanel } from "../../src/dashboard/DiagnosticsPanel.js";
import { modelCallStats } from "../../src/dashboard/diagnostics-stats.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";
import type { DaemonView } from "../../src/shell/types.js";

const item = (id: number, fields: Partial<ActivityItem>): ActivityItem => ({
  id,
  at: id,
  stage: "planning",
  kind: "model",
  status: "done",
  text: "x",
  ...fields,
});

const store = () => new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot({}) });
const render = (view: DaemonView) =>
  renderToStaticMarkup(createElement(DiagnosticsPanel, { view, projectCount: 1, activity: new ActivityStore(), onCommand: () => {} }));

describe("model call figures", () => {
  it("counts finished calls only, and a rejected answer is not a success", () => {
    const stats = modelCallStats([
      item(1, { status: "started" }),
      item(2, {}),
      item(3, {}),
      item(4, { status: "failed" }),
      item(5, { kind: "check", status: "rejected" }),
      item(6, {}),
    ]);
    expect(stats).toEqual({ finished: 4, failed: 1, rejected: 1, successPercent: 50 });
    expect(modelCallStats([item(1, { status: "started" })]).successPercent).toBeNull();
  });
});

describe("Diagnostics screen", () => {
  it("claims nothing before anything has been read", () => {
    const html = render(store().view());
    expect(html).toContain("Not checked yet");
    expect(html).toContain("Not loaded yet.");
    expect(html).toContain("<dt>Connection</dt><dd>—</dd>");
    for (const invented of ["ACTIVE", "100.0%", "captured"]) expect(html).not.toContain(invented);
  });

  it("shows each check with its fix, the log and where the bundle went", () => {
    const daemon = store();
    daemon.setDiagnostics({ checks: [{ id: "mingit-version", name: "Git", status: "fail", detail: "Git is missing", fix: ["Install Git."] }], checkedAt: 1 });
    daemon.setDiagnostics({ log: [{ at: 1, level: "error", text: "model failed" }], bundlePath: "C:\\ef\\bundle.zip" });
    const html = render(daemon.view());
    for (const text of ["✗ Failed", "Git is missing", "Fix: Install Git.", "model failed", "bundle.zip"]) expect(html).toContain(text);
  });
});
