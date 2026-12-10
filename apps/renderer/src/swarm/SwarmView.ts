import {
  createElement as h,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { liveWorkers, runningCount, taskTotals } from "./store/selectors.js";
import { startPlaybackClock } from "./store/playbackClock.js";
import { useSwarmState, type PanelTab, type ReplaySpeed, type SwarmStore } from "./store/swarmStore.js";
import { LiveRegion } from "./LiveRegion.js";
import { SwarmPanel } from "./panel/SwarmPanel.js";
import { ReefCanvas } from "./reef/ReefCanvas.js";
import { ReefViewSwitcher } from "./ReefViewSwitcher.js";
import { ReefViewStore, type ReefViewId } from "./reefViews.js";
import "./swarm.css";

export const PANEL_DEFAULT_WIDTH_PX = 380;
export const PANEL_MIN_WIDTH_PX = 320;
export const PANEL_MAX_WIDTH_PX = 560;
/** Below this window width the panel becomes a bottom drawer (spec §2). The CSS media query uses the same value. */
export const DRAWER_BREAKPOINT_PX = 900;
export const PANEL_WRAP_ID = "swarm-panel-wrap";
export const STAGE_ID = "swarm-stage";
const KEYBOARD_STEP_PX = 16;

export function clampPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return PANEL_DEFAULT_WIDTH_PX;
  return Math.round(Math.min(PANEL_MAX_WIDTH_PX, Math.max(PANEL_MIN_WIDTH_PX, width)));
}

/** The keyboard handle on the resizer: arrows step 16px, Home and End jump to the limits. */
export function resizeWidthForKey(width: number, key: string): number | null {
  switch (key) {
    case "ArrowLeft":
      return clampPanelWidth(width + KEYBOARD_STEP_PX);
    case "ArrowRight":
      return clampPanelWidth(width - KEYBOARD_STEP_PX);
    case "Home":
      return PANEL_MIN_WIDTH_PX;
    case "End":
      return PANEL_MAX_WIDTH_PX;
    default:
      return null;
  }
}

export interface SwarmViewProps {
  readonly store: SwarmStore;
  /** The Reef panel's selected view (Reef, Swarm, Office, Board). Omitted: a private store that stays on Reef. */
  readonly views?: ReefViewStore;
  /** What a choice in the switcher does; the shell passes one that switches its tab for Office and Board. */
  readonly chooseView?: (view: ReefViewId) => void;
}

/**
 * The Reef panel: a view switcher, then the Reef view (a stage, the Wave 3 Pixi canvas, beside the Swarm side panel),
 * the Swarm view (the side panel alone), or, for Office and Board, the shell's own surface below the switcher. The
 * panel is 380px by default, resizable 320 to 560px, collapsible into a floating pill, and a bottom drawer under 900px
 * (CSS). A banner shows while the daemon connection is down.
 *
 * The stage (and so its Pixi application and ticker) is mounted only in the Reef view. Leaving it unmounts the stage,
 * which destroys the application and its ticker, so a hidden Reef costs no CPU; returning rebuilds it from the store.
 */
