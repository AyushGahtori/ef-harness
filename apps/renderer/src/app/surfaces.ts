import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import floorPlanText from "../../assets/office/floorplan-v1.tmj";
import { renderCanvasSurface } from "../canvas/graph/canvas-surface.js";
import { InteractiveArchitectureCanvas } from "../canvas/graph/interactive-architecture-canvas.js";
import {
  MemoryGraphEventStream,
  MemoryKnowledgeGraphRepo,
  defaultCanvasFilters,
  defaultViewport,
} from "../canvas/graph/local-ports.js";
import type { CanvasLayoutPersistencePort, ShellLayoutContextPort } from "../canvas/graph/ports.js";
import { SavedNodePositionStore } from "../canvas/graph/saved-node-position-store.js";
import type { CanonicalGraphNode, SavedLayoutPosition, ShellLayoutCanvasSlice } from "../canvas/graph/types.js";
import { BoardCockpitView } from "../cockpit/board/board-cockpit-view.js";
import type {
  BoardHealthSignalPort,
  BoardQuickActionPort,
  ThreePoolCapacitySnapshot,
  WorkerInspectorPort,
} from "../cockpit/board/types.js";
import { BoardHealthSignalEngine } from "../cockpit/health/engine.js";
import { CalmInboxPanel } from "../cockpit/inbox/panel.js";
import type { VChild, VNode } from "../cockpit/inbox/types.js";
import { WorkerInspectorPanel } from "../cockpit/inspector/panel.js";
import type { InspectorElement } from "../cockpit/inspector/elements.js";
import type {
  ArtifactHandoffStore,
  BinaryStreamClient,
  DiffRangeChunk,
  InspectorShellPort,
  InspectorTaskCatalog,
  KnowledgePacketSlicerManifestPort,
  LogByteChunk,
  LogLocation,
  ScreenshotChunk,
  SeekableZstdLogReader,
} from "../cockpit/inspector/ports.js";
import type { InspectorTaskSnapshot, PinnedBrief } from "../cockpit/inspector/types.js";
import { renderConnectionsHtml } from "../connections/screen-view.js";
import { ConnectionsManagementScreen } from "../connections/screen.js";
import { diagnosticsHealthSlot } from "../diagnostics/mount.js";
import { OfficeView, governorPressureFromShell } from "../office/a11y/index.js";
import type { MediaQueryPort, PixiTickerPort } from "../office/a11y/types.js";
import { OfficeCameraController } from "../office/renderer/office-camera-controller.js";
import { TiledFloorPlanLoader } from "../office/renderer/tiled-floor-plan-loader.js";
import { PhaseLayoutPresetManager } from "../presets/phase-layout-preset-manager.js";
import type { PhaseEnvironment } from "../presets/types.js";
import { IsolatedPreviewWebviewHost } from "../preview/host/isolated-preview-webview-host.js";
import { createHostClock } from "../shell/clock.js";
import { createDaemonSnapshot } from "../shell/daemon-store.js";
import { h } from "../shell/dom.js";
import { MemoryLatencySink, MemoryPressureHysteresis } from "../shell/ports.js";
import { MemoryPreferenceStore } from "../shell/preferences.js";
import { SingleAppShell } from "../shell/shell.js";
import type { ShellSlotRegistry, ShellViewModel } from "../shell/types.js";
import { escapeHtml } from "./escape.js";
import { LivePreloadPort, type FramePort } from "./live-port.js";
import { renderRuntimeStatus, renderSpecPlanSurface, renderWelcomeBackPanel } from "./plan-surface.js";

const CAPACITY: ThreePoolCapacitySnapshot = {
  thinkingUsed: 0,
  thinkingCapacity: 12,
  runSlotsUsed: 0,
  runSlotsCapacity: 2,
  verifierRunSlots: 0,
  workerRunSlots: 0,
  runSlotQueueDepth: 0,
  mergeQueueIdle: true,
  mergeQueueDetail: "",
};

const DISCOVERY_NODE: CanonicalGraphNode = {
  id: "discover-root",
  kind: "project",
  title: "Discovery",
  text: "Discover the product",
  basis: "explicit",
  status: "active",
  phase: "discover",
  feature: null,
  fields: {},
  taskBadge: null,
  agentId: null,
  brownfieldLayer: null,
  skeletonLocked: false,
  hasConflict: false,
};

