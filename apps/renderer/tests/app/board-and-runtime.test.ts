import type { RuntimeSnapshotSection } from "@ef-harness/shared-contracts";
import { describe, expect, it } from "vitest";
import type { BoardCockpitBindOptions } from "../../src/cockpit/board/board-cockpit-view.js";
import { boardSnapshotFromPayload } from "../../src/cockpit/board/apply-projection.js";
import { renderBoardSnapshotHtml } from "../../src/cockpit/board/live-board-surface.js";
import type { StateDbBoardRow } from "../../src/cockpit/board/state-db-adapter.js";
import type { ThreePoolCapacitySnapshot } from "../../src/cockpit/board/types.js";
import { ConnectionsManagementScreen } from "../../src/connections/screen.js";
import { renderConnectionsHtml } from "../../src/connections/screen-view.js";
import { renderShipRuntimeStatus } from "../../src/connections/ship-runtime-view.js";
import { NO_PREVIEW_MESSAGE, previewSurface } from "../../src/preview/host/preview-surface.js";
import { ManualClock } from "../../src/shell/clock.js";
import { BoardDaemonStore, DaemonStore, createDaemonSnapshot } from "../../src/shell/daemon-store.js";
import { recordedPorts } from "../cockpit-board/fixtures.js";

const CAPACITY: ThreePoolCapacitySnapshot = {
  thinkingUsed: 8,
  thinkingCapacity: 12,
  runSlotsUsed: 2,
  runSlotsCapacity: 2,
  verifierRunSlots: 1,
  workerRunSlots: 1,
  runSlotQueueDepth: 2,
  mergeQueueIdle: true,
  mergeQueueDetail: "",
};

function bind(): BoardCockpitBindOptions {
  const ports = recordedPorts();
  return {
    inspector: ports.inspector,
    actions: ports.actions,
    health: ports.health,
    theme: "light",
    viewportHeightPx: 960,
    overscanPx: 0,
  };
}

function stateRow(overrides: Partial<StateDbBoardRow> = {}): StateDbBoardRow {
  return {
    task: "T07",
    feature: "F-Core",
    state: "CODING",
    level: "Mid",
    holder_attempt: null,
    submission_pending: 0,
    title: "Print the page",
    agent_id: "A0014",
    connection_id: "local",
    connection_label: "Local",
    provider_id: "local",
    holds: [],
    open_inbox_item: null,
    inbox_need: null,
    inbox_blocked_tasks: [],
    blocked_by: [],
    merge_behind_count: null,
    merge_behind_label: null,
    activity: "none",
    reviewer: null,
    pool_phase: null,
    run_slot: null,
    run_slot_capacity: null,
    queue_position: null,
    queue_blocker: null,
    running_command: null,
    elapsed_seconds: null,
    verify_flow: null,
    retry: null,
    retry_max: null,
    hint: null,
    status_event: null,
    requirement_count: 1,
    updated_at_ms: 0,
    accepted_label: null,
    spend_label: null,
    ...overrides,
  };
}

/** The `sections.board` document the daemon writes into the snapshot. */
const BOARD_DOCUMENT = {
  revision: 4,
  capacity: CAPACITY,
  tasks: [
    stateRow({ task: "T07", state: "CODING", pool_phase: "thinking", holder_attempt: "attempt-7" }),
    stateRow({ task: "T08", state: "READY", title: "Add a menu" }),
    stateRow({
      task: "T09",
      state: "PARKED",
      title: "Wire the settings",
      holds: [{ reason: "user_pause", source: "steering", summary: "Held while you answered" }],
    }),
  ],
};

