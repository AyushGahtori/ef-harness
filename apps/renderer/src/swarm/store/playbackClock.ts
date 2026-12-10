import { replayAfterTick, type SwarmStore } from "./swarmStore.js";

/** Requests and cancels animation frames. The browser supplies them; tests pass a scheduler they step by hand. */
export interface FrameScheduler {
  request(callback: (time: number) => void): number;
  cancel(handle: number): void;
}

export const browserFrames: FrameScheduler = {
  request: (callback) => requestAnimationFrame(callback),
  cancel: (handle) => cancelAnimationFrame(handle),
};

/** Clocks started and not yet stopped. A leak shows as a count that does not return to zero. */
let running = 0;

/** How many playback clocks are running now. */
export function runningPlaybackClocks(): number {
  return running;
}

/**
 * Advances the replay clock once per animation frame while playback runs. A clock stops itself when playback pauses,
 * reaches the newest event, or is stopped by the caller. The returned function stops the clock: it cancels the frame
 * that is queued, and it is safe to call more than once. The view starts a clock while playing, and its effect cleanup
 * calls the stop function on pause, on Go live, and on unmount.
 */
export function startPlaybackClock(store: SwarmStore, frames: FrameScheduler = browserFrames): () => void {
  let handle: number | null = null;
  let stopped = false;
  running += 1;

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    running -= 1;
    if (handle !== null) frames.cancel(handle);
    handle = null;
  };

  const frame = (time: number): void => {
    handle = null;
    if (stopped) return;
    const state = store.getState();
    const replay = state.ui.replay;
    if (replay === null || !replay.playing) {
      stop();
      return;
    }
    // Most frames move the clock without changing the position shown. Only a new seq, the end of the run, or the first
    // frame (which starts the clock) is dispatched, so the view re-renders per position change rather than per frame.
    const next = replayAfterTick(state, time);
    if (next === null || next.seq !== replay.seq || next.playing !== replay.playing || replay.lastTick === null) {
      store.dispatch({ type: "tick", now: time });
    }
    if (store.getState().ui.replay?.playing === true) {
      handle = frames.request(frame);
    } else {
      stop();
    }
  };

  handle = frames.request(frame);
  return stop;
}
