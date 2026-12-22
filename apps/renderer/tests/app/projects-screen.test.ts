// covers: EF Center plan B11 — Projects shows only what is known
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProjectsPanel } from "../../src/dashboard/ProjectsPanel.js";
import type { DashboardProjectRow } from "../../src/dashboard/types.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";
import { projectStatus } from "../../src/shell/run-status.js";

const row = (fields: Partial<DashboardProjectRow>): DashboardProjectRow => ({
  projectId: "p1",
  title: "Shop",
  workspaceDir: "",
  phase: null,
  known: true,
  planning: false,
  lastBuild: null,
  done: [],
  activeWorkers: 0,
  building: false,
  foreground: false,
  needsYou: 0,
  needsYouReasons: [],
  spentMicroUsd: null,
  lastActivityMs: 0,
  paused: false,
  ...fields,
});

const view = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot({}) }).view();
const render = (projects: DashboardProjectRow[], load: "loading" | "ok" | "failed" = "ok") =>
  renderToStaticMarkup(createElement(ProjectsPanel, { view, projects, load, onCommand: () => {} }));

describe("project status words", () => {
  it("never guesses a stage or a state", () => {
    expect(projectStatus(row({ known: false })).label).toBe("—");
    expect(projectStatus(row({})).label).toBe("Not started");
    expect(projectStatus(row({ phase: "building" })).label).toBe("Stopped");
    expect(projectStatus(row({ phase: "building", building: true })).label).toBe("Building");
    expect(projectStatus(row({ phase: "paused" })).label).toBe("Paused");
    expect(projectStatus(row({ phase: "plan_preview", needsYou: 1 })).label).toBe("Waiting for you");
  });
});

describe("Projects screen", () => {
  it("shows unknown spend as —, offers Resume only for a paused build, and says what is waiting", () => {
    const html = render([row({ needsYou: 1, needsYouReasons: ["question"] })]);
    expect(html).toContain("A question is waiting");
    expect(html).toContain(">Answer<");
    expect(html).not.toContain(">Resume<");
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain("Discovery</span>");
    expect(render([row({ phase: "paused" })])).toContain(">Resume<");
  });

  it("invents no project, and keeps the old list when a refresh fails", () => {
    expect(render([], "loading")).toContain("Loading projects…");
    expect(render([], "ok")).toContain("No projects yet.");
    const failed = render([row({})], "failed");
    expect(failed).toContain("Could not refresh");
    expect(failed).toContain("Shop");
  });
});