const FALLBACK_RUNTIME: RuntimeSnapshotSection = {
  activeRuntime: "worker-loop",
  fallbackActive: true,
  fallbackNotice: "OpenCode not found; falling back to @ef-harness/worker-loop.",
  binaryPath: "/usr/local/bin/opencode",
  probe: {
    installed: true,
    version: "0.97.1",
    supportsAcp: true,
    trust: "conformance_verified",
    status: "ready",
    compliant: true,
    gateReason: "ok",
    message: "OpenCode 0.97.1 is ready",
  },
  auth: { signedIn: true, provider: "deepseek", source: "injected" },
  activeSessions: [
    {
      sessionId: "sess-1",
      taskId: "T07",
      attemptId: "attempt-7",
      mode: "wrapped",
      status: "running",
      pid: 4242,
    },
  ],
  paused: false,
  stopped: false,
  lastProbedAt: 1_700_000_000_000,
};

const EMPTY_RUNTIME: RuntimeSnapshotSection = {
  activeRuntime: "none",
  fallbackActive: false,
  fallbackNotice: null,
  binaryPath: null,
  probe: null,
  auth: null,
  activeSessions: [],
  paused: false,
  stopped: false,
  lastProbedAt: null,
};

describe("Board tab", () => {
  it("projects the daemon board document into live lanes, holds and capacity", () => {
    const snapshot = boardSnapshotFromPayload(BOARD_DOCUMENT);
    expect(snapshot).not.toBeNull();
    if (snapshot === null) throw new Error("the board document did not project");
    expect(snapshot.revision).toBe(4);
    expect(snapshot.tasks).toHaveLength(3);

    const html = renderBoardSnapshotHtml(snapshot, bind());
    expect(html).toContain('data-task-card="true" data-task-id="T07" data-lane="working"');
    expect(html).toContain('data-sub-badge="thinking"');
    expect(html).toContain('data-task-card="true" data-task-id="T08" data-lane="queued"');
    expect(html).toContain('data-task-card="true" data-task-id="T09" data-lane="held"');
    expect(html).toContain('data-hold="true"');
    expect(html).toContain("Held: paused");
    expect(html).toContain("Held while you answered");
    expect(html).toContain('data-capacity-header="true"');
    expect(html).toContain("Thinking: 8/12");
    expect(html).toContain("Run slots: 2/2");
    expect(html).toContain("2 queued");
  });

  it("renders the board the daemon store hydrated from a live snapshot", () => {
    const store = new DaemonStore({ clock: new ManualClock(), initial: createDaemonSnapshot() });
    store.hydrate(createDaemonSnapshot({ board: BOARD_DOCUMENT }));
    const boardStore = new BoardDaemonStore(store);
    expect(boardStore.getSnapshot().revision).toBe(4);
    const html = renderBoardSnapshotHtml(boardStore.getSnapshot(), bind());
    expect(html).toContain('data-task-card="true" data-task-id="T07" data-lane="working"');
    expect(html).toContain('data-task-card="true" data-task-id="T09" data-lane="held"');
    expect(html).toContain("Thinking: 8/12");
  });

  it("renders empty lanes rather than tasks when the store has no board document", () => {
    expect(boardSnapshotFromPayload(null)).toBeNull();
    expect(boardSnapshotFromPayload({ revision: 1, tasks: [{ task: "T1" }], capacity: CAPACITY })).toBeNull();
    const html = renderBoardSnapshotHtml({ revision: 0, tasks: [], capacity: CAPACITY }, bind());
    expect(html).toContain('data-mounted-cards="0"');
    expect(html).toContain("Thinking: 8/12");
    expect(html).not.toContain("data-task-card");
  });
});

