import { useSyncExternalStore } from "react";
import type { SwarmEvent } from "@ef-harness/shared-contracts";
import { computeMood, type MoodState } from "../mood/moodEngine.js";
import { closeGaps, reduce } from "./reducer.js";
import { createSwarmModel, isOpaqueEnvelope, type ReducibleEnvelope, type SwarmModel } from "./model.js";
import {
  answersSeq,
  appendApplied,
  clockAt,
  commitApplied,
  EMPTY_HISTORY,
  endCount,
  modelAtSeq,
  newestClock,
  SNAPSHOT_INTERVAL,
  seqAtClock,
  withoutBuffer,
  type HistorySnapshot,
  type SwarmHistory,
} from "./history.js";
import { loadWindow, type HistoryPager, type LoadedWindow } from "./historyLoader.js";
import { PHASE_LABEL, workerById } from "./selectors.js";

/** Connection as the panel shows it. "paused" also covers a replay and "no project open". */
export type ConnectionState = "live" | "reconnecting" | "paused";

export type PanelTab = "overview" | "board" | "members" | "graph" | "context";

export const PANEL_TABS: readonly PanelTab[] = ["overview", "board", "members", "graph", "context"];

/** Playback speeds: event time moves at this multiple of wall time. */
export type ReplaySpeed = 1 | 4 | 16;
export const REPLAY_SPEEDS: readonly ReplaySpeed[] = [1, 4, 16];

export interface Announcement {
  readonly id: number;
  readonly text: string;
}

/** A replay in progress. Null in live mode. */
export interface ReplayState {
  /** The seq shown. The displayed model is the applied state after every event at or below it. */
  readonly seq: number;
  /** Event time at the replay position, in ms. Playback moves it forward at the chosen speed. */
  readonly clock: number;
  readonly playing: boolean;
  /** Wall time of the last playback tick, or null before the first one. */
  readonly lastTick: number | null;
  /** Live events applied while replaying. They are held back from the view until "Go live". */
  readonly buffered: number;
  /**
   * The seq the replay is waiting for: the live window does not hold it, and a back-load is under way. The view keeps the
   * model it showed until the load lands. Null when nothing is pending.
   */
  readonly loadSeq: number | null;
  /** Playback was running when it had to wait for a load, so it resumes when the load lands. */
  readonly resumePlay: boolean;
  /** The older window loaded from the source for a seek before the live window. Null when the live window answers. */
  readonly older: LoadedWindow | null;
}

export interface SwarmUi {
  readonly projectId: string | null;
  readonly projectTitle: string | null;
  readonly connection: ConnectionState;
  /** True while a backfill is replaying stored events. Scene and panel skip motion while this is set. */
  readonly hydrating: boolean;
  /** Shared by the panel and the scene. Null means "All". */
  readonly selectedWorkerId: string | null;
  /** The worker under the pointer in the panel or the Reef. Null when none. Cleared when that worker leaves. */
  readonly hoveredWorkerId: string | null;
  readonly activeTab: PanelTab;
  /** Last live announcement for the aria-live region. Backfill and replay never announce. */
  readonly announcement: Announcement | null;
  readonly mood: MoodState;
  /** Wall clock, refreshed by `tick`. */
  readonly now: number;
  /** The newest seq the live model has applied. The replay scrubber's right end. */
  readonly liveSeq: number;
  /** Null in live mode. */
  readonly replay: ReplayState | null;
  /** The speed playback uses next. Kept across replays. */
  readonly replaySpeed: ReplaySpeed;
}

export interface SwarmState {
  /** What the panel and the scene render: the live model, or the replayed model while `ui.replay` is set. */
  readonly model: SwarmModel;
  /** Every event applied so far. Replay never changes it, so live events keep arriving here during a replay. */
  readonly live: SwarmModel;
  /** The applied event log and its snapshots. A seek replays from here. */
  readonly history: SwarmHistory;
  readonly ui: SwarmUi;
}

