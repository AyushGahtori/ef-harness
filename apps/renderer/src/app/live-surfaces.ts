/// <reference lib="dom" />
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import floorPlanText from "../../assets/office/floorplan-v1.tmj";
import { createDaemonCanvasSlot, type DaemonCanvasSlot } from "../canvas/graph/daemon-architecture-repo.js";
import { renderDiagramsSection } from "../canvas/graph/canvas-surface.js";
import { ReactFlowCanvasView } from "../canvas/graph/react-flow-canvas-view.js";
import { MemoryShellThemePort } from "../office/renderer/local-ports.js";
import { OfficePixiViewport } from "../office/renderer/office-pixi-viewport.js";
import { TiledFloorPlanLoader } from "../office/renderer/tiled-floor-plan-loader.js";
import { previewPartition } from "../preview/host/partition.js";
import { POINT_TO_FIX_PICKER_INJECTION_SCRIPT } from "../preview/point-to-fix/injection-script.js";
import { isEfPickResultMessage } from "../preview/point-to-fix/pick-message.js";
import type { EfPickResultMessage } from "../preview/point-to-fix/types.js";
import type { DaemonEvent, DaemonView } from "../shell/types.js";
import { createArchitectureRefresh, type ArchitectureRefresh } from "./architecture-refresh.js";

export interface LiveSurfaceShell {
  daemon: {
    subscribe(listener: () => void): () => void;
    subscribeEvents?(listener: (event: DaemonEvent) => void): () => void;
    store?: { view(): DaemonView };
  };
  dispatchCanvasRpc?(method: string, params: Record<string, unknown>): void;
  sendPointToFix?(input: {
    readonly instruction: string;
    readonly target: string;
    readonly selector?: string;
    readonly efSource?: string | null;
    readonly route?: string;
  }): boolean;
}

interface MountedCanvasState {
  readonly container: HTMLElement;
  readonly root: Root;
  readonly slot: DaemonCanvasSlot;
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
  private canvasState: MountedCanvasState | null = null;
  private officeState: MountedOfficeState | null = null;
  private previewState: MountedPreviewState | null = null;
  private unsubscribeDaemon: (() => void) | null = null;
  private unsubscribeEvents: (() => void) | null = null;
  private architectureRefresh: ArchitectureRefresh | null = null;

  constructor(private readonly shell: LiveSurfaceShell) {
    this.unsubscribeDaemon = shell.daemon.subscribe(() => {
      this.syncLiveState();
    });
    this.architectureRefresh = createArchitectureRefresh({
      shownProjectId: () => this.shownProjectId(),
      refresh: () => {
        if (this.canvasState) this.shell.dispatchCanvasRpc?.("canvas.architecture.snapshot", {});
      },
    });
    this.unsubscribeEvents =
      shell.daemon.subscribeEvents?.((event) => {
        this.architectureRefresh?.handle(event);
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
    this.mountCanvas(root);
    this.mountOffice(root);
    this.mountPreview(root);
    this.syncLiveState();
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

  dispose(): void {
    this.unsubscribeDaemon?.();
    this.unsubscribeDaemon = null;
    this.unsubscribeEvents?.();
    this.unsubscribeEvents = null;
    this.architectureRefresh?.dispose();
    this.architectureRefresh = null;
    this.canvasState?.slot.canvas.dispose();
    this.canvasState?.root.unmount();
    this.canvasState = null;
    this.officeState?.viewport.destroy();
    this.officeState = null;
    this.previewState = null;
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
    container.style.height = "auto";
    slot.replaceWith(container);

    const canvasSlot = createDaemonCanvasSlot(() => this.shell.daemon.store?.view().architecture ?? null);
    const reactRoot = createRoot(container);
    this.canvasState = { container, root: reactRoot, slot: canvasSlot };
    this.renderCanvas();
    this.shell.dispatchCanvasRpc?.("canvas.architecture.snapshot", {});
  }

  private renderCanvas(): void {
    if (!this.canvasState) return;
    const { slot, root, container } = this.canvasState;
    slot.render();
    const snap = slot.canvas.readSnapshot();
    if (!snap) return;
    container.dataset.canvasNodes = String(snap.nodes.length);
    container.dataset.canvasEdges = String(snap.edges.length);
    root.render(
      createElement(
        "div",
        null,
        createElement(
          "div",
          { style: { height: "420px" } },
          createElement(ReactFlowCanvasView, {
            snapshot: snap,
            onNodeDragStop: (nodeId, x, y) => {
              this.shell.dispatchCanvasRpc?.("canvas.layout.upsert", {
                nodeId,
                viewLevel: snap.semanticLevel,
                x,
                y,
                pinnedByUser: true,
              });
            },
          }),
        ),
        renderDiagramsSection(snap.nodes),
      ),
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