const ENVIRONMENT: PhaseEnvironment = {
  projectId: "m1",
  prefersReducedMotion: false,
  governorLevel: "green",
  selection: null,
};

export interface MountedProductShell {
  readonly shell: SingleAppShell;
  readonly live: LivePreloadPort;
}

export function createProductShell(port: FramePort, onActivity: () => void): MountedProductShell {
  const live = new LivePreloadPort();
  live.onActivity = onActivity;
  live.attach(port);
  const clock = createHostClock({
    now: () => {
      const performance = (globalThis as { performance?: { now?: () => number } }).performance;
      return performance?.now?.() ?? Date.now();
    },
    hidden: () => {
      const document = (globalThis as { document?: { hidden?: boolean } }).document;
      return document?.hidden === true;
    },
    requestAnimationFrame: (callback) => {
      const host = globalThis as { requestAnimationFrame?: (cb: (time: number) => void) => number };
      return host.requestAnimationFrame?.(callback) ?? 0;
    },
    cancelAnimationFrame: (id) => {
      const host = globalThis as { cancelAnimationFrame?: (handle: number) => void };
      host.cancelAnimationFrame?.(id);
    },
  });
  const pressure = new MemoryPressureHysteresis();
  const preferences = new MemoryPreferenceStore();
  const shell = new SingleAppShell({
    windowId: "main",
    clock,
    client: live,
    bridge: live,
    pressure,
    heartbeatSink: new MemoryLatencySink(),
    preferences,
    initialSnapshot: createDaemonSnapshot({
      project: { id: "m1", name: "EF Harness", branch: "harness/integration" },
      streamEpoch: "1",
    }),
    viewport: { width: 1280, height: 800 },
    systemTheme: "light",
    projects: [{ id: "m1", name: "EF Harness", branch: "harness/integration" }],
  });
  shell.stream.requestSnapshot();
  const slots = mountSlots(shell, pressure);
  shell.registerSlots(slots);
  shell.openInspector({ kind: "worker", id: "m1-worker", title: "Worker" });
  return { shell, live };
}

function mountSlots(shell: SingleAppShell, pressure: MemoryPressureHysteresis): ShellSlotRegistry {
  const presets = new PhaseLayoutPresetManager();
  const discovery = presets.apply("discover", ENVIRONMENT);
  const boardInspector: WorkerInspectorPort = {
    open() {
      return;
    },
  };
  const boardActions: BoardQuickActionPort = {
    perform() {
      return;
    },
  };
  const boardHealth: BoardHealthSignalPort = { signalsFor: () => [] };
  const board = new BoardCockpitView({
    tasks: [],
    capacity: CAPACITY,
    inspector: boardInspector,
    actions: boardActions,
    health: boardHealth,
    theme: "light",
    viewportHeightPx: 800,
    overscanPx: 0,
  });
  const health = new BoardHealthSignalEngine({ liveClock: false });
  const inbox = new CalmInboxPanel({ projectId: "m1" });
  const plan = new TiledFloorPlanLoader().loadFromText(floorPlanText);
  const office = new OfficeView({
    plan,
    pressure: governorPressureFromShell(pressure),
    layout: shell.context,
    presets,
    environment: ENVIRONMENT,
    board,
    health,
    inspector: boardInspector,
    inbox,
    camera: new OfficeCameraController({ viewportWidthPx: 1280, viewportHeightPx: 800, plan }),
    pixi: new IdlePixiTicker(),
    media: new StillMedia(),
  });
  office.start();
  const canvas = mountCanvas();
  const preview = new IsolatedPreviewWebviewHost({
    projectId: "m1",
    previewUrl: "http://127.0.0.1:9/preview",
  });
  const connections = new ConnectionsManagementScreen({ width: 1280, theme: "light" });
  const inspector = new WorkerInspectorPanel(idleInspectorDeps());
  const diagnostics = diagnosticsHealthSlot();
  const described = preview.describe();
  return {
    phasePreset: {
      ownerTask: "Task 123",
      hintsFor: () => ({ centerTab: "office" }),
    },
    inbox: {
      ownerTask: "Task 127",
      render: () =>
        htmlSection("calm-inbox", vnodeHtml(inbox.render()), {
          "data-readiness": String(discovery.leftRail.honestReadinessCount ?? 0),
        }),
    },
    inspector: {
      worker: {
        ownerTask: "Task 126",
        render: () => htmlSection("worker-inspector", inspectorHtml(inspector.view())),
      },
    },
    center: {
      office: {
        ownerTask: "Task 162",
        render: (model) =>
          createElement(
            "div",
            null,
            welcomeBackHtml(model),
            htmlSection(
              "discovery",
              `<p>${escapeHtml(discovery.leftRail.stageChip ?? "Discover")}</p><ul>${discovery.leftRail.sections
                .map((section) => `<li>${escapeHtml(section)}</li>`)
                .join("")}</ul>`,
            ),
            htmlSection("office-view", office.coordinator.renderMirrorHtml()),
          ),
      },
      "spec-plan": {
        ownerTask: "Task 159",
        render: (model) =>
          createElement(
            "div",
            { "data-tab": "spec-plan" },
            welcomeBackHtml(model),
            htmlSection("spec-plan", renderSpecPlanSurface(model)),
          ),
      },
      board: {
        ownerTask: "Task 124",
        render: () => htmlSection("board-cockpit", board.renderHtml()),
      },
      canvas: {
        ownerTask: "Task 153",
        render: () => canvasSlot(canvas),
      },
      preview: {
        ownerTask: "Task 160",
        render: () =>
          h(
            "section",
            {
              "data-surface": "app-preview",
              "data-partition": preview.partition,
              "data-preview-title": described.title,
              "data-webview": described.webviewMounted ? "true" : "false",
            },
            "App preview",
          ),
      },
      ship: {
        ownerTask: "Task 178",
        render: (model) =>
          createElement(
            "div",
            { "data-tab": "ship" },
            htmlSection(
              "runtime",
              `${renderRuntimeStatus(model.runtime)}<button type="button" data-command="runtime-probe">Probe coding runtime</button>`,
            ),
            htmlSection("connections", renderConnectionsHtml(connections.snapshot())),
          ),
      },
      diagnostics: {
        ownerTask: diagnostics.ownerTask,
        render: (model) =>
          createElement(
            "div",
            { "data-surface": "diagnostics" },
            diagnostics.render(model),
          ),
      },
    },
  };
}

