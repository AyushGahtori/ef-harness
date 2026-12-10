import {
  decodeSwarmEvent,
  SWARM_EVENTS_SINCE_MAX_LIMIT,
  type SwarmEventsSinceResult,
} from "@ef-harness/shared-contracts/swarm-events.js";
import type { ReducibleEnvelope } from "./store/model.js";
import type { SwarmStore } from "./store/swarmStore.js";

/** A transport failure the source can recover from. The code says what kind it was. */
export class SwarmTransportError extends Error {
  readonly code: "timeout" | "rpc_error" | "busy" | "malformed" | "cancelled";

  constructor(code: SwarmTransportError["code"], message: string) {
    super(message);
    this.name = "SwarmTransportError";
    this.code = code;
  }
}

export interface SwarmSinceParams {
  readonly projectId: string;
  readonly afterSeq: number;
  readonly limit: number;
}

/** One live `swarm.event` from the daemon's `events.batch` stream: `{projectId, seq, event}`. */
export interface LiveSwarmBatch {
  readonly projectId: string;
  readonly seq: number;
  readonly event: unknown;
}

/**
 * The two things the source needs from the daemon: the paged RPC and the live stream. The renderer provides
 * a real one (`liveSwarmTransport.ts`, over LivePreloadPort). Tests use a named double (`SwarmTransportDouble`).
 */
export interface SwarmTransport {
  eventsSince(params: SwarmSinceParams): Promise<SwarmEventsSinceResult>;
  subscribeLive(listener: (batch: LiveSwarmBatch) => void): () => void;
  /**
   * Abandons the page request in flight, if any. The source calls it when it stops or switches project, so the
   * abandoned request cannot leave the transport busy for the next project's first page.
   */
  cancelInFlight?(): void;
}

export type Scheduler = (callback: () => void, delayMs: number) => () => void;

export const defaultScheduler: Scheduler = (callback, delayMs) => {
  const handle = setTimeout(callback, delayMs);
  return () => {
    clearTimeout(handle);
  };
};

export interface SwarmSourceOptions {
  readonly store: SwarmStore;
  readonly transport: SwarmTransport;
  readonly clock?: () => number;
  readonly schedule?: Scheduler;
  readonly pageLimit?: number;
  readonly retryBaseMs?: number;
  readonly retryMaxMs?: number;
}

/**
 * Feeds the store from the daemon (spec §12 "reopened mid-run", §6.1).
 *
 * `start(projectId)`:
 *  1. resets the store and subscribes to the live stream FIRST, so no event published after the backfill's
 *     cursor can be missed;
 *  2. pages `swarm.events.since` from the store's cursor until `hasMore` is false, with `hydrating` set, so
 *     the view rebuilds from stored events with no animation;
 *  3. closes any gap the final page could not fill (the server holds no rows in it);
 *  4. marks the connection `live`.
 *
 * A gap in the live stream, a resync, or a failed page triggers a backfill from the store's cursor. Backfills
 * are single-flight: a request that arrives while one runs marks it dirty and it loops once more. A failed
 * backfill retries with exponential backoff and sets `reconnecting` until it succeeds.
 */
export class SwarmSource {
  private readonly store: SwarmStore;
  private readonly transport: SwarmTransport;
  private readonly clock: () => number;
  private readonly schedule: Scheduler;
  private readonly pageLimit: number;
  private readonly retryBaseMs: number;
  private readonly retryMaxMs: number;

  private projectId: string | null = null;
  private generation = 0;
  private unsubscribe: (() => void) | null = null;
  private inFlight = false;
  private dirty = false;
  private paused = false;
  private attempt = 0;
  private cancelRetry: (() => void) | null = null;
  /** Live requests waiting for or holding the transport. While any is pending, history pages are refused. */
  private livePending = 0;
  /** The history page holding the transport, if any. Live requests wait for it to finish. */
  private historyPage: Promise<unknown> | null = null;