export type SwarmAction =
  | { readonly type: "reset"; readonly projectId: string | null; readonly projectTitle?: string | null; readonly now: number }
  | { readonly type: "title"; readonly projectTitle: string | null }
  | { readonly type: "events"; readonly items: readonly ReducibleEnvelope[]; readonly origin: "live" | "backfill" }
  | { readonly type: "closeGaps" }
  | { readonly type: "sync"; readonly connection?: ConnectionState; readonly hydrating?: boolean }
  | { readonly type: "select"; readonly workerId: string | null }
  | { readonly type: "setHoveredWorker"; readonly workerId: string | null }
  | { readonly type: "tab"; readonly tab: PanelTab }
  | { readonly type: "replayStart" }
  | { readonly type: "replaySeek"; readonly seq: number }
  | { readonly type: "replayPlay" }
  | { readonly type: "replayPause" }
  | { readonly type: "replaySpeed"; readonly speed: ReplaySpeed; readonly now?: number }
  | { readonly type: "goLive" }
  | { readonly type: "historyLoaded"; readonly projectId: string; readonly seq: number; readonly window: LoadedWindow }
  | { readonly type: "tick"; readonly now: number; readonly source?: "mood" | "playback" };

export function initialSwarmState(now: number): SwarmState {
  const model = createSwarmModel(null);
  return {
    model,
    live: model,
    history: EMPTY_HISTORY,
    ui: {
      projectId: null,
      projectTitle: null,
      connection: "paused",
      hydrating: false,
      selectedWorkerId: null,
      hoveredWorkerId: null,
      activeTab: "overview",
      announcement: null,
      mood: computeMood(model, now, null),
      now,
      liveSeq: 0,
      replay: null,
      replaySpeed: 1,
    },
  };
}

/**
 * The store's only transition function. Pure: it returns the same object when nothing changed, so subscribers
 * are notified only for real changes.
 */
