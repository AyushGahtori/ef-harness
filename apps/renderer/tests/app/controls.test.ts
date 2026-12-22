// covers: EF Center plan D3 and Phase 6 — every control has a backend handler, its reply comes back, and a failed
// reply never reads as success
import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FORWARDED_RPC_METHODS, isProjectScopedMethod } from "../../src/app/live-port.js";
import { LandingCard } from "../../src/dashboard/LandingCard.js";
import { ModelsPanel } from "../../src/dashboard/ModelsPanel.js";
import { PlanControls } from "../../src/dashboard/PlanControls.js";
import { CONTROL_METHODS, CONTROLS, control, parseControl, replyOf } from "../../src/shell/controls.js";
import { createDaemonSnapshot, DaemonStore } from "../../src/shell/daemon-store.js";
import { ManualClock } from "../../src/shell/clock.js";
import { createConnectedShell } from "../../src/shell/shell.js";

const daemonSrc = path.resolve(import.meta.dirname, "../../../daemon/src");
const daemonText = (fs.readdirSync(daemonSrc, { recursive: true }) as string[])
  .filter((file) => file.endsWith(".ts"))
  .map((file) => fs.readFileSync(path.join(daemonSrc, file), "utf8"))
  .join("\n");

const projectInfo = { projectId: "p1", workItemId: "w1", workspaceDir: "C:/work/shop", title: "shop", phase: "building", stateDbPath: "C:/p/state.db", turnCount: 0, hasActiveCard: false };

function setup() {
  const connected = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo }) });
  const requests = () => connected.client.sent.filter((message) => "method" in message && "id" in message) as unknown as { id: number; method: string; params: Record<string, unknown> }[];
  const view = () => connected.shell.daemon.store.view();
  return { ...connected, requests, view };
}

describe("control table", () => {
  it.each([...CONTROL_METHODS])("%s is handled by the backend and its reply is forwarded", (method) => {
    expect(daemonText.includes(`"${method}"`)).toBe(true);
    expect(FORWARDED_RPC_METHODS.has(method)).toBe(true);
    expect(CONTROLS[method].working.length).toBeGreaterThan(0);
  });

  it("names the pinned project on calls that act on one", () => {
    for (const method of ["inbox.resolve", "undo.execute", "landing.execute", "ship.readiness", "resume.run", "preview.start"]) {
      expect(isProjectScopedMethod(method)).toBe(true);
    }
  });

  it("round-trips a command with its parameters", () => {
    const command = control("inbox.resolve", { id: "q1", answer: "yes, with spaces {and braces}" });
    expect(parseControl(command)).toEqual({ method: "inbox.resolve", params: { id: "q1", answer: "yes, with spaces {and braces}" } });
    expect(parseControl("control:shell.run {}")).toBeNull();
  });

  it("shows working, then the backend's refusal, never success", () => {
    const { shell, requests, view } = setup();
    const command = control("landing.execute");
    shell.activate(command);
    const sent = requests().at(-1)!;
    expect(sent.method).toBe("landing.execute");
    expect(sent.params.projectId).toBe("p1");
    expect(view().actions?.[command]?.status).toBe("working");
    shell.noteActionReply(sent.id, { ok: false, reason: "The build is still running." });
    expect(view().actions?.[command]).toMatchObject({ status: "failed", message: "The build is still running." });
  });

  it("treats a backend error as a failure", () => {
    const { shell, requests, view } = setup();
    const command = control("budget.setCap", { capMicroUsd: 1 });
    shell.activate(command);
    shell.noteActionReply(requests().at(-1)!.id, { code: -32600, message: "model gateway is not ready" });
    expect(view().actions?.[command]?.status).toBe("failed");
  });

  it("keeps a read for the project it was read for only", () => {
    const { shell, requests, view } = setup();
    shell.activate(control("undo.list"));
    shell.noteActionReply(requests().at(-1)!.id, { features: [] });
    expect(replyOf(view(), "undo.list")).toEqual({ features: [] });
    expect(replyOf({ ...view(), projectInfo: { ...projectInfo, projectId: "p2" } } as never, "undo.list")).toBeNull();
  });

  it("reads again after a change went through", async () => {
    const { shell, requests } = setup();
    shell.activate(control("landing.undo"));
    shell.noteActionReply(requests().at(-1)!.id, { ok: true, targetBranch: "main" });
    await Promise.resolve();
    expect(requests().at(-1)!.method).toBe("landing.status");
  });
});

describe("control screens before anything is read", () => {
  const view = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot({ projectInfo }) }).view();
  const onCommand = () => {};

  it("claim nothing", () => {
    const html = [ModelsPanel, PlanControls, LandingCard].map((part) => renderToStaticMarkup(createElement(part as never, { view, onCommand }))).join("");
    expect(html).toContain("Not loaded.");
    expect(html).toContain("Not checked yet.");
    expect(html).not.toContain("$0.00");
    expect(html).not.toContain("can be shipped");
  });
});

describe("a panel pinned to one project", () => {
  it("asks for that project's screen, not the one in front", () => {
    // Without the pin harnessd answers with the foreground project, and the panel silently switches to it.
    expect(isProjectScopedMethod("snapshot.get")).toBe(true);
  });
});