function mountCanvas(): InteractiveArchitectureCanvas {
  const canvas = new InteractiveArchitectureCanvas({
    graph: new MemoryKnowledgeGraphRepo([DISCOVERY_NODE], []),
    events: new MemoryGraphEventStream(),
    shell: new MemoryCanvasShell(),
    positions: new SavedNodePositionStore(new MemoryLayoutPersistence()),
    useLayoutWorker: false,
  });
  canvas.reproject();
  return canvas;
}

function canvasSlot(canvas: InteractiveArchitectureCanvas): ReactNode {
  const snapshot = canvas.readSnapshot();
  const count = snapshot?.nodes.length ?? 0;
  let markup = "<p>Architecture canvas</p>";
  if (snapshot) {
    try {
      markup = renderToStaticMarkup(renderCanvasSurface(snapshot));
    } catch {
      markup = "<p>Architecture canvas</p>";
    }
  }
  return htmlSection("canvas", markup, { "data-nodes": String(count) });
}

function htmlSection(
  surface: string,
  markup: string,
  extra: Readonly<Record<string, string>> = {},
): ReactNode {
  return createElement("section", {
    "data-surface": surface,
    ...extra,
    dangerouslySetInnerHTML: { __html: markup },
  });
}

function welcomeBackHtml(model: ShellViewModel): ReactNode {
  const markup = renderWelcomeBackPanel(model.welcomeBack);
  return markup.length === 0 ? null : htmlSection("welcome-back-gate", markup);
}

class MemoryCanvasShell implements ShellLayoutContextPort {
  private slice: ShellLayoutCanvasSlice = {
    viewport: defaultViewport(),
    filters: defaultCanvasFilters(),
  };

  readCanvas(): ShellLayoutCanvasSlice {
    return this.slice;
  }

  writeCanvas(slice: Partial<ShellLayoutCanvasSlice>): void {
    this.slice = {
      viewport: slice.viewport ?? this.slice.viewport,
      filters: slice.filters ?? this.slice.filters,
    };
  }

  hasSavedSession(): boolean {
    return true;
  }
}

class MemoryLayoutPersistence implements CanvasLayoutPersistencePort {
  private rows: SavedLayoutPosition[] = [];

  loadAll(viewLevel: number): readonly SavedLayoutPosition[] {
    return this.rows.filter((row) => row.viewLevel === viewLevel);
  }

