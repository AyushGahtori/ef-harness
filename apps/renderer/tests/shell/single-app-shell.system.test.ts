import { describe, expect, it } from "vitest";
import { auditShellHtml, seriousOrCritical } from "../../src/shell/audit.js";
import { createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { UiLatencyHeartbeatMonitor } from "../../src/shell/heartbeat.js";
import { layoutHoldsCenter, resolveLayout } from "../../src/shell/layout.js";
import { MemoryLatencySink } from "../../src/shell/ports.js";
import { PhaseWorkspaceController } from "../../src/presets/phase-workspace-controller.js";
import { PhaseLayoutPresetManager, PhasePreferenceMemory, type PhaseEnvironment } from "../../src/presets/index.js";
import { createConnectedShell } from "../../src/shell/shell.js";
import type { CenterTabId, DaemonEvent, PhaseId } from "../../src/shell/types.js";
import { CENTER_TABS, PHASES } from "../../src/shell/types.js";

const phases: PhaseId[] = ["discover", "plan", "build", "ship"];
const tabs: CenterTabId[] = CENTER_TABS.map((tab) => tab.id);

const PROJECT = {
  projectId: "kitchen-app",
  workItemId: "work-1",
  workspaceDir: "C:/work/kitchen-app",
  title: "kitchen-app",
  phase: "building",
  stateDbPath: "C:/profile/kitchen-app.db",
  turnCount: 1,
  hasActiveCard: false,
};

/** harnessd sends a changed section as a `state.patch` for the project on screen. */
function patchEvent(seq: number, section: string, value: unknown): DaemonEvent {
  return {
    seq,
    streamEpoch: "epoch-1",
    topic: "state",
    type: "state.patch",
    payload: { projectId: PROJECT.projectId, section, rev: seq, value },
  };
}

function runtimeSection(workers: number): unknown {
  return {
    activeRuntime: "opencode",
    fallbackActive: false,
    fallbackNotice: null,
    binaryPath: null,
    probe: null,
    auth: null,
    activeSessions: Array.from({ length: workers }, (_, index) => ({
      sessionId: `s${index}`,
      taskId: `t${index}`,
      attemptId: `a${index}`,
      mode: "wrapped",
      status: "working",
      pid: index + 1,
    })),
    paused: false,
    stopped: false,
    lastProbedAt: null,
  };
}

function runningShell() {
  return createConnectedShell({
    snapshot: createDaemonSnapshot({
      projectInfo: PROJECT,
      run: "running",
      inbox: [
        { id: "q1", bucket: "needs-you", title: "Pick a database", unread: true },
        { id: "c1", bucket: "chat", title: "Earlier note", unread: true },
        { id: "f1", bucket: "fyi", title: "Cache cleaned", unread: true },
      ],
      spend: {
        active: { kind: "api", connectionLabel: "API", spentUsd: 1.42, capUsd: 10 },
        breakdown: [
          { kind: "api", connectionLabel: "API", spentUsd: 1.42, capUsd: 10 },
          {
            kind: "subscription",
            connectionLabel: "ChatGPT",
            percentOfWindow: 14,
            windowLabel: "5h",
          },
        ],
      },
    }),
  });
}

function buttonTag(html: string, label: string): string {
  const tags = html.match(/<button\b[^>]*>/g) ?? [];
  return tags.find((tag) => tag.includes(`aria-label="${label}"`)) ?? "";
}

describe("single app shell layout", () => {
  it("keeps the four zones, stop, governor, and spend meter stable", () => {
    const { shell } = runningShell();
    const html = shell.renderHtml();
    const model = shell.viewModel();
    expect(html).toContain("<header");
    expect(html).toContain('aria-label="Chat and inbox"');
    expect(html).toContain("<main");
    expect(html).toContain('aria-label="Inspector"');
    expect(html).toContain('aria-label="Composer"');
    expect(html).toContain('data-height="48"');
    expect(html).toContain('data-fixed="true"');
    expect(buttonTag(html, "Stop")).not.toContain("disabled");
    // Nothing has measured the computer yet, so the pill must not claim it is fine.
    expect(html).toContain("Idle");
    expect(html).not.toContain("Green");
    expect(html).toContain("$1.42 / $10");
    expect(model.layout.centerWidthPx).toBeGreaterThanOrEqual(420);
    expect(model.layout.topBarHeightPx).toBe(48);
    expect(html.match(/data-mounted="true"/g)?.length).toBe(tabs.length);
    shell.dispose();
  });

  it("toggles light, dark, and system themes", () => {
    const { shell } = runningShell();
    shell.activate("theme:dark");
    expect(shell.renderHtml()).toContain('data-theme="dark"');
    shell.activate("theme:light");
    expect(shell.renderHtml()).toContain('data-theme="light"');
    shell.activate("theme:system");
    shell.setSystemTheme("dark");
    expect(shell.viewModel().tokens.name).toBe("dark");
    expect(shell.renderHtml()).toContain('data-theme="dark"');
    shell.dispose();
  });

  it("opens a mixed spend breakdown without changing the active currency", () => {
    const { shell } = runningShell();
    expect(shell.viewModel().spendPrimary).toBe("$1.42 / $10");
    shell.activate("toggle-spend");
    const html = shell.renderHtml();
    expect(html).toContain("API: $1.42 / $10");
    expect(html).toContain("ChatGPT: 14% of 5h window");
    shell.dispose();
  });

  it("shows the governor level and its driver", () => {
    const { shell, pressure } = runningShell();
    pressure.set("orange", "RAM low (1.8 GB free)");
    const html = shell.renderHtml();
    expect(html).toContain("Orange");
    expect(html).toContain("RAM low (1.8 GB free)");
    expect(html).toContain('data-level="ORANGE"');
    shell.dispose();
  });

  it("clamps a 1024x768 window by collapsing the older pane", () => {
    const layout = resolveLayout({
      viewportWidth: 1024,
      viewportHeight: 768,
      leftWidthPx: 400,
      leftCollapsed: false,
      leftOpenedAt: 1,
      inspectorWidthPx: 450,
      inspectorCollapsed: false,
      inspectorOpenedAt: 2,
    });
    expect(layout.leftForceCollapsed).toBe(true);
    expect(layout.inspectorOverlay).toBe(false);
    expect(layout.centerWidthPx).toBeGreaterThanOrEqual(420);
    expect(layoutHoldsCenter(layout, 1024)).toBe(true);
  });

  it("uses an inspector overlay when collapsing one pane is not enough", () => {
    const layout = resolveLayout({
      viewportWidth: 700,
      viewportHeight: 768,
      leftWidthPx: 400,
      leftCollapsed: false,
      leftOpenedAt: 1,
      inspectorWidthPx: 450,
      inspectorCollapsed: false,
      inspectorOpenedAt: 2,
    });
    expect(layout.inspectorOverlay).toBe(true);
    expect(layout.centerWidthPx).toBeGreaterThanOrEqual(420);
  });

  it("restores requested pane widths when the window grows again", () => {
    const { shell } = createConnectedShell({ viewport: { width: 1600, height: 900 } });
    shell.dragLeftRail(400);
    shell.dragInspector(450);
    shell.setViewport(1024, 768);
    const narrow = shell.viewModel();
    expect(narrow.layout.centerWidthPx).toBeGreaterThanOrEqual(420);
    expect(narrow.leftRequestedWidthPx).toBe(400);
    expect(narrow.inspectorRequestedWidthPx).toBe(450);
    shell.setViewport(1600, 900);
    const wide = shell.viewModel();
    expect(wide.layout.leftCollapsed).toBe(false);
    expect(wide.layout.inspectorCollapsed).toBe(false);
    expect(wide.layout.centerWidthPx).toBe(1600 - 400 - 450);
    shell.dispose();
  });

  it("clamps dragged widths and persists them per window", () => {
    const { shell, preferences } = createConnectedShell({
      viewport: { width: 1800, height: 1000 },
      windowId: "win-a",
    });
    shell.dragLeftRail(100);
    shell.dragLeftRail(900);
    shell.dragInspector(10);
    shell.dragInspector(2000);
    shell.activate("toggle-inspector");
    expect(shell.viewModel().leftRequestedWidthPx).toBe(420);
    expect(shell.viewModel().inspectorRequestedWidthPx).toBe(480);
    shell.dispose();
    const restored = createConnectedShell({
      preferences,
      windowId: "win-a",
      viewport: { width: 1800, height: 1000 },
    });
    expect(restored.shell.viewModel().leftRequestedWidthPx).toBe(420);
    expect(restored.shell.viewModel().layout.inspectorCollapsed).toBe(true);
    restored.shell.dispose();
  });
});

describe("shell state retention", () => {
  it("keeps composer draft, tab scratch, filter, and scroll across tabs and collapse", () => {
    const { shell } = runningShell();
    shell.setComposerDraft("keep this draft");
    shell.setTabScratch("office", "office-note");
    shell.setRailScroll(120);
    shell.activate("filter:needs-you");
    shell.activate("tab:preview");
    shell.activate("toggle-left");
    shell.activate("toggle-left");
    const model = shell.viewModel();
    expect(model.composerDraft).toBe("keep this draft");
    expect(model.tabScratch.office).toBe("office-note");
    expect(model.leftScrollTop).toBe(120);
    expect(model.railFilter).toBe("needs-you");
    expect(model.centerTab).toBe("preview");
    const html = shell.renderHtml();
    expect(html).toContain("keep this draft");
    expect(html).toContain('data-scratch="office-note"');
    expect(html).toContain('data-scroll-top="120"');
    expect(html).not.toContain("<script>");
    shell.dispose();
  });

  it("counts needs-you separately from FYI unread", () => {
    const { shell } = runningShell();
    const model = shell.viewModel();
    expect(model.needsYouCount).toBe(1);
    expect(model.unreadCount).toBe(2);
    shell.activate("filter:chat");
    expect(shell.renderHtml()).toContain("Earlier note");
    expect(shell.renderHtml()).not.toContain("Pick a database");
    shell.activate("filter:needs-you");
    expect(shell.renderHtml()).toContain("Needs You (1)");
    expect(shell.renderHtml()).toContain("Pick a database");
    shell.dispose();
  });
});

describe("daemon stream", () => {
  it("coalesces a 200 event burst from 50 workers into one frame", () => {
    const connected = runningShell();
    const { shell, client, clock } = connected;
    const before = shell.reactCommitCount;
    shell.daemon.store.noteInput(clock.now());
    const events: DaemonEvent[] = Array.from({ length: 200 }, (_, index) =>
      patchEvent(index + 1, "runtime", runtimeSection(50)),
    );
    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: { stream_epoch: "epoch-1", events },
    });
    expect(clock.pendingFrames()).toBe(1);
    expect(shell.reactCommitCount).toBe(before);
    clock.flush(15);
    expect(shell.daemon.store.commitCount).toBe(1);
    expect(shell.daemon.store.appliedCount).toBe(200);
    expect(shell.daemon.store.lastBatchLatencyMs).toBeLessThan(16);
    expect(shell.daemon.store.lastFlushWorkMs).toBeLessThan(16);
    expect(shell.daemon.store.overBudgetFlushes).toBe(0);
    expect(shell.reactCommitCount).toBe(before + 1);
    expect(shell.viewModel().workerCount).toBe(50);
    expect(shell.stream.resyncCount).toBe(0);
    expect(shell.renderHtml()).toContain('data-worker-count="50"');
    shell.dispose();
  });

  it("resyncs on a new stream epoch without dropping the composer draft", () => {
    const { shell, client } = runningShell();
    shell.setComposerDraft("still typing");
    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: {
        stream_epoch: "epoch-2",
        events: [
          {
            seq: 1,
            streamEpoch: "epoch-2",
            topic: "worker",
            type: "worker.status",
            payload: { id: "ghost", status: "working", detail: "stale" },
          },
        ],
      },
    });
    expect(shell.viewModel().connection).toBe("reconnecting");
    expect(shell.renderHtml()).toMatch(/id="reconnecting-banner"[^>]*>Reconnecting</);
    expect(shell.viewModel().workers.some((worker) => worker.id === "ghost")).toBe(false);
    expect(client.sent.some((message) => "method" in message && message.method === "snapshot.get")).toBe(true);
    expect(buttonTag(shell.renderHtml(), "Stop")).toContain("disabled");
    client.deliver({
      jsonrpc: "2.0",
      method: "snapshot",
      params: {
        snapshot: createDaemonSnapshot({
          asOfSeq: 8,
          streamEpoch: "epoch-2",
          run: "running",
          workers: [{ id: "kept", status: "working", detail: "synced", updatedSeq: 8 }],
        }),
      },
    });
    const model = shell.viewModel();
    expect(model.connection).toBe("live");
    expect(model.composerDraft).toBe("still typing");
    expect(model.workers.map((worker) => worker.id)).toEqual(["kept"]);
    expect(shell.renderHtml()).not.toContain("reconnecting-banner");
    expect(buttonTag(shell.renderHtml(), "Stop")).not.toContain("disabled");
    shell.dispose();
  });

  it("shows the reconnecting banner on disconnect and restores after snapshot", () => {
    const { shell, client } = runningShell();
    shell.setComposerDraft("draft survives");
    client.close();
    expect(shell.renderHtml()).toMatch(/id="reconnecting-banner"[^>]*>Connecting…</);
    expect(buttonTag(shell.renderHtml(), "Pause")).toContain("disabled");
    client.deliver({
      jsonrpc: "2.0",
      method: "snapshot",
      params: {
        snapshot: createDaemonSnapshot({ asOfSeq: 3, streamEpoch: "epoch-9", run: "running" }),
      },
    });
    expect(shell.viewModel().connection).toBe("live");
    expect(shell.viewModel().composerDraft).toBe("draft survives");
    shell.dispose();
  });
});

