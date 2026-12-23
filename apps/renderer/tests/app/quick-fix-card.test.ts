// covers: the small-fix card (yes/no buttons and undo), the support file preview, and the plan's time figure
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DiagnosticsPanel } from "../../src/dashboard/DiagnosticsPanel.js";
import { BuildWaitingCard } from "../../src/dashboard/BuildWaitingCard.js";
import { QuickFixCard } from "../../src/dashboard/QuickFixCard.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { CONTROLS } from "../../src/shell/controls.js";
import type { DaemonView } from "../../src/shell/types.js";

const view = (extra: Record<string, unknown>): DaemonView =>
  ({
    projectInfo: { projectId: "p1" },
    inbox: [],
    governor: { level: "UNKNOWN" },
    replies: {},
    ...extra,
  }) as never;

const card = (body: Record<string, unknown>): string =>
  renderToStaticMarkup(createElement(QuickFixCard, { view: view({ replies: { "quick.state": { projectId: "p1", body } } }), onCommand: () => {} }));

describe("small fix card", () => {
  it("offers yes and no for a waiting change, and undo for the kept one", () => {
    const html = card({ waiting: { kind: "change", title: "change the button text", files: ["src/button.js"] }, kept: { title: "fix the total", commit: "abcd1234" } });
    for (const words of ["Yes, keep it", "No, throw it away", "src/button.js", "fix the total", "Undo this fix"]) expect(html).toContain(words);
    expect(card({ waiting: { kind: "feature", title: "Cancel button", files: ["a.ts"] }, kept: null })).toContain("Yes, build it");
  });

  it("is not there when nothing waits", () => {
    expect(card({ waiting: null, kept: null })).toBe("");
  });

  it("says the first line of what the backend answered", () => {
    expect(CONTROLS["quick.answer"].result?.({ ok: true, reply: "Done.\nmore" })).toEqual({ ok: true, message: "Done." });
    expect(CONTROLS["quick.undo"].result?.({ ok: false, reply: "Not safe." })).toEqual({ ok: false, message: "Not safe." });
  });
});

describe("support file", () => {
  const panel = (diagnostics: unknown): string =>
    renderToStaticMarkup(createElement(DiagnosticsPanel, { view: view({ diagnostics }), projectCount: 1, activity: new ActivityStore(), onCommand: () => {} }));

  it("can only be saved after it was shown", () => {
    expect(panel({})).toContain("Preview support file");
    expect(panel({})).not.toContain("Save diagnostics bundle");
    const html = panel({ preview: { id: "x", files: [{ name: "self-check.json", byteLength: 10, text: "Databases" }] } });
    for (const words of ["self-check.json", "Databases", "Save diagnostics bundle"]) expect(html).toContain(words);
  });
});

describe("paused build card", () => {
  const waiting = (body: Record<string, unknown>): string =>
    renderToStaticMarkup(
      createElement(BuildWaitingCard, { view: view({ replies: { "build.waiting": { projectId: "p1", body } } }), onCommand: () => {}, now: 0 }),
    );

  it("offers the ways out: a higher cap, a stronger model, leaving the task out, and a countdown", () => {
    const html = waiting({
      running: false,
      retryAt: 90_000,
      message: "OpenAI is limiting requests.",
      cap: { reached: true, spentMicroUsd: 5_000_000, capMicroUsd: 5_000_000 },
      held: [{ taskId: "t1", title: "Login page", reason: "model", message: "Too big for this model." }],
      failed: [{ taskId: "t1", title: "Login page" }],
      leftOut: [{ taskId: "t2", title: "Email" }],
    });
    for (const words of ["1 min 30 s", "Raise the cap and resume", "Try a stronger model", "Leave it out", "Bring back", "Left out: Email."]) expect(html).toContain(words);
    expect(html.match(/Try a stronger model/g)).toHaveLength(1);
  });

  it("is not there when the build waits for nothing", () => {
    expect(waiting({ running: true, retryAt: null, cap: { reached: false }, held: [], failed: [], leftOut: [] })).toBe("");
  });

  it("says why a press did nothing", () => {
    expect(CONTROLS["budget.raiseAndResume"].result?.({ resumed: false, message: "$5.00 is already used." })).toEqual({ ok: false, message: "$5.00 is already used." });
    expect(CONTROLS["build.retryTask"].result?.({ applied: false, message: "Choose one." })).toEqual({ ok: false, message: "Choose one." });
  });
});