export function reduceSwarmState(state: SwarmState, action: SwarmAction): SwarmState {
  switch (action.type) {
    case "reset": {
      const model = createSwarmModel(action.projectId);
      const ui: SwarmUi = {
        ...state.ui,
        projectId: action.projectId,
        projectTitle: action.projectTitle ?? null,
        connection: action.projectId === null ? "paused" : "reconnecting",
        hydrating: action.projectId !== null,
        selectedWorkerId: null,
        hoveredWorkerId: null,
        announcement: null,
        mood: computeMood(model, action.now, null),
        now: action.now,
        liveSeq: 0,
        replay: null,
      };
      return { model, live: model, history: EMPTY_HISTORY, ui };
    }

    case "title": {
      if (state.ui.projectTitle === action.projectTitle) return state;
      return { ...state, ui: { ...state.ui, projectTitle: action.projectTitle } };
    }

    case "events":
      return applyEvents(state, action.items, action.origin);

    case "closeGaps": {
      const before = state.live;
      const live = closeGaps(before);
      if (live === before) return state;
      const released = before.pending.filter((held) => held.seq > before.lastSeq && held.seq <= live.lastSeq);
      const history = appendApplied(state.history, released, live);
      return settle(state, live, history, state.ui.announcement, state.ui.replay);
    }

    case "sync": {
      const connection = action.connection ?? state.ui.connection;
      const hydrating = action.hydrating ?? state.ui.hydrating;
      if (connection === state.ui.connection && hydrating === state.ui.hydrating) return state;
      return { ...state, ui: { ...state.ui, connection, hydrating } };
    }

    case "select": {
      const workerId = action.workerId !== null && workerById(state.model, action.workerId) !== null ? action.workerId : null;
      if (workerId === state.ui.selectedWorkerId) return state;
      return { ...state, ui: { ...state.ui, selectedWorkerId: workerId } };
    }

    case "setHoveredWorker": {
      // An id that is not a live worker clears the hover, the same as `select`.
      const workerId = action.workerId !== null && workerById(state.model, action.workerId) !== null ? action.workerId : null;
      if (workerId === state.ui.hoveredWorkerId) return state;
      return { ...state, ui: { ...state.ui, hoveredWorkerId: workerId } };
    }

    case "tab":
      if (action.tab === state.ui.activeTab) return state;
      return { ...state, ui: { ...state.ui, activeTab: action.tab } };

    case "replayStart": {
      if (state.ui.replay !== null || state.ui.liveSeq === 0) return state;
      return seekReplay(state, {
        seq: state.ui.liveSeq,
        clock: 0,
        playing: false,
        lastTick: null,
        buffered: 0,
        loadSeq: null,
        resumePlay: false,
        older: null,
      });
    }

    case "replaySeek": {
      const liveSeq = state.ui.liveSeq;
      if (liveSeq === 0) return state;
      const seq = Math.min(Math.max(0, Math.trunc(action.seq)), liveSeq);
      const current = state.ui.replay;
      if (current !== null && current.seq === seq && !current.playing && current.loadSeq === null) return state;
      return seekReplay(state, {
        seq,
        clock: current?.clock ?? 0,
        playing: false,
        lastTick: null,
        buffered: current?.buffered ?? 0,
        loadSeq: null,
        resumePlay: false,
        older: current?.older ?? null,
      });
    }

    case "replayPlay": {
      const liveSeq = state.ui.liveSeq;
      const current = state.ui.replay;
      if (liveSeq === 0 || current?.playing === true) return state;
      // Playing from the end of the run starts it again from the beginning.
      const from = current === null || current.seq >= liveSeq ? 0 : current.seq;
      return seekReplay(state, {
        seq: from,
        clock: current?.clock ?? 0,
        playing: true,
        lastTick: null,
        buffered: current?.buffered ?? 0,
        loadSeq: null,
        resumePlay: false,
        older: current?.older ?? null,
      });
    }

    case "historyLoaded": {
      const current = state.ui.replay;
      if (current === null || current.loadSeq !== action.seq || state.live.projectId !== action.projectId) return state;
      // A window that ends short of the seq (the daemon holds fewer events) shows its last event rather than asking again.
      const seq = Math.min(action.seq, action.window.endSeq);
      return seekReplay(state, {
        ...current,
        seq,
        clock: current.clock,
        playing: current.resumePlay,
        lastTick: null,
        loadSeq: null,
        resumePlay: false,
        older: action.window,
      });
    }

    case "replayPause": {
      const current = state.ui.replay;
      if (current === null || !current.playing) return state;
      return { ...state, ui: { ...state.ui, replay: { ...current, playing: false, lastTick: null } } };
    }

    case "replaySpeed": {
      if (state.ui.replaySpeed === action.speed) return state;
      // Time already played runs at the old speed. While playing, settle it up to `now` first, so the new speed starts there.
      const settled =
        action.now !== undefined && state.ui.replay?.playing === true
          ? reduceSwarmState(state, { type: "tick", now: action.now })
          : state;
      return { ...settled, ui: { ...settled.ui, replaySpeed: action.speed } };
    }

    case "goLive": {
      if (state.ui.replay === null) return state;
      const ui: SwarmUi = {
        ...state.ui,
        replay: null,
        mood: computeMood(state.live, state.ui.now, state.ui.mood),
      };
      return { ...state, model: state.live, ui };
    }

    case "tick": {
      // Mood ticks come from the 1s Date.now() timer; playback ticks come from requestAnimationFrame (performance.now()).
      // Mixing the two clock domains would jump replay.clock by decades and end playback on the next mood tick.
      const isMoodOnly = action.source === "mood";
      const replay = isMoodOnly ? state.ui.replay : replayAfterTick(state, action.now);
      // The displayed model is rebuilt only when the position moves to another seq.
      const displayed =
        !isMoodOnly && replay !== null && state.ui.replay !== null && replay.seq !== state.ui.replay.seq && replay.loadSeq === null
          ? modelFor(state, replay)
          : state.model;
      const nextNow = isMoodOnly || replay === null ? action.now : state.ui.now;
      const mood = computeMood(displayed, moodNowFor(replay, nextNow), state.ui.mood);
      const minuteChanged = Math.floor(nextNow / 60_000) !== Math.floor(state.ui.now / 60_000);
      const moodChanged = mood.mood !== state.ui.mood.mood || mood.since !== state.ui.mood.since;
      if (!moodChanged && !minuteChanged && replay === state.ui.replay) return state;
      return { ...state, model: displayed, ui: { ...state.ui, mood, now: nextNow, replay } };
    }
  }
}

/** The clock that mood is judged against: the replay position while replaying, the wall clock otherwise. */
function moodNowFor(replay: ReplayState | null, now: number): number {
  return replay === null ? now : replay.clock;
}

/** Shows the replayed model at `replay.seq`, and keeps the selection and hover to workers that model contains. */
/**
 * The replay state once the playback clock reaches `now`. Pure: the tick action applies it, and the playback driver
 * reads it to decide whether a frame changes what the view shows before it dispatches anything.
 */
