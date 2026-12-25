// covers: AREA-UI — the result page leads with the finished app, and never calls an untried one ready
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DiagnosticsPanel } from "../../src/dashboard/DiagnosticsPanel.js";
import { ShipPanel } from "../../src/dashboard/ShipPanel.js";
import { ActivityStore } from "../../src/shell/activity-store.js";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";

const projectInfo = { projectId: "p1", workItemId: "w1", workspaceDir: "C:/work/shop", title: "shop", phase: "complete", stateDbPath: "C:/p/state.db", turnCount: 2, hasActiveCard: false };
const work = { planning: false, building: false, lastBuild: "completed" };
const runtime = { activeRuntime: "worker-loop", probe: { installed: false, version: null, supportsAcp: false, trust: "unverified", status: "missing", gateReason: "missing" }, auth: null, activeSessions: [] };

function setup(more: Record<string, unknown> = {}) {
  const connected = createConnectedShell({ snapshot: createDaemonSnapshot({ projectInfo, work: { ...work, ...more } } as never) });
  const view = () => ({ ...connected.shell.daemon.store.view(), runtime }) as never;
  const requests = () => connected.client.sent.filter((message) => "method" in message && "id" in message) as unknown as { id: number; method: string; params: Record<string, unknown> }[];
  const page = (): string => renderToStaticMarkup(createElement(ShipPanel, { view: view(), onCommand: () => {} })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  return { ...connected, view, requests, page };
}

describe("the result page", () => {
  it("leads with the finished app and its two buttons, with Git under Advanced and no coding tool", () => {
    const text = setup({ app: "ready" }).page();
    const [first, advanced] = text.split("Advanced:") as [string, string];
    expect(first).toContain("Your app is ready");
    expect(first).toContain("Open my app");
    expect(first).toContain("Put it in my folder");
    expect(advanced).toContain("Ready to publish?");
    expect(text).not.toMatch(/Installed|Did not pass checks|Check coding tool/);
  });

  it("does not call an untried or unknown build ready", () => {
    expect(setup({ app: "untried" }).page()).toContain("nobody has tried the app yet");
    for (const text of [setup({ app: "untried" }).page(), setup().page(), setup({ app: "issues" }).page()]) {
      expect(text).not.toContain("Your app is ready");
    }
  });

  it("shows the coding tool under Diagnostics", () => {
    const html = renderToStaticMarkup(createElement(DiagnosticsPanel, { view: setup().view(), projectCount: 1, activity: new ActivityStore(), onCommand: () => {} }));
    expect(html).toContain("Did not pass checks");
  });
});

describe("put it in my folder", () => {
  const press = (look: Record<string, unknown>) => {
    const t = setup({ app: "ready" });
    t.shell.activate("land:mine");
    const first = t.requests().at(-1)!;
    expect(first.method).toBe("landing.preflight");
    t.shell.noteActionReply(first.id, look);
    return t;
  };

  it("looks first, then puts in exactly the build it looked at", async () => {
    const t = press({ unlandedCommits: 3, path: "A", harnessIntegrationSha: "abc" });
    await Promise.resolve();
    expect(t.requests().at(-1)).toMatchObject({ method: "landing.execute", params: { commit: "abc" } });
    expect(t.requests().at(-1)!.params).not.toHaveProperty("overlapChoice");
  });

  it("touches nothing when the person changed the same files", async () => {
    const t = press({ unlandedCommits: 3, path: "C", detachedHead: false, harnessIntegrationSha: "abc" });
    await Promise.resolve();
    expect(t.requests().map((sent) => sent.method)).not.toContain("landing.execute");
  });
});