describe("stop, pause, and keyboard", () => {
  it("fires kernel stop from every phase and center tab in under 100ms", () => {
    const { shell, stop } = runningShell();
    for (const phase of phases) {
      shell.activate(`phase:${phase}`);
      for (const tab of tabs) {
        shell.activate(`tab:${tab}`);
        const before = stop.calls.length;
        const started = performance.now();
        shell.activate("stop");
        expect(performance.now() - started).toBeLessThan(100);
        expect(stop.calls.length).toBe(before + 1);
        const receipt = shell.lastStop;
        expect(receipt?.preservedCheckpoints).toBe(true);
        expect(receipt?.destructive).toBe(false);
        expect(shell.lastStopLatencyMs).toBeLessThan(100);
        expect(shell.stopOverBudget).toBe(false);
        expect(shell.viewModel().run).toBe("stopped");
        shell.activate("resume");
        expect(shell.viewModel().run).toBe("running");
      }
    }
    expect(PHASES).toHaveLength(4);
    shell.dispose();
  });

  it("confirms emergency stop before firing, and resume is one click", () => {
    const { shell, stop, bridge } = runningShell();
    shell.handleKey({ key: "Backspace", ctrl: true, shift: true });
    expect(shell.renderHtml()).toContain("Confirm stop");
    expect(stop.calls).toHaveLength(0);
    shell.activate("confirm-stop");
    expect(stop.calls).toHaveLength(1);
    expect(stop.calls[0]?.source).toBe("shortcut-confirm");
    expect(
      bridge.sent.some(
        (message) =>
          "method" in message &&
          message.method === "build.stop" &&
          "op_id" in message &&
          typeof message.op_id === "string" &&
          message.op_id.length > 0,
      ),
    ).toBe(true);
    expect(buttonTag(shell.renderHtml(), "Resume")).not.toContain("disabled");
    shell.activate("resume");
    expect(shell.viewModel().run).toBe("running");
    shell.dispose();
  });

  it("handles phase, rail, inspector, focus, and escape shortcuts", () => {
    const { shell } = runningShell();
    shell.handleKey({ key: "2", ctrl: true });
    expect(shell.context.phase).toBe("plan");
    shell.handleKey({ key: "3", ctrl: true });
    expect(shell.viewModel().phase).toBe("build");
    shell.handleKey({ key: "4", ctrl: true });
    expect(shell.viewModel().phase).toBe("ship");
    shell.handleKey({ key: "1", ctrl: true });
    expect(shell.viewModel().phase).toBe("discover");
    shell.handleKey({ key: "b", ctrl: true });
    expect(shell.context.leftCollapsed).toBe(true);
    shell.handleKey({ key: "b", ctrl: true });
    expect(shell.context.leftCollapsed).toBe(false);
    shell.handleKey({ key: "i", ctrl: true });
    expect(shell.context.inspectorCollapsed).toBe(true);
    shell.openInspector({ kind: "worker", id: "w1", title: "A0014 · print page" });
    expect(shell.context.inspectorCollapsed).toBe(false);
    shell.activate("toggle-spend");
    shell.handleKey({ key: "Escape" });
    expect(shell.viewModel().spendOpen).toBe(false);
    expect(shell.context.inspectorCollapsed).toBe(false);
    shell.handleKey({ key: "Escape" });
    expect(shell.context.inspectorCollapsed).toBe(true);
    shell.handleKey({ key: ".", ctrl: true });
    expect(shell.context.focusMode).toBe(true);
    shell.focusTablist();
    shell.handleKey({ key: "ArrowRight" });
    expect(shell.context.centerTab).toBe("board");
    shell.handleKey({ key: "ArrowLeft" });
    expect(shell.context.centerTab).toBe("office");
    shell.handleKey({ key: " ", ctrl: true });
    expect(shell.viewModel().dictating).toBe(true);
    expect(shell.viewModel().focusId).toBe("composer-input");
    shell.dispose();
  });
});

