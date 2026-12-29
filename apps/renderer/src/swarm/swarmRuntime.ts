/// <reference lib="dom" />
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DaemonView } from "../shell/types.js";
import { createLiveSwarmTransport, type SwarmLivePort } from "./liveSwarmTransport.js";
import { SwarmSource, type Scheduler } from "./swarmSource.js";
import { createSwarmStore, type SwarmStore } from "./store/swarmStore.js";
import { SwarmView } from "./SwarmView.js";
import { ReefViewStore, type ReefViewId } from "./reefViews.js";

/** The placeholder the shell paints. The React panel replaces it, keeping its DOM identity across repaints. */
export { SWARM_SLOT };
import { SWARM_SLOT } from "./swarmSlot.js";
/** The mood is evaluated about once a second (spec §3.6). */
export const SWARM_TICK_MS = 1_000;
/**
 * Project ids that mean "no project yet", not a project. `m1` is the shell's fallback identity before harnessd
 * names the project (`UNKNOWN_PROJECT` in app/live-port.ts, and the surfaces.ts project badge). It starts no stream.
 */
export const PLACEHOLDER_PROJECT_IDS: ReadonlySet<string> = new Set(["m1"]);

/** The first candidate that is a real project id. Null and placeholder ids are skipped, so they start no stream. */
export function firstRealProjectId(candidates: readonly (string | null)[]): string | null {
  for (const candidate of candidates) {
    if (candidate !== null && candidate.length > 0 && !PLACEHOLDER_PROJECT_IDS.has(candidate)) return candidate;
  }
  return null;
}

/** The shell's daemon surface: a change subscription and the latest view. Matches `LiveSurfaceShell.daemon`. */
export interface SwarmShellPort {
  readonly daemon: {
    subscribe(listener: () => void): () => void;
    store?: { view(): DaemonView };
  };
}

export interface SwarmRuntimeOptions {
  readonly live: SwarmLivePort;
  readonly shell: SwarmShellPort;
  readonly clock?: () => number;
  readonly schedule?: Scheduler;
  /** The panel's selected view. Omitted: the runtime makes its own, kept on Reef. */
  readonly views?: ReefViewStore;
  /** What a switcher choice of Office or Board does (the shell switches its tab). Omitted: the choice is only stored. */
  readonly chooseView?: (view: ReefViewId) => void;
}

export interface SwarmRuntime {
  readonly store: SwarmStore;
  readonly source: SwarmSource;
  readonly views: ReefViewStore;
  /** Mounts the React panel into the shell's placeholder and starts the mood ticker. Returns the detach function. */
  attachDocument(doc: Document): () => void;
  dispose(): void;
}

/**
 * Wires the store, the live transport, and the shell together. The source follows the foreground project: when
 * the snapshot names a different project the store resets and resubscribes. A placeholder project id (see
 * PLACEHOLDER_PROJECT_IDS) is ignored wherever it comes from: it never starts a stream, and the next real candidate
 * (the pinned project, then the snapshot's project) is used instead.
 */
export function createSwarmRuntime(options: SwarmRuntimeOptions): SwarmRuntime {
  const clock = options.clock ?? (() => Date.now());
  const store = createSwarmStore({ now: clock });
  const views = options.views ?? new ReefViewStore(null);
  const transport = createLiveSwarmTransport(options.live);
  const source = new SwarmSource({
    store,
    transport,
    clock,
    ...(options.schedule === undefined ? {} : { schedule: options.schedule }),
  });

  // The daemon's stream epoch, and the project it was read for. A new epoch for the same project means the daemon
  // restarted: the events it published while down are read from the store's cursor, with no duplicates (by seq).
  let lastEpoch: string | null = null;
  let lastProjectId: string | null = null;
  const syncProject = (): void => {
    const view = options.shell.daemon.store?.view() ?? null;
    const info = view?.projectInfo ?? null;
    const projectId = firstRealProjectId([options.live.projectId, info?.projectId ?? null]);
    if (projectId === null) {
      if (source.currentProjectId !== null) source.stop();
      lastProjectId = null;
      lastEpoch = null;
      return;
    }
    const title = info !== null && info.projectId === projectId ? info.title : null;
    views.setProject(projectId);
    const epoch = view?.streamEpoch ?? null;
    const restarted = projectId === lastProjectId && lastEpoch !== null && epoch !== null && epoch !== lastEpoch;
    source.start(projectId, title ?? null);
    if (restarted) source.resync();
    lastProjectId = projectId;
    if (epoch !== null) lastEpoch = epoch;
  };

  const unsubscribeShell = options.shell.daemon.subscribe(syncProject);
  syncProject();

  let detach: (() => void) | null = null;

  return {
    store,
    source,
    views,
    attachDocument(doc: Document): () => void {
      detach?.();
      const container = doc.createElement("div");
      container.dataset.preserveKeep = SWARM_SLOT;
      container.dataset.swarmMount = "panel";
      container.className = "swarm-mount";
      container.style.height = "100%";
      const root: Root = createRoot(container);
      root.render(
        createElement(SwarmView, {
          store,
          views,
          ...(options.chooseView === undefined ? {} : { chooseView: options.chooseView }),
        }),
      );

      const adopt = (): void => {
        const slot = doc.querySelector<HTMLElement>(`[data-preserve-slot="${SWARM_SLOT}"]`);
        if (slot !== null && slot !== container) slot.replaceWith(container);
      };
      adopt();
      const observer = new MutationObserver(adopt);
      observer.observe(doc.body, { childList: true, subtree: true });
      const ticker = setInterval(() => {
        store.dispatch({ type: "tick", now: clock(), source: "mood" });
      }, SWARM_TICK_MS);

      const release = (): void => {
        observer.disconnect();
        clearInterval(ticker);
        // Unmounting the React root runs the stage's cleanup: its Pixi application, ticker and listeners are destroyed.
        root.unmount();
        container.remove();
        if (typeof window !== "undefined") window.removeEventListener("pagehide", release);
        if (detach === release) detach = null;
      };
      // Closing the panel unloads its page; the unmount runs first, so nothing of the stage outlives the page.
      if (typeof window !== "undefined") window.addEventListener("pagehide", release);
      detach = release;
      return release;
    },
    dispose(): void {
      detach?.();
      unsubscribeShell();
      source.stop();
    },
  };
}

/** Mounts the panel into the page when there is one. Tests and embeds without a document skip the mount. */
export function attachSwarmToBrowser(runtime: SwarmRuntime): (() => void) | null {
  if (typeof document === "undefined" || document.body === null) return null;
  return runtime.attachDocument(document);
}
