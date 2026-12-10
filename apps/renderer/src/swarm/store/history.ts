import { closeGaps, reduce } from "./reducer.js";
import { createSwarmModel, isOpaqueEnvelope, type ReducibleEnvelope, type SwarmModel } from "./model.js";

/**
 * The applied event log and the replay index, kept as a window. Every envelope the live model applies is appended
 * in applied (seq) order, including events released from behind a gap. A snapshot of the applied state is kept every
 * SNAPSHOT_INTERVAL entries. Once the log holds more than HISTORY_WINDOW_EVENTS entries, the oldest entries are
 * dropped: the oldest snapshot still kept becomes the base (the applied state before the window), and everything
 * older goes. Older events stay in the daemon; a seek before the window loads them (historyLoader.ts).
 */

/** A full applied model is kept after every this many log entries. */
export const SNAPSHOT_INTERVAL = 256;

/**
 * Entries kept in memory. Measured at about 200 bytes per event with its snapshots (the reef simulator's mix), so this
 * window is about 10 MB, inside the 20 MB budget with room for larger payloads.
 */
export const HISTORY_WINDOW_EVENTS = 50_000;

export interface HistorySnapshot {
  /** How many entries of the whole run the model already reflects (absolute, from the first event). */
  readonly count: number;
  /** The applied state after `count` entries. Buffered (not yet applied) envelopes are never part of it. */
  readonly model: SwarmModel;
}

export interface SwarmHistory {
  /** Entries from absolute index `offset` onward, in seq order. */
  readonly log: readonly ReducibleEnvelope[];
  /** Snapshots in count order. When `offset > 0` the first one is the base, at count `offset`. */
  readonly snapshots: readonly HistorySnapshot[];
  /** How many entries precede `log[0]` (the base's count). */
  readonly offset: number;
  /** The seq the base reflects: every event at or below it is in the base, not in `log`. 0 for a window from the start. */
  readonly baseSeq: number;
  /** The event time of the newest timed entry at or below the base, or null when none. */
  readonly baseClock: number | null;
}

export const EMPTY_HISTORY: SwarmHistory = Object.freeze({
  log: Object.freeze([]),
  snapshots: Object.freeze([]),
  offset: 0,
  baseSeq: 0,
  baseClock: null,
});

/** True when a log that grew from `previousCount` to `nextCount` entries crossed a snapshot boundary. */
export function snapshotDue(previousCount: number, nextCount: number): boolean {
  return Math.floor(nextCount / SNAPSHOT_INTERVAL) > Math.floor(previousCount / SNAPSHOT_INTERVAL);
}

/** The applied state only. Buffered envelopes are dropped from the copy, because the log has not applied them yet. */
export function withoutBuffer(model: SwarmModel): SwarmModel {
  if (model.pending.length === 0 && !model.needsBackfill) return model;
  return { ...model, pending: [], needsBackfill: false };
}

/** The event time of an envelope. Opaque envelopes (unknown or unreadable) carry none. */
export function entryAt(envelope: ReducibleEnvelope): number | null {
  return isOpaqueEnvelope(envelope) ? null : envelope.event.at;
}

