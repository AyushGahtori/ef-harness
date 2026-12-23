/// <reference lib="dom" />
import { replyTimeoutMs } from "../shell/reply-gate.js";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import floorPlanText from "../../assets/office/floorplan-v1.tmj";
import { parseArchitecturePayload } from "../canvas/graph/daemon-architecture-repo.js";
import { CanvasApp, type CanvasConnectionStatus, type CanvasRpcReply } from "../canvas/CanvasApp.js";
import { DashboardShell } from "../dashboard/DashboardShell.js";
import type { DashboardProjectRow } from "../dashboard/types.js";
import type { CliRunLogEntry } from "../dashboard/ConnectionsPanel.js";
import { MemoryShellThemePort } from "../office/renderer/local-ports.js";
import { OfficePixiViewport } from "../office/renderer/office-pixi-viewport.js";
import { TiledFloorPlanLoader } from "../office/renderer/tiled-floor-plan-loader.js";
import { previewPartition } from "../preview/host/partition.js";
import { POINT_TO_FIX_PICKER_INJECTION_SCRIPT } from "../preview/point-to-fix/injection-script.js";
import { isEfPickResultMessage } from "../preview/point-to-fix/pick-message.js";
import type { EfPickResultMessage } from "../preview/point-to-fix/types.js";
import type { CenterTabId, DaemonEvent, DaemonView } from "../shell/types.js";
import { isCenterTabId } from "../shell/types.js";
import type { ActivityStore } from "../shell/activity-store.js";
import { createArchitectureRefresh, type ArchitectureRefresh } from "./architecture-refresh.js";

interface ConnectionWaiter {
  requestId?: number;
  readonly done: (body: unknown) => void;
}

export interface LiveSurfaceShell {
  daemon: {
    subscribe(listener: () => void): () => void;
    subscribeEvents?(listener: (event: DaemonEvent) => void): () => void;
    store?: { view(): DaemonView; readonly activity: ActivityStore };
  };
  activate?(command: string): void;
  dispatchCanvasRpc?(method: string, params: Record<string, unknown>): number | void;
  sendPointToFix?(input: {
    readonly instruction: string;
    readonly target: string;
    readonly selector?: string;
    readonly efSource?: string | null;
    readonly route?: string;
  }): boolean;
}

interface MountedDashboardState {
  readonly container: HTMLElement;
  readonly root: Root;
  activeTab: CenterTabId;
  latestCanvasReply: CanvasRpcReply | null;
  canvasStatus: CanvasConnectionStatus;
  projects: readonly DashboardProjectRow[];
  projectsLoad: "loading" | "ok" | "failed";
  pendingTimer: ReturnType<typeof setTimeout> | null;
  lastRenderMs: number;
}

interface MountedCanvasState {
  readonly container: HTMLElement;
  readonly root: Root;
  latestReply: CanvasRpcReply | null;
  status: CanvasConnectionStatus;
}

interface MountedOfficeState {
  readonly container: HTMLElement;
  readonly viewport: OfficePixiViewport;
}

interface MountedPreviewState {
  readonly container: HTMLElement;
  readonly webview: HTMLElement;
  url: string;
  partition: string;
  pickerActive: boolean;
}

export class LiveSurfaceMounter {
  private dashboardState: MountedDashboardState | null = null;
  private canvasState: MountedCanvasState | null = null;
  private officeState: MountedOfficeState | null = null;
  private previewState: MountedPreviewState | null = null;
  private unsubscribeDaemon: (() => void) | null = null;
  private unsubscribeEvents: (() => void) | null = null;
  private architectureRefresh: ArchitectureRefresh | null = null;
  private readonly pendingConnectionRpcs = new Map<string, ConnectionWaiter[]>();
  private readonly liveCliRuns = new Map<string, CliRunLogEntry>();
  private liveCliLogsSnapshot: readonly CliRunLogEntry[] = [];
  private lastProjectsFingerprint = "";

  private readonly boundOnSelectTab = (tab: CenterTabId): void => {
    const state = this.dashboardState;
    if (!state) return;
    state.activeTab = tab;
    if (tab === "canvas") {
      this.shell.dispatchCanvasRpc?.("canvas.architecture.snapshot", {});
    } else if (tab === "projects") {
      this.shell.activate?.("projects:refresh");
    }
    this.scheduleDashboardRender(true);
  };