describe("Ship tab runtime block", () => {
  it("shows the fallback notice, the probe receipt, the provider key and the sessions", () => {
    const html = renderShipRuntimeStatus(FALLBACK_RUNTIME);
    expect(html).toContain('data-runtime="worker-loop"');
    expect(html).toContain('data-fallback="true"');
    expect(html).toContain("falling back to @ef-harness/worker-loop");
    expect(html).toContain('data-runtime-probe="true" data-probe-status="ready" data-probe-trust="conformance_verified"');
    expect(html).toContain("<dd data-probe-version>0.97.1</dd>");
    expect(html).toContain("<dd data-probe-trust-value>conformance_verified</dd>");
    expect(html).toContain("<dd data-probe-status-value>ready</dd>");
    expect(html).toContain('data-probe-acp="true"');
    expect(html).toContain("OpenCode 0.97.1 is ready");
    expect(html).toContain("Binary: <code>/usr/local/bin/opencode</code>");
    expect(html).toContain('data-provider="connected"');
    expect(html).toContain("Provider: deepseek (key injected)");
    expect(html).toContain('data-sessions="1"');
    expect(html).toContain('data-session-id="sess-1"');
    expect(html).toContain('data-session-task="T07"');
  });

  it("keeps probing available before any receipt exists", () => {
    const html = renderShipRuntimeStatus(null);
    expect(html).toContain("Runtime: not probed yet");
    expect(html).toContain('data-runtime-probe="none"');
    expect(html).toContain("No runtime probe yet");
    expect(html).toContain('data-provider="unknown"');
    expect(html).toContain("not checked yet");
    expect(html).toContain('data-sessions="0"');
  });
});

describe("Provider and preview empty states", () => {
  it("states the missing provider and the idle runtime instead of an empty area", () => {
    const html = renderShipRuntimeStatus(EMPTY_RUNTIME);
    expect(html).toContain('data-runtime="none"');
    expect(html).toContain('data-fallback="false"');
    expect(html).toContain('data-provider="none"');
    expect(html).toContain("No provider connected");
    expect(html).toContain('data-sessions="0"');
    expect(html).toContain("No coding sessions running");
    expect(html).not.toContain('data-session-id=');
  });

  it("states that no provider is connected in the connections health area", () => {
    const model = new ConnectionsManagementScreen({ width: 1280, theme: "light" }).snapshot();
    expect(model.rows).toEqual([]);
    const html = renderConnectionsHtml(model);
    expect(html).toContain('data-connections-empty="true"');
    expect(html).toContain("No provider connected");
  });

  it("shows the empty preview instead of a webview at a placeholder address", () => {
    const surface = previewSurface({ projectId: "m1", runtime: EMPTY_RUNTIME, previewUrl: null });
    expect(surface.live).toBe(false);
    expect(surface.attributes["data-webview"]).toBe("false");
    expect(surface.attributes["data-preview-state"]).toBe("empty");
    expect(surface.attributes["data-partition"]).toBe("persist:ef-preview-m1");
    expect(surface.attributes["data-preview-title"]).toBe("Live Preview");
    expect(surface.markup).toContain(NO_PREVIEW_MESSAGE);
    expect(surface.markup).toContain("No preview yet");
    expect(surface.markup).not.toContain("data-preview-live");
    expect(surface.markup).not.toContain("127.0.0.1:9");
  });

  it("keeps the partition and webview attributes once the daemon publishes a preview URL", () => {
    const surface = previewSurface({
      projectId: "m1",
      runtime: FALLBACK_RUNTIME,
      previewUrl: "http://127.0.0.1:41021/",
    });
    expect(surface.live).toBe(true);
    expect(surface.attributes["data-webview"]).toBe("true");
    expect(surface.attributes["data-preview-state"]).toBe("live");
    expect(surface.attributes["data-partition"]).toBe("persist:ef-preview-m1");
    expect(surface.attributes["data-preview-url"]).toBe("http://127.0.0.1:41021/");
    expect(surface.markup).toContain("http://127.0.0.1:41021/");
    expect(surface.markup).toContain('data-preview-pending="true"');
    expect(surface.markup).toContain("1 coding session running");
  });

  it("falls back to the empty state when a preview URL is not an http origin", () => {
    const surface = previewSurface({ projectId: "m1", runtime: null, previewUrl: "about:blank" });
    expect(surface.live).toBe(false);
    expect(surface.attributes["data-webview"]).toBe("false");
    expect(surface.markup).toContain(NO_PREVIEW_MESSAGE);
  });
});