  constructor(options: SwarmSourceOptions) {
    this.store = options.store;
    this.transport = options.transport;
    this.clock = options.clock ?? (() => Date.now());
    this.schedule = options.schedule ?? defaultScheduler;
    this.pageLimit = clampLimit(options.pageLimit ?? 200);
    this.retryBaseMs = options.retryBaseMs ?? 1_000;
    this.retryMaxMs = options.retryMaxMs ?? 15_000;
    // A replay seek before the live window pages older events through the same transport. While a backfill holds it,
    // the pager answers busy, and the store's loader waits and asks again, so live sync never loses the slot.
    this.store.setHistoryPager(async (projectId, afterSeq, limit) => {
      // Live goes first: a history page is only started when no live request is pending, and never beside one.
      if (this.livePending > 0 || this.historyPage !== null) {
        throw new SwarmTransportError("busy", "a live request is pending");
      }
      const page = this.transport.eventsSince({ projectId, afterSeq, limit });
      this.historyPage = page.catch(() => undefined);
      try {
        const result = await page;
        checkPage(result, projectId, afterSeq);
        return { items: pageItems(result, projectId), hasMore: result.hasMore, nextAfterSeq: result.nextAfterSeq };
      } finally {
        this.historyPage = null;
      }
    });
  }

  get currentProjectId(): string | null {
    return this.projectId;
  }

  start(projectId: string, projectTitle: string | null = null): void {
    if (this.projectId === projectId && this.unsubscribe !== null) {
      this.store.dispatch({ type: "title", projectTitle });
      return;
    }
    this.stopInternal();
    this.projectId = projectId;
    const generation = this.generation;
    this.store.dispatch({ type: "reset", projectId, projectTitle, now: this.clock() });
    // Subscribe before the first page: an event published after the page's cursor then arrives live, never lost.
    this.unsubscribe = this.transport.subscribeLive((batch) => {
      this.onLive(generation, batch);
    });
    this.requestBackfill(generation);
  }

  stop(): void {
    this.stopInternal();
    this.projectId = null;
    this.store.dispatch({ type: "reset", projectId: null, now: this.clock() });
  }

  /** Replay mode: the live stream is ignored and the connection reads `paused`. The store keeps its cursor. */
  pause(): void {
    if (this.projectId === null || this.paused) return;
    this.paused = true;
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.store.dispatch({ type: "sync", connection: "paused" });
  }

  /**
   * Catches up from the store's cursor. The runtime calls it when the daemon restarted (a new stream epoch): events
   * published while it was down are read from the store, and the reducer drops any seq it already holds. Ignored while
   * stopped or in replay.
   */
  resync(): void {
    this.requestBackfill(this.generation);
  }

  /** Leaves replay and catches up from the store's cursor. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.store.dispatch({ type: "sync", connection: "reconnecting" });
    this.requestBackfill(this.generation);
  }

  private stopInternal(): void {
    // A page can only be in flight while a stream is subscribed, so only then is there something to cancel.
    const wasSubscribed = this.unsubscribe !== null;
    this.generation += 1;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (wasSubscribed) this.transport.cancelInFlight?.();
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.inFlight = false;
    this.dirty = false;
    this.paused = false;
    this.attempt = 0;
  }

  private onLive(generation: number, batch: LiveSwarmBatch): void {
    if (generation !== this.generation || this.paused || this.projectId === null) return;
    const envelope = envelopeFromLive(batch, this.projectId);
    if (envelope === null) return;
    this.store.dispatch({ type: "events", items: [envelope], origin: "live" });
    if (this.store.getState().model.needsBackfill) this.requestBackfill(generation);
  }

  private requestBackfill(generation: number): void {
    if (generation !== this.generation || this.paused || this.projectId === null) return;
    if (this.inFlight) {
      this.dirty = true;
      return;
    }
    this.inFlight = true;
    this.dirty = false;
    this.cancelRetry?.();
    this.cancelRetry = null;
    void this.runBackfill(generation);
  }

  private async runBackfill(generation: number): Promise<void> {
    try {
      do {
        this.dirty = false;
        await this.backfillOnce(generation);
        if (generation !== this.generation) return;
      } while (this.dirty && !this.paused);
      this.inFlight = false;
      this.attempt = 0;
      if (!this.paused) this.store.dispatch({ type: "sync", connection: "live", hydrating: false });
    } catch {
      if (generation !== this.generation) return;
      this.inFlight = false;
      this.store.dispatch({ type: "sync", connection: "reconnecting", hydrating: false });
      this.scheduleRetry(generation);
    }
  }

  private async backfillOnce(generation: number): Promise<void> {
    const projectId = this.projectId;
    if (projectId === null) return;
    this.store.dispatch({ type: "sync", hydrating: true });
    let cursor = this.store.getState().model.lastSeq;
    for (;;) {
      const page = await this.livePage({ projectId, afterSeq: cursor, limit: this.pageLimit });
      if (generation !== this.generation) return;
      checkPage(page, projectId, cursor);
      const items = pageItems(page, projectId);
      if (items.length > 0) this.store.dispatch({ type: "events", items, origin: "backfill" });
      if (!page.hasMore) {
        // The last page holds every row up to the server's head, so a hole left in the log is permanent.
        this.store.dispatch({ type: "closeGaps" });
        return;
      }
      cursor = page.nextAfterSeq;
    }
  }

  /**
   * One live page. It waits for a history page already on the transport to finish, so the single-flight slot is never
   * refused to live. Its pending count keeps new history pages from starting meanwhile.
   */
  private async livePage(params: SwarmSinceParams): Promise<SwarmEventsSinceResult> {
    this.livePending += 1;
    try {
      while (this.historyPage !== null) await this.historyPage;
      return await this.transport.eventsSince(params);
    } finally {
      this.livePending -= 1;
    }
  }

