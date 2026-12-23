import { createElement, type ReactNode } from "react";
import floorPlanText from "../../assets/office/floorplan-v1.tmj";
import { createDaemonCanvasSlot } from "../canvas/graph/index.js";
import { BoardCockpitView, type BoardCockpitBindOptions } from "../cockpit/board/board-cockpit-view.js";
import { renderBoardSnapshotHtml } from "../cockpit/board/live-board-surface.js";
import type {
  BoardHealthSignalPort,
  BoardQuickActionPort,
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
import { renderShipRuntimeStatus } from "../connections/ship-runtime-view.js";
import { diagnosticsHealthSlot } from "../diagnostics/mount.js";
import { OfficeView, governorPressureFromShell } from "../office/a11y/index.js";
import type { MediaQueryPort, PixiTickerPort } from "../office/a11y/types.js";
import { OfficeCameraController } from "../office/renderer/office-camera-controller.js";
import { TiledFloorPlanLoader } from "../office/renderer/tiled-floor-plan-loader.js";
import { PhaseLayoutPresetManager } from "../presets/phase-layout-preset-manager.js";
import type { PhaseEnvironment } from "../presets/types.js";
import { previewSurface } from "../preview/host/preview-surface.js";
import { createHostClock } from "../shell/clock.js";
import { BoardDaemonStore, createDaemonSnapshot } from "../shell/daemon-store.js";
import { MemoryLatencySink, MemoryPressureHysteresis } from "../shell/ports.js";
import { MemoryPreferenceStore } from "../shell/preferences.js";
import { SingleAppShell } from "../shell/shell.js";
import type { ShellSlotRegistry, ShellViewModel } from "../shell/types.js";
import { escapeHtml } from "./escape.js";
import { LivePreloadPort, type FramePort } from "./live-port.js";
import { renderSpecPlanSurface, renderWelcomeBackPanel } from "./plan-surface.js";
import type { EmbedParams } from "./embed.js";
import { ProjectsSurface } from "./projects-surface.js";
import { renderXrayTabSurface } from "./xray-surface.js";
import { renderCombinationTabSurface } from "./combination-surface.js";
import { attachSwarmToBrowser, createSwarmRuntime, SWARM_SLOT } from "../swarm/swarmRuntime.js";
import { CENTER_REEF_VIEWS, ReefViewStore, type ReefViewId } from "../swarm/reefViews.js";

function liveEnvironment(
  shell: SingleAppShell,
  pressure: MemoryPressureHysteresis,
): PhaseEnvironment {
  const view = shell.daemon.store.view();
  const projectId = view.projectInfo?.projectId ?? view.project.id;
  const level = view.governor.level === "UNKNOWN" ? pressure.snapshot().level : view.governor.level;
  const governorLevel =
    level === "RED" ? "red" : level === "ORANGE" ? "orange" : level === "YELLOW" ? "yellow" : "green";
  return {
    projectId,
    prefersReducedMotion: false,
    governorLevel,
    selection: null,
  };
}

export interface MountedProductShell {
  readonly shell: SingleAppShell;
  readonly live: LivePreloadPort;
}

export interface ProductShellOptions {
  /** Embed mode (fusion plan D8): one tab, pinned to one project, in the host's theme. */
  readonly embed?: EmbedParams | null;
  /** What the embedding host offers the page (the plugin's preload exposes it as `window.efHost`). */
  readonly host?: { openProject?: (projectId: string) => void } | null;
}

export function createProductShell(
  port: FramePort,
  onActivity: () => void,
  options: ProductShellOptions = {},
): MountedProductShell {
  const embed = options.embed ?? null;
  const live = new LivePreloadPort({ projectId: embed?.projectId ?? null });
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
      // Replaced by the snapshot's `sections.project` as soon as harnessd answers (gap G7: no hard-wired m1).
      project: { id: embed?.projectId ?? "m1", name: "EF Harness", branch: "" },
      streamEpoch: "1",
      // Until harnessd has answered once, an embedded page knows nothing: it must not say there is no project.
      ...(embed ? { link: { offline: true, lastUpdateAtMs: null } } : {}),
    }),
    viewport: { width: 1280, height: 800 },
    systemTheme: embed?.theme ?? "light",
    ...(embed ? { embed: { tab: embed.tab } } : {}),
  });
  // EF Center never shows a model's words as they arrive, so they stay out of the view.
  if (embed) shell.daemon.store.quietStream = true;
  shell.stream.requestSnapshot();
  const projects = new ProjectsSurface(live, () => shell.refreshView(), options.host ?? null);
  live.rpcTaps.add((method, body) => {
    if (method !== "projects.summary") return;
    projects.accept(body);
    // Opening a project publishes no event, so a page that had none asks again when the poll shows one.
    const open = (body as { foregroundProjectId?: unknown } | null)?.foregroundProjectId;
    // The same poll tells of the rest that nothing announces: another project in front (another window), the one on
    // screen removed, or its folder deleted or put back.
    const shown = shell.daemon.store.view().projectInfo;
    const row = projects.rows.find((item) => item.projectId === shown?.projectId);
    const stale =
      (shell.needsSnapshot() && (typeof open === "string" || Boolean(embed?.projectId))) ||
      (shown !== null && shown !== undefined && projects.error === null && (
        (!embed?.projectId && typeof open === "string" && open !== shown.projectId) ||
        !row ||
        Boolean(row.folderMissing) !== Boolean(shown.folderMissing)
      ));
    if (stale) shell.stream.requestSnapshot();
  });
  shell.setCommandInterceptor((command) => projects.activate(command));
  // Poll projects.summary so the unified dashboard's All Projects & Diagnostics tabs stay live.
  projects.start();
  // The Reef panel's view (Reef, Swarm, Office, Board), kept per project. In the embed, Office and Board fill the page
  // below the switcher; in the full shell a choice of either switches the shell's own tab.
  const embedded = embed !== null;
  // Office and Board have their own tabs, so the Reef always opens on the Reef view.
  const reefViews = new ReefViewStore(null);
  const chooseReefView = (view: ReefViewId): void => {
    if (!embedded && CENTER_REEF_VIEWS.has(view)) {
      shell.activate(`tab:${view}`);
      onActivity();
      return;
    }
    reefViews.select(view);
  };
  // A view change repaints the page at once (the shell repaints on port activity otherwise).
  reefViews.subscribe(() => {
    shell.refreshView();
    onActivity();
  });
  const slots = mountSlots(shell, pressure, projects, { views: reefViews, embedded });
  shell.registerSlots(slots);
  // Reef swarm panel: subscribes to the live swarm stream and mounts its React island into the "swarm" tab.
  attachSwarmToBrowser(createSwarmRuntime({ live, shell, views: reefViews, chooseView: chooseReefView }));
  shell.openInspector({ kind: "worker", id: "m1-worker", title: "Worker" });
  return { shell, live };
}