export function replayAfterTick(state: SwarmState, now: number): ReplayState | null {
  const replay = state.ui.replay;
  if (replay === null || !replay.playing) return replay;
  if (replay.lastTick === null) return { ...replay, lastTick: now };
  const window = windowFor(state.history, replay.older, replay.seq);
  // Playback is at a seq no loaded window holds: stop, and ask for the window that continues from here.
  if (window === null) return { ...replay, playing: false, lastTick: null, loadSeq: replay.seq, resumePlay: true };
  const deltaMs = Math.max(0, now - replay.lastTick);
  const clock = replay.clock + deltaMs * state.ui.replaySpeed;
  const seq = Math.min(state.ui.liveSeq, seqAtClock(window, clock, replay.seq));
  const older = replay.older;
  // The older window ran out with events still to play, and the live window does not hold the next one: load on.
  if (older !== null && window === older.history && seq >= older.endSeq && older.endSeq < state.ui.liveSeq && !answersSeq(state.history, older.endSeq + 1)) {
    return { ...replay, seq: older.endSeq, clock, lastTick: now, playing: false, loadSeq: older.endSeq + 1, resumePlay: true };
  }
  return { ...replay, seq, clock, lastTick: now, playing: seq < state.ui.liveSeq };
}

/** The window that answers `seq`: the live window when it holds the seq, else the loaded older window, else none. */
function windowFor(live: SwarmHistory, older: LoadedWindow | null, seq: number): SwarmHistory | null {
  if (answersSeq(live, seq)) return live;
  if (older !== null && seq <= older.endSeq && answersSeq(older.history, seq)) return older.history;
  return null;
}

/** The model to show at the replay's seq. Falls back to the current view when no window answers. */
function modelFor(state: SwarmState, replay: ReplayState): SwarmModel {
  const window = windowFor(state.history, replay.older, replay.seq);
  if (window === null) return state.model;
  return modelAtSeq(window, state.live.projectId, replay.seq) ?? state.model;
}

/**
 * Moves the replay to `replay.seq`. When a window holds the seq, the view shows its model at that seq. When none does,
 * the view keeps what it showed and the replay waits for a load (`loadSeq`), so the live view is never blocked.
 */
function seekReplay(state: SwarmState, replay: ReplayState): SwarmState {
  const window = windowFor(state.history, replay.older, replay.seq);
  if (window === null) {
    const waiting: ReplayState = {
      ...replay,
      playing: false,
      lastTick: null,
      loadSeq: replay.seq,
      resumePlay: replay.playing || replay.resumePlay,
    };
    return settle(state, state.live, state.history, state.ui.announcement, waiting, state.model);
  }
  const model = modelAtSeq(window, state.live.projectId, replay.seq) ?? state.model;
  const clock = clockAt(window, replay.seq) ?? replay.clock;
  const resolved: ReplayState = { ...replay, clock, loadSeq: null, resumePlay: false };
  return settle(state, state.live, state.history, state.ui.announcement, resolved, model);
}

/**
 * Stores the next live model and log, and derives what the view shows. While replaying the view keeps its replayed
 * model, and the live model is only buffered. `displayed` overrides the model shown when given.
 */
function settle(
  state: SwarmState,
  live: SwarmModel,
  history: SwarmHistory,
  announcement: Announcement | null,
  replay: ReplayState | null,
  displayed?: SwarmModel,
): SwarmState {
  const view = displayed ?? (replay === null ? live : state.model);
  const selectedWorkerId =
    state.ui.selectedWorkerId !== null && workerById(view, state.ui.selectedWorkerId) === null ? null : state.ui.selectedWorkerId;
  const hoveredWorkerId =
    state.ui.hoveredWorkerId !== null && workerById(view, state.ui.hoveredWorkerId) === null ? null : state.ui.hoveredWorkerId;
  const mood = computeMood(view, moodNowFor(replay, state.ui.now), state.ui.mood);
  const ui: SwarmUi = {
    ...state.ui,
    liveSeq: live.lastSeq,
    replay,
    announcement,
    selectedWorkerId,
    hoveredWorkerId,
    mood,
  };
  return { model: view, live, history, ui };
}