  private scheduleRetry(generation: number): void {
    this.attempt += 1;
    const delay = Math.min(this.retryMaxMs, this.retryBaseMs * 2 ** (this.attempt - 1));
    this.cancelRetry?.();
    this.cancelRetry = this.schedule(() => {
      this.cancelRetry = null;
      this.requestBackfill(generation);
    }, delay);
  }
}

function clampLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) return 200;
  return Math.min(limit, SWARM_EVENTS_SINCE_MAX_LIMIT);
}

/** Validates the page before any event is applied. A page that fails the check is an error, not partial data. */
function checkPage(page: SwarmEventsSinceResult, projectId: string, cursor: number): void {
  if (page.projectId !== projectId) {
    throw new SwarmTransportError("malformed", `swarm page is for ${page.projectId}, expected ${projectId}`);
  }
  if (!Number.isSafeInteger(page.nextAfterSeq) || page.nextAfterSeq < cursor) {
    throw new SwarmTransportError("malformed", "swarm page cursor moved backwards");
  }
  if (page.hasMore && page.nextAfterSeq <= cursor) {
    throw new SwarmTransportError("malformed", "swarm backfill stalled: the page advanced nothing");
  }
}

/** Decodes a page into reducer input, in seq order. Unreadable rows still consume their seq (as opaque). */
export function pageItems(page: SwarmEventsSinceResult, projectId: string): ReducibleEnvelope[] {
  const items: ReducibleEnvelope[] = [];
  for (const row of page.events) {
    if (!Number.isSafeInteger(row.seq) || row.seq <= 0) {
      throw new SwarmTransportError("malformed", `swarm page carried seq ${String(row.seq)}`);
    }
    const decoded = decodeSwarmEvent(row.event);
    if (decoded.ok) {
      items.push({ seq: row.seq, projectId, event: decoded.event });
    } else {
      items.push({ seq: row.seq, projectId, opaque: true, t: decoded.reason === "unknown" ? decoded.t : rawType(row.event) });
    }
  }
  for (const skipped of page.skipped) {
    items.push({ seq: skipped.seq, projectId, opaque: true, t: skipped.t });
  }
  return items.sort((a, b) => a.seq - b.seq);
}

/** Decodes one live `swarm.event` payload. Returns null for another project or an unusable seq. */
export function envelopeFromLive(batch: LiveSwarmBatch, projectId: string): ReducibleEnvelope | null {
  if (batch.projectId !== projectId) return null;
  if (!Number.isSafeInteger(batch.seq) || batch.seq <= 0) return null;
  const decoded = decodeSwarmEvent(batch.event);
  if (decoded.ok) return { seq: batch.seq, projectId, event: decoded.event };
  return { seq: batch.seq, projectId, opaque: true, t: decoded.reason === "unknown" ? decoded.t : rawType(batch.event) };
}

function rawType(event: unknown): string {
  if (typeof event === "object" && event !== null && typeof (event as { t?: unknown }).t === "string") {
    return (event as { t: string }).t;
  }
  return "invalid";
}