describe("accessibility, heartbeat, and security", () => {
  it("passes the axe-core serious and critical audit in light and dark themes", () => {
    const { shell } = runningShell();
    const light = auditShellHtml(shell.renderHtml());
    expect(light.tool).toBe("axe-core");
    expect(light.version.length).toBeGreaterThan(0);
    expect(seriousOrCritical(light)).toEqual([]);
    shell.activate("theme:dark");
    shell.openInspector({ kind: "diff", id: "d1", title: "Chosen diff" });
    shell.activate("toggle-spend");
    const dark = auditShellHtml(shell.renderHtml());
    expect(seriousOrCritical(dark)).toEqual([]);
    shell.dispose();
  });

  it("reports UI latency at 1Hz only while the document is visible", () => {
    const sink = new MemoryLatencySink();
    const monitor = new UiLatencyHeartbeatMonitor(sink);
    monitor.noteSample(4, 0, false);
    monitor.noteSample(8, 500, false);
    expect(sink.samples).toHaveLength(0);
    monitor.noteSample(10, 1000, false);
    expect(sink.samples).toHaveLength(1);
    expect(sink.samples[0]?.p95Ms).toBe(10);
    monitor.noteSample(12, 2000, false);
    expect(sink.samples).toHaveLength(2);

    const hiddenSink = new MemoryLatencySink();
    const hidden = new UiLatencyHeartbeatMonitor(hiddenSink);
    hidden.noteSample(30, 0, true);
    hidden.noteSample(30, 1500, true);
    expect(hiddenSink.samples).toHaveLength(0);

    const connected = runningShell();
    connected.clock.documentHidden = true;
    connected.shell.daemon.store.noteInput(0);
    connected.client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: { stream_epoch: "epoch-1", events: [patchEvent(1, "runtime", runtimeSection(1))] },
    });
    connected.clock.flush(15);
    expect(connected.sink.samples).toHaveLength(0);
    expect(connected.shell.viewModel().workerCount).toBe(1);
    connected.shell.dispose();
  });

  it("stores uppercase governor pressure and shares preset plus canvas state", () => {
    const { shell, client, clock } = runningShell();
    const controller = PhaseWorkspaceController.open({
      shell: shell.context,
      phase: "plan",
      environment: () => ({
        projectId: "kitchen-app",
        prefersReducedMotion: false,
        governorLevel: "green",
        selection: null,
      }),
    });
    expect(shell.context.currentPhase()).toBe("plan");
    expect(shell.context.phase).toBe("plan");
    expect(controller.snapshot().phase).toBe("plan");
    shell.context.writeCanvas({ x: 12, y: 4, zoom: 1.5, filters: ["open"] });
    expect(shell.context.readCanvas()).toEqual({ x: 12, y: 4, zoom: 1.5, filters: ["open"] });
    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: {
        stream_epoch: "epoch-1",
        events: [patchEvent(1, "governor", { level: "YELLOW", thinkingCap: 4, executionCap: 2 })],
      },
    });
    clock.flush(15);
    expect(shell.viewModel().governor).toEqual({ level: "YELLOW", driver: "2 tasks at once" });
    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: {
        stream_epoch: "epoch-1",
        events: [patchEvent(2, "governor", { level: "RED", thinkingCap: 1, executionCap: 1 })],
      },
    });
    clock.flush(15);
    expect(shell.viewModel().governor.level).toBe("RED");
    shell.dispose();
  });

  it("keeps Connections in a small card and shows Update only when the checkout is behind", () => {
    const { shell } = runningShell();
    expect(shell.renderHtml()).not.toContain('data-popover="settings"');
    expect(shell.renderHtml()).toContain('data-zone="center"');
    expect(shell.renderHtml()).not.toContain('data-command="apply-update"');
    shell.activate("open-settings");
    const open = shell.renderHtml();
    expect(open).toContain('data-overlay="card"');
    expect(open).toContain('aria-modal="false"');
    expect(open).toContain("width:320px");
    expect(open).toContain('aria-label="Provider"');
    expect(open).toContain('aria-label="Provider API key"');
    expect(open).toContain('aria-label="Save API key"');
    expect(open).toContain('data-zone="center"');
    expect(open).not.toContain("bottom:0");
    expect(open).not.toContain("left:0");
    shell.activate("close-settings");
    expect(shell.renderHtml()).not.toContain('data-popover="settings"');
    shell.activate("open-settings");
    shell.activate("open-settings");
    expect(shell.renderHtml()).not.toContain('data-popover="settings"');
    shell.noteUpdateStatus({ phase: "behind", behind: 2, message: "2 commits behind origin/feature" });
    expect(shell.renderHtml()).toContain('data-command="apply-update"');
    expect(shell.renderHtml()).toContain(">Update<");
    shell.noteUpdateStatus({ phase: "offline" });
    expect(shell.renderHtml()).not.toContain('data-command="apply-update"');
    shell.noteUpdateStatus({ phase: "error", message: "Update downloaded, but the build failed." });
    expect(shell.renderHtml()).toContain(">Retry update<");
    shell.dispose();
  });

  it("sends composer text into the chat list and keeps the live controls responding", () => {
    const { shell, client, clock } = runningShell();
    expect(shell.sendComposer("   ")).toBe(false);
    expect(shell.viewModel().composerDraft).toBe("   ");
    expect(shell.sendComposer("  HI  ")).toBe(true);
    expect(shell.viewModel().composerDraft).toBe("");
    expect(shell.renderHtml()).toContain("You: HI");
    expect(shell.renderHtml()).toContain("Sending...");
    const sent = client.sent.find((message) => message.method === "chat.send");
    expect(sent && "params" in sent ? sent.params : null).toMatchObject({
      project: "kitchen-app",
      target: null,
      text: "HI",
      clauses: [],
    });
    expect(sent && "op_id" in sent ? sent.op_id : "").toBe("chat-9001");
    shell.noteChatSend({ message: "Bearer sk-secret failed" });
    expect(shell.renderHtml()).toContain("You: HI");
    expect(shell.renderHtml()).toContain("The message could not be sent.");
    expect(shell.renderHtml()).not.toContain("Sending...");
    expect(shell.renderHtml()).not.toContain("sk-secret");
    shell.noteChatSend({
      accepted: true,
      messages: [
        { id: "user-1", role: "user", text: "HI" },
        { id: "assistant-1", role: "assistant", text: "Hello" },
      ],
    });
    expect(shell.renderHtml()).toContain("You: HI");
    expect(shell.renderHtml()).toContain("Hello");
    expect(shell.renderHtml()).not.toContain("The message could not be sent.");

    shell.activate("phase:plan");
    expect(shell.viewModel().phase).toBe("plan");
    shell.activate("tab:board");
    expect(shell.viewModel().centerTab).toBe("board");
    shell.activate("theme:dark");
    expect(shell.viewModel().themePreference).toBe("dark");
    expect(shell.renderHtml()).toContain('data-theme="dark"');
    shell.activate("filter:chat");
    expect(shell.viewModel().railFilter).toBe("chat");
    expect(shell.renderHtml()).toContain("You: HI");
    expect(shell.renderHtml()).not.toContain("Pick a database");
    shell.activate("filter:all");
    shell.activate("open-settings");
    expect(shell.viewModel().settingsOpen).toBe(true);
    shell.activate("close-settings");
    expect(shell.viewModel().settingsOpen).toBe(false);
    shell.activate("toggle-focus");
    expect(shell.viewModel().focusMode).toBe(true);
    shell.activate("toggle-spend");
    expect(shell.viewModel().spendOpen).toBe(true);
    shell.activate("dictate");
    expect(shell.viewModel().dictating).toBe(true);
    shell.activate("pause");
    // The run reads "paused" only when the backend says so, never on the press.
    expect(shell.viewModel().run).toBe("running");
    client.deliver({
      jsonrpc: "2.0",
      method: "events.batch",
      params: {
        stream_epoch: "epoch-1",
        events: [{ seq: 1, streamEpoch: "epoch-1", topic: "build", type: "build.paused", payload: {}, ephemeral: true }],
      },
    });
    clock.flush();
    expect(shell.viewModel().run).toBe("paused");
    shell.activate("resume");
    expect(shell.viewModel().run).toBe("running");
    shell.activate("stop");
    expect(shell.viewModel().run).toBe("stopped");
    expect(shell.applyKey({ key: "2", ctrl: true })).toBe(true);
    expect(shell.viewModel().phase).toBe("plan");
    expect(shell.applyKey({ key: "a" })).toBe(false);

    client.deliver({
      jsonrpc: "2.0",
      method: "snapshot",
      params: {
        snapshot: createDaemonSnapshot({
          run: "stopped",
          inbox: [{ id: "q-keep", bucket: "needs-you", title: "Still here", unread: true }],
        }),
      },
    });
    expect(shell.viewModel().inbox.map((item) => item.title)).toContain("You: HI");
    expect(shell.viewModel().inbox.map((item) => item.title)).toContain("Still here");
    client.deliver({
      jsonrpc: "2.0",
      method: "snapshot",
      params: {
        snapshot: createDaemonSnapshot({
          run: "stopped",
          inbox: [{ id: "user-9", bucket: "chat", title: "You: saved", unread: false }],
        }),
      },
    });
    expect(shell.renderHtml()).toContain("You: saved");
    expect(shell.renderHtml()).not.toContain("You: HI");
    shell.dispose();
  });
});