/** How many log entries have `seq` at or below the given seq. The log is in seq order, so this is a binary search. */
export function entriesUpTo(log: readonly ReducibleEnvelope[], seq: number): number {
  let low = 0;
  let high = log.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const entry = log[middle];
    if (entry !== undefined && entry.seq <= seq) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** True when the window can answer for `seq`: the base reflects everything up to it, and the window holds the rest. */
export function answersSeq(history: SwarmHistory, seq: number): boolean {
  return seq >= history.baseSeq;
}

/**
 * The model exactly as it stood after every applied event with seq at or below `seq`, or null when `seq` lies before the
 * window (the base cannot be rewound). The seek starts from the nearest snapshot at or before that point and replays the
 * log from there. A seq gap in the log is treated as absent, the same way the live path closes a gap after a backfill.
 */
export function modelAtSeq(history: SwarmHistory, projectId: string | null, seq: number): SwarmModel | null {
  if (!answersSeq(history, seq)) return null;
  const count = history.offset + entriesUpTo(history.log, seq);
  // The base snapshot sits at `offset`. A window from the start of the run has none, and starts from the empty model.
  let start: HistorySnapshot | undefined = history.snapshots.find((snapshot) => snapshot.count === history.offset);
  if (start === undefined) {
    if (history.offset > 0) return null;
    start = { count: 0, model: createSwarmModel(projectId) };
  }
  for (const snapshot of history.snapshots) {
    if (snapshot.count <= count && snapshot.count > start.count) start = snapshot;
  }
  let model = start.model;
  for (let index = start.count; index < count; index += 1) {
    const entry = history.log[index - history.offset];
    if (entry !== undefined) model = closeGaps(reduce(model, entry));
  }
  return model;
}

/** The time of the newest timed event at or below `seq` in the window (base included), or null when there is none. */
export function newestClock(history: SwarmHistory, seq: number): number | null {
  for (let index = entriesUpTo(history.log, seq) - 1; index >= 0; index -= 1) {
    const entry = history.log[index];
    if (entry === undefined) continue;
    const at = entryAt(entry);
    if (at !== null) return at;
  }
  return history.baseClock;
}

/**
 * The event time at a seq: the time of the newest applied event at or below it. Before the first timed event it is
 * one millisecond before that event, so playback from the start reaches the first event on its first step. Null when
 * the seq lies before the window.
 */
export function clockAt(history: SwarmHistory, seq: number): number | null {
  if (!answersSeq(history, seq)) return null;
  const newest = newestClock(history, seq);
  if (newest !== null) return newest;
  for (const entry of history.log) {
    const at = entryAt(entry);
    if (at !== null) return at - 1;
  }
  return 0;
}

/**
 * The seq that playback reaches when its clock moves to `clock`. It only moves forward from `fromSeq`. An entry
 * without a time (opaque) is passed over with the entry before it.
 */
export function seqAtClock(history: SwarmHistory, clock: number, fromSeq: number): number {
  let index = entriesUpTo(history.log, fromSeq);
  while (index < history.log.length) {
    const entry = history.log[index];
    if (entry === undefined) break;
    const at = entryAt(entry);
    if (at !== null && at > clock) break;
    index += 1;
  }
  if (index === 0) return fromSeq;
  return Math.max(fromSeq, history.log[index - 1]?.seq ?? fromSeq);
}

/** The absolute count (entries the window has seen so far, counting the base) at the end of the window. */
export function endCount(history: SwarmHistory): number {
  return history.offset + history.log.length;
}

/**
 * Appends the envelopes one batch applied, with the snapshots taken at the boundaries it crossed, and drops the oldest
 * entries past the window. The live path calls it once per store dispatch, so the log is copied once per dispatch
 * rather than once per event.
 */
export function commitApplied(
  history: SwarmHistory,
  applied: readonly ReducibleEnvelope[],
  newSnapshots: readonly HistorySnapshot[],
): SwarmHistory {
  if (applied.length === 0) return history;
  const grown: SwarmHistory = {
    ...history,
    log: [...history.log, ...applied],
    snapshots: newSnapshots.length === 0 ? history.snapshots : [...history.snapshots, ...newSnapshots],
  };
  return trimToWindow(grown, HISTORY_WINDOW_EVENTS);
}

/** Appends the envelopes one step applied, takes a snapshot at a boundary, and drops the oldest entries past the window. */
export function appendApplied(history: SwarmHistory, applied: readonly ReducibleEnvelope[], live: SwarmModel): SwarmHistory {
  if (applied.length === 0) return history;
  const previous = endCount(history);
  const next = previous + applied.length;
  const snapshot = snapshotDue(previous, next) ? [{ count: next, model: withoutBuffer(live) }] : [];
  return commitApplied(history, applied, snapshot);
}

/**
 * Drops the oldest entries until at most `window` remain, cutting at a snapshot. The new base is the newest snapshot
 * at or before the cut, so it is never rebuilt. Does nothing while the log is within the window or no snapshot fits.
 */
export function trimToWindow(history: SwarmHistory, window: number): SwarmHistory {
  const end = history.offset + history.log.length;
  if (history.log.length <= window + SNAPSHOT_INTERVAL) return history;
  const cut = end - window;
  let base: HistorySnapshot | null = null;
  for (const snapshot of history.snapshots) {
    if (snapshot.count <= cut && snapshot.count > history.offset) base = snapshot;
  }
  if (base === null) return history;
  const keepFrom = base.count;
  const drop = keepFrom - history.offset;
  const dropped = history.log.slice(0, drop);
  let baseClock = history.baseClock;
  for (let index = dropped.length - 1; index >= 0; index -= 1) {
    const at = entryAt(dropped[index] as ReducibleEnvelope);
    if (at !== null) {
      baseClock = at;
      break;
    }
  }
  return {
    log: history.log.slice(drop),
    snapshots: history.snapshots.filter((snapshot) => snapshot.count >= keepFrom),
    offset: keepFrom,
    baseSeq: dropped[dropped.length - 1]?.seq ?? history.baseSeq,
    baseClock,
  };
}