  private readonly boundOnCommand = (command: string): void => {
    this.shell.activate?.(command);
  };

  private readonly boundOnDispatchCanvasRpc = (method: string, params: Record<string, unknown>): number | void => {
    if (this.dashboardState && method === "canvas.architecture.snapshot") {
      this.dashboardState.canvasStatus = "updating";
    }
    return this.shell.dispatchCanvasRpc?.(method, params);
  };

  private readonly boundOnSendPointToFix = (input: {
    readonly instruction: string;
    readonly target: string;
    readonly selector?: string;
    readonly efSource?: string | null;
    readonly route?: string;
  }): boolean => this.shell.sendPointToFix?.(input) ?? false;

  private readonly boundCallConnectionsRpc = (
    method: string,
    params?: Record<string, unknown>,
  ): Promise<unknown> => this.callConnectionsRpc(method, params ?? {});

  constructor(private readonly shell: LiveSurfaceShell) {
    this.unsubscribeDaemon = shell.daemon.subscribe(() => {
      this.syncLiveState();
    });
    this.architectureRefresh = createArchitectureRefresh({
      shownProjectId: () => this.shownProjectId(),
      refresh: () => {
        if (this.canvasState || this.dashboardState) this.shell.dispatchCanvasRpc?.("canvas.architecture.snapshot", {});
      },
    });
    this.unsubscribeEvents =
      shell.daemon.subscribeEvents?.((event) => {
        this.architectureRefresh?.handle(event);
        this.handleCliStreamEvent(event);
      }) ?? null;
  }

  /** The project the daemon is showing: the pipeline's project, else the project badge. Null before the first view. */
  private shownProjectId(): string | null {
    const view = this.shell.daemon.store?.view();
    const id = view?.projectInfo?.projectId ?? view?.project?.id ?? "";
    return id.length > 0 ? id : null;
  }

  mountInto(root: HTMLElement): void {
    if (typeof root.querySelector !== "function") return;
    const hadDashboard = this.dashboardState !== null;
    this.mountDashboard(root);
    this.mountCanvas(root);
    this.mountOffice(root);
    this.mountPreview(root);
    if (!hadDashboard || !this.dashboardState) {
      this.syncLiveState();
    }
  }

  private setProjectsLoad(load: "ok" | "failed"): void {
    if (!this.dashboardState || this.dashboardState.projectsLoad === load) return;
    this.dashboardState.projectsLoad = load;
    if (this.dashboardState.activeTab === "projects") this.scheduleDashboardRender(true);
  }

  handleProjectsSummary(body: unknown): void {
    const raw = body && typeof body === "object" ? (body as { projects?: unknown }).projects : undefined;
    // A failed read keeps the list already shown and says so.
    if (!Array.isArray(raw)) {
      this.setProjectsLoad("failed");
      return;
    }
    this.setProjectsLoad("ok");
    const rows: DashboardProjectRow[] = raw
      .filter((item): item is Record<string, unknown> => item !== null && typeof item === "object")
      .map((item) => ({
        projectId: String(item.projectId ?? item.id ?? ""),
        title: String(item.title ?? item.name ?? item.projectId ?? "Project"),
        workspaceDir: String(item.workspaceDir ?? ""),
        phase: typeof item.phase === "string" && item.phase.length > 0 ? item.phase : null,
        known: item.known !== false,
        planning: item.planning === true,
        lastBuild: typeof item.lastBuild === "string" ? item.lastBuild : null,
        done: Array.isArray(item.done) ? item.done.map(String) : [],
        activeWorkers:
          typeof item.workers === "number"
            ? item.workers
            : typeof item.activeWorkers === "number"
              ? item.activeWorkers
              : 0,
        building: item.building === true,
        foreground: item.foreground === true,
        needsYou: typeof item.needsYou === "number" ? item.needsYou : 0,
        needsYouReasons: Array.isArray(item.needsYouReasons) ? item.needsYouReasons.map(String) : [],
        spentMicroUsd: typeof item.spentMicroUsd === "number" ? item.spentMicroUsd : null,
        lastActivityMs:
          typeof item.lastActivityAt === "number"
            ? item.lastActivityAt
            : typeof item.lastActivityMs === "number"
              ? item.lastActivityMs
              : 0,
        paused: item.paused === true,
        archived: item.archived === true,
        folderMissing: item.folderMissing === true,
      }));
    const fingerprint = JSON.stringify(rows);
    if (fingerprint === this.lastProjectsFingerprint) return;
    this.lastProjectsFingerprint = fingerprint;
    if (this.dashboardState) {
      this.dashboardState.projects = rows;
      if (this.dashboardState.activeTab === "projects" || this.dashboardState.activeTab === "diagnostics") {
        this.scheduleDashboardRender(true);
      }
    }
  }

