// covers: AREA-UI — every dashboard button sends a request, tracks its reply, and never claims success by itself
import { describe, expect, it } from "vitest";
import { FORWARDED_RPC_METHODS } from "../../src/app/live-port.js";
import { DASHBOARD_COMMANDS, type DashboardCommand } from "../../src/shell/commands.js";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { createConnectedShell } from "../../src/shell/shell.js";

interface Sent {
  readonly id: number;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

function setup() {
  const connected = createConnectedShell({
    snapshot: createDaemonSnapshot({
      projectInfo: {
        projectId: "p1",
        workItemId: "w1",
        workspaceDir: "C:/work/shop",
        title: "shop",
        phase: "building",
        stateDbPath: "C:/profile/p1/state.db",
        turnCount: 0,
        hasActiveCard: false,
      },
    }),
  });
  const requests = (): Sent[] =>
    connected.client.sent.filter((message) => "method" in message && "id" in message) as unknown as Sent[];
  const press = (command: DashboardCommand | string): Sent[] => {
    const before = requests().length;
    connected.shell.activate(command);
    return requests().slice(before);
  };
  const state = (command: string) => connected.shell.daemon.store.view().actions?.[command];
  return { ...connected, press, state };
}

describe("dashboard commands", () => {
  it.each([...DASHBOARD_COMMANDS])("%s sends one request whose reply is routed back", (command) => {
    const { press, state } = setup();
    const sent = press(command);
    expect(sent).toHaveLength(1);
    expect(FORWARDED_RPC_METHODS.has(sent[0]!.method)).toBe(true);
    // Both Start buttons report on the one "starting" state.
    expect(state(command === "plan-approve-start-noinstall" ? "plan-approve-start" : command)?.status).toBe("working");
  });

  it("ignores a second press while the first is still working", () => {
    const { press } = setup();
    expect(press("pause-build")).toHaveLength(1);
    expect(press("pause-build")).toHaveLength(0);
  });

  it("reads a check's output in parts and adds them up", () => {
    const { shell, press } = setup();
    const [first] = press("task:log:0:sha256:abc");
    expect(first).toMatchObject({ method: "task.log", params: { artifactId: "sha256:abc", offset: 0 } });
    expect(FORWARDED_RPC_METHODS.has("task.log")).toBe(true);
    shell.noteActionReply(first!.id, { text: "one ", nextOffset: 4, totalChars: 7 });
    const [second] = press("task:log:4:sha256:abc");
    shell.noteActionReply(second!.id, { text: "two", nextOffset: null, totalChars: 7 });
    expect(shell.daemon.store.view().taskLogs?.["sha256:abc"]).toEqual({ text: "one two", nextOffset: null, totalChars: 7 });
  });

  it("pauses one project, not every project", () => {
    const { press } = setup();
    const [request] = press("pause-build");
    expect(request!.method).toBe("build.pauseProject");
    expect(typeof request!.params["projectId"]).toBe("string");
  });

  it("shows the backend's error and keeps the run state when a pause is refused", () => {
    const { shell, press, state } = setup();
    const run = shell.viewModel().run;
    const [request] = press("pause-build");
    shell.noteActionReply(request!.id, { code: -32600, message: "project is not open" });
    expect(state("pause-build")).toMatchObject({ status: "failed", message: "project is not open" });
    expect(shell.viewModel().run).toBe(run);
  });

  it("says done only after the backend confirms", () => {
    const { shell, press, state } = setup();
    const [request] = press("pause-build");
    expect(state("pause-build")?.status).toBe("working");
    shell.noteActionReply(request!.id, { paused: true });
    expect(state("pause-build")).toMatchObject({ status: "done", message: "Build paused." });
  });

  it("does not report success for a reply that did not do the thing", () => {
    const { shell, press, state } = setup();
    const [request] = press("combination:export-handoff");
    shell.noteActionReply(request!.id, { ok: true, handoff: { exportPath: null } });
    expect(state("combination:export-handoff")?.status).toBe("failed");
  });

  it("answers a permission request and shows the backend's refusal if there is one", () => {
    const { shell, press, state } = setup();
    const command = "permission:allow:attempt-1:request:7";
    const [request] = press(command);
    expect(request!.method).toBe("build.permissionAnswer");
    expect(request!.params).toMatchObject({ attemptId: "attempt-1", requestId: "request:7", decision: "allow" });
    expect(FORWARDED_RPC_METHODS.has(request!.method)).toBe(true);
    shell.noteActionReply(request!.id, { code: -32603, message: "no live permission relay for attempt attempt-1" });
    expect(state(command)).toMatchObject({ status: "failed", message: "no live permission relay for attempt attempt-1" });
  });

  it.each([
    ["activity:load", "activity.since"],
    ["budget:refresh", "budget.status"],
  ])("%s asks the backend and forwards the reply", (command, method) => {
    const { press } = setup();
    const sent = press(command);
    expect(sent.map((request) => request.method)).toEqual([method]);
    expect(FORWARDED_RPC_METHODS.has(method)).toBe(true);
  });

  it("says an unknown command is not available instead of doing nothing", () => {
    const { press, state } = setup();
    expect(press("no-such-command")).toHaveLength(0);
    expect(state("no-such-command")).toMatchObject({ status: "failed", message: "This action is not available." });
  });
});