function mountSlots(
  shell: SingleAppShell,
  pressure: MemoryPressureHysteresis,
  projects: ProjectsSurface,
  reef: { readonly views: ReefViewStore; readonly embedded: boolean },
): ShellSlotRegistry {
  const presets = new PhaseLayoutPresetManager();
  const environment = liveEnvironment(shell, pressure);
  const discovery = presets.apply("discover", environment);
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
  const boardBind: BoardCockpitBindOptions = {
    inspector: boardInspector,
    actions: boardActions,
    health: boardHealth,
    theme: "light",
    viewportHeightPx: 800,
    overscanPx: 0,
  };
  // The Office mirror keeps its own view; the Board tab projects from the live store below.
  const boardStore = new BoardDaemonStore(shell.daemon.store);
  const officeBoard = BoardCockpitView.bindStore(boardStore, boardBind);
  const health = new BoardHealthSignalEngine({ liveClock: false });
  const inbox = new CalmInboxPanel({ projectId: environment.projectId });
  const plan = new TiledFloorPlanLoader().loadFromText(floorPlanText);
  const office = new OfficeView({
    plan,
    pressure: governorPressureFromShell(pressure),
    layout: shell.context,
    presets,
    environment,
    board: officeBoard,
    health,
    inspector: boardInspector,
    inbox,
    camera: new OfficeCameraController({ viewportWidthPx: 1280, viewportHeightPx: 800, plan }),
    pixi: new IdlePixiTicker(),
    media: new StillMedia(),
  });
  office.start();
  const canvasSlot = createDaemonCanvasSlot(() => shell.daemon.store.view().architecture);
  const connections = new ConnectionsManagementScreen({ width: 1280, theme: "light" });
  const inspector = new WorkerInspectorPanel(idleInspectorDeps());
  const diagnostics = diagnosticsHealthSlot();
  const slots: ShellSlotRegistry = {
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
              "office-view",
              `${office.coordinator.renderMirrorHtml()}<div data-preserve-slot="office-pixi" data-office-mount="pixi" data-governor-level="${escapeHtml(model.governor.level)}" data-worker-count="${String(model.workerCount)}"></div>`,
            ),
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
        render: () => htmlSection("board-cockpit", renderBoardSnapshotHtml(boardStore.getSnapshot(), boardBind)),
      },
      canvas: {
        ownerTask: "Task 153",
        render: (model) => {
          // One live React root owns the entire Canvas screen (no duplicate static HTML above it).
          canvasSlot.render();
          return htmlSection(
            "canvas",
            `<div data-preserve-slot="canvas-flow" data-canvas-mount="react-flow" data-project-id="${escapeHtml(model.projectInfo?.projectId ?? model.project.id)}"></div>`,
            {
              "data-nodes": String(canvasSlot.canvas.readSnapshot()?.nodes.length ?? 0),
            },
          );
        },
      },
      preview: {
        ownerTask: "Task 160",
        render: (model) => {
          const surface = previewSurface({
            projectId: model.projectInfo?.projectId ?? model.project.id,
            runtime: model.runtime,
            previewUrl: model.previewUrl,
          });
          return htmlSection("app-preview", surface.markup, surface.attributes);
        },
      },
      ship: {
        ownerTask: "Task 178",
        render: (model) =>
          createElement(
            "div",
            { "data-tab": "ship" },
            htmlSection(
              "runtime",
              `${renderShipRuntimeStatus(model.runtime)}<button type="button" data-command="runtime-probe">Probe coding runtime</button>`,
            ),
            htmlSection("connections", renderConnectionsHtml(connections.snapshot())),
          ),
      },
      projects: {
        ownerTask: "Fusion M1",
        render: () => htmlSection("all-projects", projects.render(), { "data-projects-loaded": String(projects.loaded) }),
      },
      swarm: {
        ownerTask: "Reef phase 1",
        // The React island (switcher, and the Reef or Swarm view) mounts into the placeholder. In the embed, Office or
        // Board is this page's own surface below it, rendered from the same slot the shell uses for that tab.
        render: (model) => {
          const view = reef.views.getView();
          const center = reef.embedded && (view === "office" || view === "board") ? slots.center?.[view] : undefined;
          return createElement(
            "div",
            { "data-reef-page": view },
            htmlSection(
              "swarm",
              `<div data-preserve-slot="${SWARM_SLOT}" data-swarm-mount="placeholder" role="status">The Reef panel is loading.</div>`,
            ),
            center ? center.render(model) : null,
          );
        },
      },
      xray: {
        ownerTask: "Brownfield B3",
        render: (model) => htmlSection("xray", renderXrayTabSurface(model.xray)),
      },
      combination: {
        ownerTask: "Wave 6 CB-25",
        render: (model) => htmlSection("combination", renderCombinationTabSurface(model.combination)),
      },
      connections: {
        ownerTask: "EF Center Connections",
        render: () => htmlSection("connections", renderConnectionsHtml(connections.snapshot())),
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
  return slots;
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