  togglePointToFix(): boolean {
    if (!this.previewState) return false;
    this.previewState.pickerActive = !this.previewState.pickerActive;
    this.previewState.container.dataset.pointToFix = this.previewState.pickerActive ? "active" : "idle";
    const webview = this.previewState.webview as HTMLElement & {
      executeJavaScript?: (code: string) => Promise<unknown>;
    };
    if (this.previewState.pickerActive && typeof webview.executeJavaScript === "function") {
      void webview.executeJavaScript(POINT_TO_FIX_PICKER_INJECTION_SCRIPT).catch(() => undefined);
    }
    return this.previewState.pickerActive;
  }

  handleConnectionsRpcResult(method: string, body: unknown, requestId?: number): void {
    const queue = this.pendingConnectionRpcs.get(method);
    if (!queue) return;
    // Match by id; a reply to a request that already timed out has no waiter and is dropped.
    const index = requestId === undefined ? 0 : queue.findIndex((waiter) => waiter.requestId === requestId || waiter.requestId === undefined);
    if (index < 0) return;
    queue.splice(index, 1)[0]?.done(body);
  }

  private callConnectionsRpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const queue = this.pendingConnectionRpcs.get(method) ?? [];
      const waitMs = replyTimeoutMs(method);
      const timer = setTimeout(() => {
        const idx = queue.indexOf(waiter);
        if (idx >= 0) queue.splice(idx, 1);
        reject(new Error(`No reply from EF after ${String(waitMs / 1000)} seconds (${method}).`));
      }, waitMs);
      const done = (body: unknown): void => {
        clearTimeout(timer);
        if (
          body &&
          typeof body === "object" &&
          typeof (body as { code?: unknown }).code === "number" &&
          typeof (body as { message?: unknown }).message === "string"
        ) {
          reject(new Error(String((body as { message: string }).message)));
          return;
        }
        resolve(body);
      };
      const waiter: ConnectionWaiter = { done };
      queue.push(waiter);
      this.pendingConnectionRpcs.set(method, queue);
      const id = this.shell.dispatchCanvasRpc?.(method, params);
      if (typeof id === "number") waiter.requestId = id;
    });
  }

  private handleCliStreamEvent(event: DaemonEvent): void {
    if (event.type !== "cli.run.started" && event.type !== "cli.output.chunk" && event.type !== "cli.run.finished") {
      return;
    }
    const p = (event.payload && typeof event.payload === "object" ? event.payload : {}) as Record<string, unknown>;
    const runId = typeof p.runId === "string" ? p.runId : "";
    if (!runId) return;
    if (event.type === "cli.run.started") {
      this.liveCliRuns.set(runId, {
        runId,
        cliId: String(p.cliId ?? "cli"),
        stage: String(p.stage ?? "turn"),
        role: String(p.role ?? "agent"),
        model: String(p.model ?? "default"),
        effort: String(p.effort ?? "high"),
        commandDisplay: String(p.commandDisplay ?? ""),
        startedAt: typeof p.startedAt === "number" ? p.startedAt : Date.now(),
        finishedAt: null,
        elapsedMs: 0,
        status: "running",
        exitCode: null,
        failureClass: null,
        failureHint: null,
        outputLines: [],
        totalBytes: 0,
      });
    } else if (event.type === "cli.output.chunk") {
      const prev = this.liveCliRuns.get(runId);
      if (prev) {
        const added = Array.isArray(p.lines) ? p.lines.filter((x): x is string => typeof x === "string") : [];
        this.liveCliRuns.set(runId, {
          ...prev,
          outputLines: [...prev.outputLines, ...added].slice(-160),
          totalBytes: typeof p.totalBytes === "number" ? p.totalBytes : prev.totalBytes,
          elapsedMs: typeof p.elapsedMs === "number" ? p.elapsedMs : prev.elapsedMs,
        });
      }
    } else if (event.type === "cli.run.finished") {
      const prev = this.liveCliRuns.get(runId);
      if (prev) {
        this.liveCliRuns.set(runId, {
          ...prev,
          status: p.status === "completed" ? "completed" : "failed",
          exitCode: typeof p.exitCode === "number" ? p.exitCode : null,
          elapsedMs: typeof p.elapsedMs === "number" ? p.elapsedMs : Date.now() - prev.startedAt,
          finishedAt: Date.now(),
          failureClass: typeof p.failureClass === "string" ? p.failureClass : null,
          failureHint: typeof p.failureHint === "string" ? p.failureHint : null,
        });
      }
    }
    this.liveCliLogsSnapshot = [...this.liveCliRuns.values()];
    if (this.dashboardState?.activeTab === "connections") {
      this.scheduleDashboardRender(false);
    }
  }

  handleCanvasRpcResult(method: string, body: unknown, requestId?: number): void {
    if (!method.startsWith("canvas.")) return;
    const reply: CanvasRpcReply = { method, body, receivedAt: Date.now(), ...(requestId === undefined ? {} : { requestId }) };
    if (this.dashboardState) {
      if (method === "canvas.architecture.snapshot") this.dashboardState.canvasStatus = "up_to_date";
      this.dashboardState.latestCanvasReply = reply;
      this.scheduleDashboardRender(true);
    }
    if (!this.canvasState) return;
    if (method === "canvas.architecture.snapshot") {
      this.canvasState.status = "up_to_date";
    }
    this.canvasState.latestReply = reply;
    this.renderCanvas();
  }

  dispose(): void {
    this.unsubscribeDaemon?.();
    this.unsubscribeDaemon = null;
    this.unsubscribeEvents?.();
    this.unsubscribeEvents = null;
    this.architectureRefresh?.dispose();
    this.architectureRefresh = null;
    if (this.dashboardState?.pendingTimer) clearTimeout(this.dashboardState.pendingTimer);
    this.dashboardState?.root.unmount();
    this.dashboardState = null;
    this.canvasState?.root.unmount();
    this.canvasState = null;
    this.officeState?.viewport.destroy();
    this.officeState = null;
    this.previewState = null;
  }

  private mountDashboard(root: HTMLElement): void {
    const slot = root.querySelector<HTMLElement>('[data-preserve-slot="ef-unified-dashboard"]');
    if (!slot) return;
    const requestedTab = slot.dataset.dashboardTab ?? "now";
    const initialTab: CenterTabId = isCenterTabId(requestedTab) ? requestedTab : "now";
    if (this.dashboardState && slot !== this.dashboardState.container) {
      slot.replaceWith(this.dashboardState.container);
      this.scheduleDashboardRender(false);
      return;
    }
    if (this.dashboardState) {
      this.scheduleDashboardRender(false);
      return;
    }
    const container = document.createElement("div");
    container.dataset.preserveKeep = "ef-unified-dashboard";
    container.className = "ef-unified-dashboard-host";
    container.style.width = "100%";
    container.style.height = "100%";
    slot.replaceWith(container);

    const reactRoot = createRoot(container);
    this.dashboardState = {
      container,
      root: reactRoot,
      activeTab: initialTab,
      latestCanvasReply: null,
      canvasStatus: "loading",
      projects: [],
      projectsLoad: "loading",
      pendingTimer: null,
      lastRenderMs: 0,
    };
    this.renderDashboardNow();
    this.shell.dispatchCanvasRpc?.("canvas.architecture.snapshot", {});
    this.shell.activate?.("projects:refresh");
  }

  private scheduleDashboardRender(immediate: boolean): void {
    const state = this.dashboardState;
    if (!state) return;
    if (immediate) {
      if (state.pendingTimer) {
        clearTimeout(state.pendingTimer);
        state.pendingTimer = null;
      }
      this.renderDashboardNow();
      return;
    }
    // Coalesce background daemon heartbeats to at most ~8 fps so UI scrolling, dragging, and replay stay 60fps.
    const elapsed = Date.now() - state.lastRenderMs;
    if (elapsed >= 120) {
      this.renderDashboardNow();
      return;
    }
    if (state.pendingTimer === null) {
      state.pendingTimer = setTimeout(() => {
        if (this.dashboardState) {
          this.dashboardState.pendingTimer = null;
          this.renderDashboardNow();
        }
      }, 120 - elapsed);
    }
  }

  private renderDashboardNow(): void {
    if (!this.dashboardState) return;
    const view = this.shell.daemon.store?.view();
    if (!view) return;
    const state = this.dashboardState;
    state.lastRenderMs = Date.now();
    state.root.render(
      createElement(DashboardShell, {
        activeTab: state.activeTab,
        view,
        projects: state.projects,
        projectsLoad: state.projectsLoad,
        canvasStatus: state.canvasStatus,
        latestCanvasReply: state.latestCanvasReply,
        onSelectTab: this.boundOnSelectTab,
        theme: document.querySelector("#single-app-shell")?.getAttribute("data-theme") === "light" ? "light" : "dark",
        onCommand: this.boundOnCommand,
        onDispatchCanvasRpc: this.boundOnDispatchCanvasRpc,
        onSendPointToFix: this.boundOnSendPointToFix,
        onCallConnectionsRpc: this.boundCallConnectionsRpc,
        cliLogsLive: this.liveCliLogsSnapshot,
        activity: this.shell.daemon.store!.activity,
      }),
    );
  }

  private mountCanvas(root: HTMLElement): void {
    const slot = root.querySelector<HTMLElement>('[data-preserve-slot="canvas-flow"]');
    if (!slot) return;
    if (this.canvasState && slot !== this.canvasState.container) {
      slot.replaceWith(this.canvasState.container);
      return;
    }
    const container = document.createElement("div");
    container.dataset.preserveKeep = "canvas-flow";
    container.dataset.canvasMount = "react-flow";
    container.className = "ef-live-canvas-flow";
    container.style.width = "100%";
    container.style.height = "100%";
    slot.replaceWith(container);

    const reactRoot = createRoot(container);
    this.canvasState = {
      container,
      root: reactRoot,
      latestReply: null,
      status: "loading",
    };
    this.renderCanvas();
    this.shell.dispatchCanvasRpc?.("canvas.architecture.snapshot", {});
  }

  private renderCanvas(): void {
    if (!this.canvasState) return;
    const { root, container, latestReply, status } = this.canvasState;
    const view = this.shell.daemon.store?.view();
    const parsed = parseArchitecturePayload(view?.architecture ?? null);
    const projectName = view?.projectInfo?.title ?? view?.project?.name ?? "EF Harness";
    const projectId = view?.projectInfo?.projectId ?? view?.project?.id ?? "";
    const themeAttr = document.querySelector("#single-app-shell")?.getAttribute("data-theme");
    const theme: "dark" | "light" = themeAttr === "light" ? "light" : "dark";
    const connectionStatus: CanvasConnectionStatus =
      parsed !== null ? "up_to_date" : status === "loading" ? "loading" : "up_to_date";

    container.dataset.canvasNodes = String(parsed?.nodes.length ?? 0);
    container.dataset.canvasEdges = String(parsed?.edges.length ?? 0);

    root.render(
      createElement(CanvasApp, {
        projectName,
        projectId,
        nodes: parsed?.nodes ?? [],
        edges: parsed?.edges ?? [],
        layout: parsed?.layout ?? [],
        ...(parsed?.hasExistingCode !== undefined ? { hasExistingCode: parsed.hasExistingCode } : {}),
        theme,
        connectionStatus,
        latestRpcReply: latestReply,
        onDispatchRpc: (method, params) => {
          if (method === "canvas.architecture.snapshot" && this.canvasState) {
            this.canvasState.status = "updating";
          }
          return this.shell.dispatchCanvasRpc?.(method, params);
        },
        onRetryLoad: () => {
          if (this.canvasState) this.canvasState.status = "loading";
          this.shell.dispatchCanvasRpc?.("canvas.architecture.snapshot", {});
        },
      }),
    );
  }

  private mountOffice(root: HTMLElement): void {
    const slot = root.querySelector<HTMLElement>('[data-preserve-slot="office-pixi"]');
    if (!slot) return;
    if (this.officeState && slot !== this.officeState.container) {
      slot.replaceWith(this.officeState.container);
      return;
    }
    const container = document.createElement("div");
    container.dataset.preserveKeep = "office-pixi";
    container.dataset.officeMount = "pixi";
    container.className = "ef-live-office-pixi";
    container.style.width = "100%";
    container.style.minHeight = "360px";
    container.style.height = "360px";
    slot.replaceWith(container);

    const loader = new TiledFloorPlanLoader();
    const viewport = new OfficePixiViewport({
      shellTheme: new MemoryShellThemePort(),
      width: 640,
      height: 360,
      floorPlanLoader: {
        loadFromPath: async () => loader.loadFromText(floorPlanText),
      },
    });
    this.officeState = { container, viewport };
    void viewport
      .bootstrap(container)
      .then(() => {
        container.dataset.pixiState = viewport.usingCanvasFallback() ? "canvas" : "webgl";
      })
      .catch(() => {
        container.dataset.pixiState = "headless-fallback";
      });
  }

  private mountPreview(root: HTMLElement): void {
    const slot = root.querySelector<HTMLElement>('[data-preserve-slot="preview-webview"]');
    if (!slot) return;
    const url = slot.dataset.previewUrl ?? "";
    if (!url) return;
    const partition = slot.dataset.partition || previewPartition("m1");

    if (this.previewState) {
      if (this.previewState.url !== url) {
        this.previewState.url = url;
        this.previewState.webview.setAttribute("src", url);
      }
      if (this.previewState.partition !== partition) {
        this.previewState.partition = partition;
        this.previewState.webview.setAttribute("partition", partition);
      }
      if (slot !== this.previewState.container) {
        slot.replaceWith(this.previewState.container);
      }
      return;
    }

    const container = document.createElement("div");
    container.dataset.preserveKeep = "preview-webview";
    container.dataset.pointToFix = "idle";
    container.className = "ef-live-preview-webview";

    const webview = document.createElement("webview");
    webview.setAttribute("src", url);
    webview.setAttribute("partition", partition);
    webview.setAttribute("nodeintegration", "false");
    webview.setAttribute("nodeintegrationinsubframes", "false");
    webview.setAttribute("webpreferences", "contextIsolation=yes, sandbox=yes");
    webview.setAttribute("allowpopups", "false");
    webview.style.width = "100%";
    webview.style.height = "480px";

    webview.addEventListener("ipc-message", (event: Event) => {
      const ipcEvent = event as Event & { channel?: string; args?: unknown[] };
      const payload = ipcEvent.args?.[0];
      if (!isEfPickResultMessage(payload)) return;
      this.routePickCapture(payload);
    });
    container.addEventListener("ef:point-to-fix-capture", (event: Event) => {
      const custom = event as CustomEvent<{
        instruction?: string;
        selector?: string;
        efSource?: string | null;
        route?: string;
      }>;
      const detail = custom.detail;
      if (!detail || typeof detail.instruction !== "string") return;
      this.shell.sendPointToFix?.({
        instruction: detail.instruction,
        target: detail.efSource ?? detail.selector ?? "preview-element",
        ...(detail.selector !== undefined ? { selector: detail.selector } : {}),
        ...(detail.efSource !== undefined ? { efSource: detail.efSource } : {}),
        ...(detail.route !== undefined ? { route: detail.route } : {}),
      });
    });

    container.appendChild(webview);
    slot.replaceWith(container);
    this.previewState = { container, webview, url, partition, pickerActive: false };
  }

  private routePickCapture(payload: EfPickResultMessage): void {
    const pick = payload.pick;
    if (pick.kind !== "element") {
      this.shell.sendPointToFix?.({
        instruction: `Fix gap (${String(pick.gapPx)}px) on ${pick.route}`,
        target: "preview-gap",
        route: pick.route,
      });
      return;
    }
    const efSource = pick.efSource ? `${pick.efSource.file}:${String(pick.efSource.line)}:${String(pick.efSource.column)}` : null;
    const target = efSource ?? pick.domPath;
    const instruction = `Fix selected element (${target})${pick.textExcerpt ? `: ${pick.textExcerpt.slice(0, 80)}` : ""}`;
    this.shell.sendPointToFix?.({
      instruction,
      target,
      selector: pick.domPath,
      efSource,
      route: pick.route,
    });
  }

  private syncLiveState(): void {
    if (this.dashboardState) {
      this.scheduleDashboardRender(false);
    }
    if (this.canvasState) {
      this.renderCanvas();
    }
    if (this.officeState) {
      const view = this.shell.daemon.store?.view();
      if (view) {
        this.officeState.container.dataset.governorLevel = view.governor.level;
        this.officeState.container.dataset.workerCount = String(view.workers.length);
      }
    }
  }
}