  upsert(row: SavedLayoutPosition): void {
    this.rows = this.rows.filter((item) => item.nodeId !== row.nodeId || item.viewLevel !== row.viewLevel);
    this.rows.push(row);
  }

  clearUnpinned(viewLevel: number): void {
    this.rows = this.rows.filter((row) => row.viewLevel !== viewLevel || row.pinnedByUser);
  }

  clearLevel(viewLevel: number): void {
    this.rows = this.rows.filter((row) => row.viewLevel !== viewLevel);
  }
}

class IdlePixiTicker implements PixiTickerPort {
  running = false;
  frameCount = 0;

  stop(): void {
    this.running = false;
  }

  start(): void {
    this.running = true;
  }
}

class StillMedia implements MediaQueryPort {
  prefersReducedMotion(): boolean {
    return false;
  }

  forcedColorsActive(): boolean {
    return false;
  }
}

function idleInspectorDeps(): {
  catalog: InspectorTaskCatalog;
  slicer: KnowledgePacketSlicerManifestPort;
  handoffs: ArtifactHandoffStore;
  binary: BinaryStreamClient;
  logs: SeekableZstdLogReader;
  shell: InspectorShellPort;
} {
  const brief: PinnedBrief = {
    sliceSha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    taskId: "m1",
    nodeVersions: {},
    mustTokens: 0,
    shouldTokens: 0,
    couldTokens: 0,
    requirements: [],
    rules: [],
    skills: [],
    writeScope: [],
    pulls: [],
    goal: "Discover the product",
  };
  const snapshot: InspectorTaskSnapshot = {
    identity: {
      agentId: "local",
      title: "Worker",
      model: "local",
      connection: "local",
      level: "Mid",
      elapsedMs: 0,
      spendMicroUsd: 0,
      lane: "Queued",
      holdReason: null,
      phase0GateOpen: false,
      waitingOn: [],
      estimatedLevel: "Mid",
      estimatedCostMicroUsd: 0,
    },
    attempts: [],
  };
  return {
    catalog: { load: () => Promise.resolve(snapshot) },
    slicer: {
      pinnedManifest: () => Promise.resolve(brief),
      previewManifest: () => Promise.resolve(brief),
    },
    handoffs: {
      readsForAttempt: () => Promise.resolve([]),
      lineage: () => [],
    },
    binary: {
      fetchDiffRange: (attemptId, filePath, hunkOffset, limit): Promise<DiffRangeChunk> =>
        Promise.resolve({ attemptId, filePath, hunkOffset, limit, bytesRead: 0, hunks: [] }),
      fetchLogChunk: (artifactId, byteOffset): Promise<LogByteChunk> =>
        Promise.resolve({ artifactId, byteOffset, bytes: new Uint8Array(), totalBytes: 0, archived: false }),
      fetchScreenshot: (artifactId): Promise<ScreenshotChunk> =>
        Promise.resolve({ artifactId, bytes: new Uint8Array(), totalBytes: 0 }),
    },
    logs: {
      locateLineWindow: (artifactId, startLine): Promise<LogLocation> =>
        Promise.resolve({
          artifactId,
          byteOffset: 0,
          byteLength: 0,
          startLine,
          endLine: startLine,
          totalLines: 0,
          totalBytes: 0,
          archived: false,
          framesDecompressed: 0,
        }),
    },
    shell: {
      pause() {
        return;
      },
      explain() {
        return;
      },
      fixedItMyself() {
        return;
      },
      openCanvasNode() {
        return;
      },
      openInEditor() {
        return;
      },
      disputeTest() {
        return;
      },
      copyText() {
        return;
      },
    },
  };
}

function inspectorHtml(node: InspectorElement): string {
  const children = node.children.map((child) => inspectorHtml(child)).join("");
  return `<div data-inspector-role="${escapeHtml(node.role)}" data-inspector-name="${escapeHtml(node.name)}">${escapeHtml(node.text)}${children}</div>`;
}

function vnodeHtml(node: VChild): string {
  if (typeof node === "string") return escapeHtml(node);
  return elementHtml(node);
}

function elementHtml(node: VNode): string {
  const tag = /^[a-z][a-z0-9-]*$/.test(node.type) ? node.type : "div";
  const label = node.props.ariaLabel ? ` aria-label="${escapeHtml(node.props.ariaLabel)}"` : "";
  const children = node.children.map((child) => vnodeHtml(child)).join("");
  return `<${tag}${label}>${children}</${tag}>`;
}