function applyEvents(state: SwarmState, items: readonly ReducibleEnvelope[], origin: "live" | "backfill"): SwarmState {
  let live = state.live;
  let announcement = state.ui.announcement;
  // Live events that arrive during a replay are applied to the live model and logged, but never announced: the
  // announcement belongs to the moment the event happens, and a replay is not that moment.
  const announcing = origin === "live" && state.ui.replay === null;
  let appendedCount = 0;
  // The batch is committed once, at the end: the log is copied once per dispatch, not once per event.
  const applied: ReducibleEnvelope[] = [];
  const snapshots: HistorySnapshot[] = [];
  let count = endCount(state.history);
  for (const item of items) {
    const before = live;
    live = reduce(live, item);
    if (live === before) continue;
    // A live event that applies directly is announced, and so is each held event it releases from behind a gap, in
    // seq order. Duplicates, ignored events and backfill never announce.
    const released = before.pending.filter((held) => held.seq > before.lastSeq && held.seq <= live.lastSeq);
    const newly = item.seq === before.lastSeq + 1 ? [item, ...released] : [];
    if (announcing) {
      for (const envelope of newly) {
        const text = announcementFor(envelope, live);
        if (text !== null) announcement = { id: (announcement?.id ?? 0) + 1, text };
      }
    }
    appendedCount += newly.length;
    for (const envelope of newly) {
      applied.push(envelope);
      count += 1;
      if (count % SNAPSHOT_INTERVAL === 0) snapshots.push({ count, model: withoutBuffer(live) });
    }
  }
  const history = commitApplied(state.history, applied, snapshots);
  if (live === state.live) return state;
  const replay = state.ui.replay === null ? null : { ...state.ui.replay, buffered: state.ui.replay.buffered + appendedCount };
  return settle(state, live, history, announcement, replay);
}

/** The sentence a screen reader hears for an important live event. Null for everything else. */
export function announcementFor(envelope: ReducibleEnvelope, model: SwarmModel): string | null {
  if (isOpaqueEnvelope(envelope)) return null;
  const event: SwarmEvent = envelope.event;
  switch (event.t) {
    case "phase.completed":
      return `Phase ${PHASE_LABEL[event.phase]} complete`;
    case "task.failed": {
      const worker = workerById(model, event.id);
      const who = worker === null ? event.id : `@${worker.handle}`;
      return event.retrying ? `Worker ${who} failed, retrying` : `Worker ${who} failed`;
    }
    case "question.pending":
      return "Inko has a question for you";
    default:
      return null;
  }
}

export interface SwarmStore {
  getState(): SwarmState;
  subscribe(listener: () => void): () => void;
  dispatch(action: SwarmAction): void;
  /**
   * Where a replay seek before the live window reads older events from (the daemon's paged `swarm.events.since`). Without a
   * pager, such a seek keeps waiting and the live view is unaffected.
   */
  setHistoryPager(pager: HistoryPager | null): void;
}

export function createSwarmStore(options: { readonly now?: () => number } = {}): SwarmStore {
  const clock = options.now ?? (() => Date.now());
  let state = initialSwarmState(clock());
  const listeners = new Set<() => void>();
  let pager: HistoryPager | null = null;
  // The loadSeq a back-load is running for, so one seq never starts two loads.
  let loadingSeq: number | null = null;

  const startLoadIfWaiting = (): void => {
    const replay = state.ui.replay;
    const seq = replay?.loadSeq ?? null;
    const projectId = state.live.projectId;
    if (replay === null || seq === null || pager === null || projectId === null || loadingSeq === seq) return;
    const readPages = pager;
    const older = replay.older;
    // Playback crossed the end of the older window: continue from its end, with the model it already reached.
    const continues = older !== null && seq === older.endSeq + 1;
    loadingSeq = seq;
    const isCurrent = (): boolean => state.ui.replay?.loadSeq === seq && state.live.projectId === projectId;
    const options =
      continues && older !== null
        ? {
            projectId,
            seq,
            base: {
              seq: older.endSeq,
              model: modelAtSeq(older.history, projectId, older.endSeq) ?? state.model,
              clock: newestClock(older.history, older.endSeq),
            },
            isCurrent,
          }
        : { projectId, seq, isCurrent };
    loadWindow(readPages, options)
      .then((window) => {
        loadingSeq = null;
        if (window !== null) store.dispatch({ type: "historyLoaded", projectId, seq, window });
      })
      .catch(() => {
        // The source failed: the replay keeps waiting. A later seek or tick asks again.
        loadingSeq = null;
      });
  };

  const store: SwarmStore = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch: (action) => {
      const next = reduceSwarmState(state, action);
      if (next === state) return;
      state = next;
      for (const listener of [...listeners]) listener();
      startLoadIfWaiting();
    },
    setHistoryPager: (next) => {
      pager = next;
      startLoadIfWaiting();
    },
  };
  return store;
}

/** Subscribes a React component to the store. Returns the store's own state object, so it is stable between changes. */
export function useSwarmState(store: SwarmStore): SwarmState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