export function SwarmView(props: SwarmViewProps) {
  const state = useSwarmState(props.store);
  const { model, ui } = state;
  const privateViews = useMemo(() => new ReefViewStore(null), []);
  const views = props.views ?? privateViews;
  const view = useSyncExternalStore(
    (listener) => views.subscribe(listener),
    () => views.getView(),
    () => views.getView(),
  );
  const [width, setWidth] = useState(PANEL_DEFAULT_WIDTH_PX);
  const [collapsed, setCollapsed] = useState(false);
  const drag = useRef<{ readonly startX: number; readonly startWidth: number } | null>(null);
  // True while a pointer drag is resizing the panel. The width transition is off then, so the panel follows the pointer.
  const [resizing, setResizing] = useState(false);

  const actions = useMemo(
    () => ({
      select: (workerId: string | null) => {
        props.store.dispatch({ type: "select", workerId });
      },
      setTab: (tab: PanelTab) => {
        props.store.dispatch({ type: "tab", tab });
      },
      // Clicking the bottle opens the Context tab. Clicking the Head shows the coordinator's info on Overview.
      openContext: () => {
        props.store.dispatch({ type: "tab", tab: "context" });
      },
      openCoordinator: () => {
        props.store.dispatch({ type: "tab", tab: "overview" });
      },
      // The scrubber's controls. The playback clock below does the moving; these only change the replay state.
      replay: {
        start: () => {
          props.store.dispatch({ type: "replayStart" });
        },
        seek: (seq: number) => {
          props.store.dispatch({ type: "replaySeek", seq });
        },
        play: () => {
          props.store.dispatch({ type: "replayPlay" });
        },
        pause: () => {
          props.store.dispatch({ type: "replayPause" });
        },
        setSpeed: (speed: ReplaySpeed) => {
          // The same clock as the playback frames, so time played before the change settles at the old speed.
          props.store.dispatch({ type: "replaySpeed", speed, now: performance.now() });
        },
        goLive: () => {
          props.store.dispatch({ type: "goLive" });
        },
      },
    }),
    [props.store],
  );

  // One playback clock while replay is playing, and none otherwise. Pause, Go live, the end of the run and unmounting
  // each end the effect, and the cleanup stops the clock and cancels its queued frame. Switching the Reef view does not
  // touch it: the view stays mounted, so playback carries on across the switch without a second clock.
  const playing = ui.replay?.playing === true;
  useEffect(() => {
    if (!playing) return undefined;
    return startPlaybackClock(props.store);
  }, [playing, props.store]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    drag.current = { startX: event.clientX, startWidth: width };
    setResizing(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const current = drag.current;
    if (current === null) return;
    // The panel sits on the right, so dragging left makes it wider.
    setWidth(clampPanelWidth(current.startWidth + (current.startX - event.clientX)));
  };
  const onPointerUp = (): void => {
    drag.current = null;
    setResizing(false);
  };
  const onResizerKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = resizeWidthForKey(width, event.key);
    if (next === null) return;
    event.preventDefault();
    setWidth(next);
  };

  const running = runningCount(model);
  const totals = taskTotals(model);
  const members = liveWorkers(model).length;
  const pillSummary = `${String(running)} running · ${String(totals.done)} of ${String(totals.total)} done · ${String(members)} ${members === 1 ? "member" : "members"}`;

  return h(
    "section",
    {
      className: "swarm-root",
      "aria-label": "Swarm",
      "data-connection": ui.connection,
      "data-hydrating": ui.hydrating ? "true" : "false",
      "data-collapsed": collapsed ? "true" : "false",
      "data-mood": ui.mood.mood,
      "data-reef-view": view,
    },
    h(ReefViewSwitcher, {
      views,
      ...(props.chooseView === undefined ? {} : { choose: props.chooseView }),
    }),
    ui.connection === "reconnecting"
      ? h(
          "div",
          { className: "swarm-banner", role: "status" },
          "Reconnecting to the daemon. The panel shows the last state it received.",
        )
      : null,
    h(
      "div",
      { className: "swarm-body" },
      h(
        "div",
        {
          id: STAGE_ID,
          className: "swarm-stage",
          "aria-hidden": "true",
          "data-stage": "reef-placeholder",
        },
        // Mounted only in the Reef view: leaving it unmounts the Pixi application and its ticker.
        view === "reef"
          ? h(ReefCanvas, {
              store: props.store,
              onOpenContext: actions.openContext,
              onOpenCoordinator: actions.openCoordinator,
            })
          : null,
      ),
      collapsed
        ? h(
            "button",
            {
              type: "button",
              className: "swarm-mini-pill",
              "aria-expanded": "false",
              "aria-controls": PANEL_WRAP_ID,
              "aria-label": `Show the swarm panel. ${pillSummary}`,
              onClick: () => {
                setCollapsed(false);
              },
            },
            h("span", { className: "swarm-dot", "aria-hidden": "true", style: { background: running > 0 ? "#3b82f6" : "#6b6b73" } }),
            h("span", null, pillSummary),
          )
        : null,
      h(
        "div",
        {
          id: PANEL_WRAP_ID,
          className: "swarm-panel-wrap",
          "data-resizing": resizing ? "true" : undefined,
          hidden: collapsed ? true : undefined,
          // The Swarm view sizes the panel to the whole width in CSS; the resizer is for the Reef split only.
          style: view === "swarm" ? undefined : { width: `${String(width)}px` },
        },
        h("div", {
          role: "separator",
          tabIndex: 0,
          "aria-orientation": "vertical",
          "aria-label": "Resize swarm panel",
          "aria-valuemin": PANEL_MIN_WIDTH_PX,
          "aria-valuemax": PANEL_MAX_WIDTH_PX,
          "aria-valuenow": width,
          className: "swarm-resizer",
          onPointerDown,
          onPointerMove,
          onPointerUp,
          onPointerCancel: onPointerUp,
          onKeyDown: onResizerKey,
        }),
        h(
          "aside",
          { className: "swarm-panel", "aria-label": "Swarm panel" },
          h(SwarmPanel, {
            model,
            ui,
            actions,
            onToggleCollapse: () => {
              setCollapsed(true);
            },
            collapseControlsId: PANEL_WRAP_ID,
          }),
        ),
      ),
    ),
    h(LiveRegion, { announcement: ui.announcement }),
  );
}
