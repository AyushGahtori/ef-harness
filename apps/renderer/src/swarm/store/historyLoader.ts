import { closeGaps, reduce } from "./reducer.js";
import { createSwarmModel, type ReducibleEnvelope, type SwarmModel } from "./model.js";
import { entryAt, HISTORY_WINDOW_EVENTS, snapshotDue, withoutBuffer, type HistorySnapshot, type SwarmHistory } from "./history.js";

/**
 * Loads an older window of the run from the daemon, for a replay seek or playback that the live window no longer holds.
 * The loader pages `swarm.events.since` in seq order and reduces every event exactly as the live path does, so the
 * window it builds answers the same as the uncapped history would (replay equivalence, history.test).
 *
 * Two shapes:
 *  - from the start: the base is the applied state at `seq - window / 2`, read from genesis. Used for a seek past the
 *    window's start, where no earlier state is known.
 *  - from a base: the caller already knows the applied state at a seq (the end of the last window), so the loader reads
 *    forward from there and never goes back to genesis. Used when playback crosses the end of a loaded window.
 *
 * The window holds at most `window` entries after its base and stops there, so a load never holds more than that.
 */

export interface HistoryPage {
  readonly items: readonly ReducibleEnvelope[];
  readonly hasMore: boolean;
  readonly nextAfterSeq: number;
}

/** Reads one page of the run after `afterSeq`. The renderer's pager calls the daemon's `swarm.events.since`. */
export type HistoryPager = (projectId: string, afterSeq: number, limit: number) => Promise<HistoryPage>;

export interface KnownBase {
  /** The seq the base reflects. Events at or below it are not in the window. */
  readonly seq: number;
  readonly model: SwarmModel;
  /** The newest timed event at or below `seq`, or null. */
  readonly clock: number | null;
}

export interface LoadedWindow {
  readonly history: SwarmHistory;
  /** The last seq the window holds. Playback past it needs another load. */
  readonly endSeq: number;
}

export interface LoadOptions {
  readonly projectId: string;
  /** The seq the window must answer for. */
  readonly seq: number;
  /** When given, the load starts from this known base. Otherwise it reads from the start of the run. */
  readonly base?: KnownBase;
  /** Entries after the base, at most. */
  readonly window?: number;
  /** Events per page. */
  readonly pageLimit?: number;
  /** Returns false once the load is no longer wanted (the replay moved, the project changed). The load then stops. */
  readonly isCurrent: () => boolean;
  /** Waits before retrying a page the transport refused as busy (a backfill is in flight). */
  readonly wait?: (ms: number) => Promise<void>;
}

/** The window a replay seek loads: half of the live window, so one load serves both sides of a seek. */
export const REPLAY_LOAD_WINDOW = Math.floor(HISTORY_WINDOW_EVENTS / 2);

const BUSY_RETRY_MS = 100;

/** Loads the window for one seq. Returns null when the load was abandoned because it was no longer wanted. */
export async function loadWindow(pager: HistoryPager, options: LoadOptions): Promise<LoadedWindow | null> {
  const window = options.window ?? REPLAY_LOAD_WINDOW;
  const limit = options.pageLimit ?? 200;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // Genesis reads reduce every event up to the base's seq. A known base starts at its own seq.
  const baseSeq = options.base !== undefined ? options.base.seq : Math.max(0, options.seq - Math.floor(window / 2));
  let model: SwarmModel = options.base !== undefined ? options.base.model : createSwarmModel(options.projectId);
  let baseClock: number | null = options.base !== undefined ? options.base.clock : null;
  let baseModel: SwarmModel | null = options.base !== undefined ? options.base.model : null;
  let cursor = options.base !== undefined ? options.base.seq : 0;
  const log: ReducibleEnvelope[] = [];
  const snapshots: HistorySnapshot[] = [];
  let endSeq = baseSeq;

  for (;;) {
    if (!options.isCurrent()) return null;
    const page = await pageWithRetry(pager, options.projectId, cursor, limit, wait);
    if (!options.isCurrent()) return null;
    let full = false;
    for (const item of page.items) {
      if (item.seq <= baseSeq) {
        // Read to the base only: this event is part of the base, so it is not kept.
        model = closeGaps(reduce(model, item));
        const at = entryAt(item);
        if (at !== null) baseClock = at;
        continue;
      }
      if (baseModel === null) baseModel = withoutBuffer(model);
      if (log.length >= window) {
        full = true;
        break;
      }
      const previous = log.length;
      model = closeGaps(reduce(model, item));
      log.push(item);
      endSeq = item.seq;
      if (snapshotDue(previous, log.length)) snapshots.push({ count: log.length, model: withoutBuffer(model) });
    }
    cursor = page.nextAfterSeq;
    if (full || !page.hasMore) break;
  }
  if (baseModel === null) baseModel = withoutBuffer(model);
  const history: SwarmHistory = {
    log,
    snapshots: [{ count: 0, model: baseModel }, ...snapshots],
    offset: 0,
    baseSeq,
    baseClock,
  };
  return { history, endSeq };
}

async function pageWithRetry(
  pager: HistoryPager,
  projectId: string,
  afterSeq: number,
  limit: number,
  wait: (ms: number) => Promise<void>,
): Promise<HistoryPage> {
  for (;;) {
    try {
      return await pager(projectId, afterSeq, limit);
    } catch (error) {
      // The transport takes one page request at a time. A busy answer means a backfill holds it: wait and ask again.
      if ((error as { readonly code?: unknown } | null)?.code !== "busy") throw error;
      await wait(BUSY_RETRY_MS);
    }
  }
}
