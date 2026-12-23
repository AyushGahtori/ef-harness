// covers: launch package F — the screens offer the daemon's new ways out, and Start says what it downloads and runs
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isProjectScopedMethod } from "../../src/app/live-port.js";
import { EarlierVersions, NewerDataBanner, PlanningChoices, ReadOnlyBanner, StartBuildButtons, StopPlanningButton } from "../../src/dashboard/RecoveryControls.js";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { control } from "../../src/shell/controls.js";
import { createConnectedShell } from "../../src/shell/shell.js";

const projectInfo = { projectId: "p1", workItemId: "w1", workspaceDir: "C:/work/shop", title: "shop", phase: "stopped", stateDbPath: "C:/p/state.db", turnCount: 0, hasActiveCard: false };
const onCommand = () => {};

function setup() {
  const connected = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo }) });
  const requests = () => connected.client.sent.filter((message) => "method" in message && "id" in message) as unknown as { id: number; method: string; params: Record<string, unknown> }[];
  const view = () => connected.shell.daemon.store.view();
  return { ...connected, requests, view };
}

describe("screens for the new backend calls", () => {
  it("offers another model and leaving one feature out where planning failed", () => {
    const architecture = { revision: { nodes: [{ id: "F-A", kind: "feature", title: "Lists" }, { id: "F-B", kind: "feature", title: "Sharing" }] } };
    const html = renderToStaticMarkup(createElement(PlanningChoices, { view: { ...setup().view(), architecture } as never, onCommand }));
    expect(html).toContain("Try another model");
    expect(html).toContain("Sharing");
  });

  it("shows Stop only while planning runs", () => {
    const view = setup().view();
    expect(renderToStaticMarkup(createElement(StopPlanningButton, { view, onCommand }))).toBe("");
    const planning = { ...view, work: { planning: true, building: false } } as never;
    expect(renderToStaticMarkup(createElement(StopPlanningButton, { view: planning, onCommand }))).toContain("Stop planning");
  });

  it("lists saved versions and warns when another window has the project", () => {
    const view = {
      ...setup().view(),
      replies: {
        "backups.list": { projectId: "p1", body: { versions: [{ id: "before-x.db", description: "Before the build, 2 Dec", hasPlanFiles: true }] } },
        "project.writeState": { projectId: "p1", body: { writable: false, ownerPid: 7, message: "Another EF window has this project open." } },
      },
    } as never;
    expect(renderToStaticMarkup(createElement(EarlierVersions, { view, onCommand }))).toContain("Before the build, 2 Dec");
    const banner = renderToStaticMarkup(createElement(ReadOnlyBanner, { view, onCommand }));
    expect(banner).toContain("Another EF window has this project open.");
    expect(banner).toContain("Use it here");
  });

  it("offers an older copy, behind a click, when a newer EF wrote the data", () => {
    const view = {
      ...setup().view(),
      replies: { "backups.newer": { projectId: "p1", body: { newer: true, target: "p2", title: "Shop", versions: [{ id: "before-x.db", description: "Before the build, 2 Dec", hasPlanFiles: false }] } } },
    } as never;
    const html = renderToStaticMarkup(createElement(NewerDataBanner, { view, onCommand }));
    expect(html).toContain("newer EF");
    expect(html).toContain("Restore an older copy");
    expect(renderToStaticMarkup(createElement(NewerDataBanner, { view: setup().view(), onCommand }))).toBe("");
  });

  it("names the project on the new calls", () => {
    for (const method of ["pipeline.stop", "backups.list", "backups.restore", "project.writeState", "project.useHere", "plan.changeModel"]) {
      expect(isProjectScopedMethod(method)).toBe(true);
    }
    const { shell, requests } = setup();
    shell.activate(control("plan.leaveOutFeature", { featureId: "F-A" }));
    expect(requests().at(-1)).toMatchObject({ method: "plan.leaveOutFeature", params: { projectId: "p1", featureId: "F-A" } });
  });

  it("says what Start downloads and runs, and starts without installing when asked", () => {
    const html = renderToStaticMarkup(createElement(StartBuildButtons, { view: setup().view(), onCommand, disabled: false, label: "Start build" }));
    expect(html).toContain("downloads the app&#x27;s packages");
    expect(html).toContain("Start without installing");
    for (const [command, crew] of [["plan-approve-start", "install"], ["plan-approve-start-noinstall", undefined]] as const) {
      const { shell, requests } = setup();
      shell.activate(command);
      shell.notePlanRpcResult("plan.approveStart", { approved: true });
      const start = requests().at(-1)!;
      expect(start.method).toBe("build.start");
      expect(start.params.crew).toBe(crew);
    }
  });
});