describe("single app shell: Build opens on the Reef (P2.4)", () => {
  const environment = (overrides: Partial<PhaseEnvironment> = {}): PhaseEnvironment => ({
    projectId: "kitchen-app",
    prefersReducedMotion: false,
    governorLevel: "green",
    selection: null,
    ...overrides,
  });

  it("the default Build preset shows the Swarm tab (the Reef panel), and a remembered Office or Board choice shows its own tab", () => {
    const { shell } = runningShell();
    const presets = new PhaseLayoutPresetManager({ memory: new PhasePreferenceMemory() });

    shell.context.applyPreset(presets.apply("build", environment()), "user-switch");
    expect(shell.context.centerTab).toBe("swarm");

    presets.setBuildTab("kitchen-app", "office");
    shell.context.applyPreset(presets.apply("build", environment()), "user-switch");
    expect(shell.context.centerTab).toBe("office");

    presets.setBuildTab("kitchen-app", "board");
    shell.context.applyPreset(presets.apply("build", environment()), "user-switch");
    expect(shell.context.centerTab).toBe("board");
    shell.dispose();
  });

  it("under governor pressure Build falls back to the Board tab rather than the Reef", () => {
    const { shell } = runningShell();
    const presets = new PhaseLayoutPresetManager();

    shell.context.applyPreset(presets.apply("build", environment({ governorLevel: "red" })), "user-switch");
    expect(shell.context.centerTab).toBe("board");
    shell.dispose();
  });
});
