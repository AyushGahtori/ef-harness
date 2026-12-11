import type { SwarmEventsRepo } from "@ef-harness/db";
import {
  decodeSwarmEvent,
  decodeSwarmEventRow,
  SWARM_TEXT_MAX_CHARS,
  type ActionVerb,
  type SwarmEvent,
  type SwarmEventEnvelope,
} from "@ef-harness/shared-contracts";
import { ActionThrottle, type ActionThrottleTimers } from "./action-throttle.js";
import { KNOWLEDGE_FALLBACK_KIND } from "./swarm-identity.js";
import {
  anchorOf,
  readSnapshot,
  restoreSnapshot,
  snapshotOf,
  SWARM_SNAPSHOT_EVERY,
  type SwarmSnapshotStore,
} from "./swarm-snapshot.js";
import { isLiveWorker, openRequestsOf, reduceSwarmEvent, type SwarmRunState } from "./swarm-state.js";
import { defaultTextRedactor, redactSwarmEvent, type TextRedactor } from "./swarm-text.js";

export type SwarmLogLevel = "info" | "warn" | "error";

/** A worker that finished and has no next task is marked `sleeping` after this grace (spec: 3 s). */
export const SLEEP_GRACE_MS = 3_000;

export interface SwarmEmitterOptions {
  readonly projectId: string;
  readonly repo: SwarmEventsRepo;
  readonly state: SwarmRunState;
  readonly now: () => number;
  /** Called after an event is durably written. The daemon publishes it on the live stream here. */
  readonly onPersisted?: (envelope: SwarmEventEnvelope) => void;
  readonly log?: (level: SwarmLogLevel, message: string, fields?: Record<string, unknown>) => void;
  readonly actionIntervalMs?: number;
  readonly timers?: ActionThrottleTimers;
  /**
   * A read-only project never writes its state database. Its swarm events are skipped, not published, and
   * logged once. See swarm-hub for the reasoning.
   */
  readonly readOnly?: boolean;
  /** Free-text redactor applied before persistence and publish. Defaults to the shared secret redactor. */
  readonly redact?: TextRedactor;
  readonly sleepGraceMs?: number;
  /** Where the reduced state is saved every SWARM_SNAPSHOT_EVERY events, so a restart replays only what came after. */
  readonly snapshots?: SwarmSnapshotStore;
}

const REPLAY_PAGE = 500;

const defaultTimers: ActionThrottleTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * The single write path for the Reef event log. Production signals and the dev simulator both land here.
 *
 * Guarantees:
 * - Each persisted event gets the next per-project seq from the database (`appendNext`), so seq never
 *   restarts or repeats across a daemon restart.
 * - Every free-text field is redacted before the row is written, and the published envelope is the same
 *   redacted event. Redaction runs before the length clamp, so a secret cannot survive by being cut.
 * - Run state changes only after the row is written. A failed write leaves state untouched.
 * - A DB write failure is logged and returns null. It never throws into the pipeline.
 * - Events for a worker that is not live (never spawned, or removed) are dropped and logged. A worker
 *   that was removed may be spawned again (a paused build that resumes).
 * - `worker.action` is throttled per worker. Any non-action event for a worker first flushes that
 *   worker's pending action, so the final action of a burst always lands before the state change.
 * - A worker removed while it has open context requests gets a deliver with no items for each one first,
 *   so the Reef never waits on a deliver that cannot come.
 * - A worker that finishes (`done`) becomes `sleeping` after SLEEP_GRACE_MS unless another event moved it.
 */
export class SwarmEventEmitter {
  private readonly throttle: ActionThrottle;
  private readonly timers: ActionThrottleTimers;
  private readonly redact: TextRedactor;
  private readonly sleepGraceMs: number;
  private readonly sleepTimers = new Map<string, unknown>();
  private readOnlyLogged = false;
  /** The last event this emitter knows is in the log (seq and stored text), and how many were added since the last snapshot. */
  private last: { readonly seq: number; readonly payloadJson: string } | null = null;
  private sinceSnapshot = 0;

  constructor(private readonly options: SwarmEmitterOptions) {
    this.timers = options.timers ?? defaultTimers;
    this.redact = options.redact ?? defaultTextRedactor;
    this.sleepGraceMs = options.sleepGraceMs ?? SLEEP_GRACE_MS;
    this.throttle = new ActionThrottle({
      now: options.now,
      ...(options.actionIntervalMs !== undefined ? { minIntervalMs: options.actionIntervalMs } : {}),
      timers: this.timers,
      onFire: (workerId, action) => {
        this.emit({ t: "worker.action", at: action.at, id: workerId, verb: action.verb, object: action.object });
      },
    });
  }

  get state(): SwarmRunState {
    return this.options.state;
  }

  /** Validates, redacts, persists and publishes one event. Returns the envelope, or null when nothing was written. */
  emit(event: SwarmEvent): SwarmEventEnvelope | null {
    if (this.options.readOnly) {
      this.skipReadOnly(event.t);
      return null;
    }
    const first = decodeSwarmEvent(event);
    if (!first.ok) {
      this.rejected(event, first.reason, "message" in first ? first.message : undefined);
      return null;
    }
    const secured = clampSwarmText(redactSwarmEvent(first.event, this.redact));
    const decoded = decodeSwarmEvent(secured);
    if (!decoded.ok) {
      this.rejected(event, decoded.reason, "message" in decoded ? decoded.message : undefined);
      return null;
    }
    const valid = decoded.event;
    const workerId = workerIdOf(valid);
    if (workerId !== null && valid.t !== "worker.action") this.throttle.flush(workerId);

    if (valid.t === "worker.spawned") {
      const existing = this.options.state.workers.get(valid.worker.id);
      if (existing && !existing.removed) return null;
    } else if (workerId !== null && !isLiveWorker(this.options.state, workerId)) {
      this.log("info", "swarm.dropped_for_unknown_worker", { t: valid.t, id: workerId });
      return null;
    }
    if (valid.t === "worker.removed") this.closeOpenRequests(valid.id, valid.at);

    let seq: number;
    const payloadJson = JSON.stringify(valid);
    try {
      seq = this.options.repo.appendNext({
        projectId: this.options.projectId,
        t: valid.t,
        at: valid.at,
        payloadJson,
        appendedAt: this.options.now(),
      });
    } catch (error) {
      this.log("error", "swarm.persist_failed", { t: valid.t, message: messageOf(error) });
      return null;
    }

    const envelope: SwarmEventEnvelope = { seq, projectId: this.options.projectId, event: valid };
    reduceSwarmEvent(this.options.state, valid);
    this.last = { seq, payloadJson };
    this.sinceSnapshot += 1;
    if (this.sinceSnapshot >= SWARM_SNAPSHOT_EVERY) this.saveSnapshot();
    this.afterPersist(valid, workerId);
    if (this.options.onPersisted) {
      try {
        this.options.onPersisted(envelope);
      } catch (error) {
        this.log("warn", "swarm.publish_failed", { seq, message: messageOf(error) });
      }
    }
    return envelope;
  }

  /** Queues a worker action through the per-worker throttle. The action is redacted and written later or on flush. */
  emitAction(workerId: string, verb: ActionVerb, object: string, at: number): void {
    if (this.options.readOnly) {
      this.skipReadOnly("worker.action");
      return;
    }
    this.throttle.submit(workerId, { verb, object, at });
  }

  flush(workerId: string): void {
    this.throttle.flush(workerId);
  }

  flushAll(): void {
    this.throttle.flushAll();
  }

  pendingActions(): number {
    return this.throttle.pendingCount();
  }

  dispose(): void {
    this.throttle.flushAll();
    this.throttle.dispose();
    if (this.sinceSnapshot > 0) this.saveSnapshot();
    for (const handle of this.sleepTimers.values()) this.timers.clearTimeout(handle);
    this.sleepTimers.clear();
  }

  /**
   * Rebuilds run state from the persisted log. Call once, before live emits, when the emitter is
   * created for a project that already has events (daemon restart or reopened project).
   */
  rehydrate(): { readonly applied: number; readonly skipped: number; readonly latestSeq: number; readonly snapshotSeq: number } {
    let cursor = this.restoreFromSnapshot();
    const snapshotSeq = cursor;
    let applied = 0;
    let skipped = 0;
    for (;;) {
      const rows = this.options.repo.since(this.options.projectId, cursor, REPLAY_PAGE);
      if (rows.length === 0) break;
      for (const row of rows) {
        cursor = row.seq;
        const decoded = decodeSwarmEventRow({
          seq: row.seq,
          projectId: row.projectId,
          t: row.t,
          payloadJson: row.payloadJson,
        });
        this.last = { seq: row.seq, payloadJson: row.payloadJson };
        if (!decoded.ok) {
          skipped += 1;
          this.log("info", "swarm.replay_skipped", { seq: row.seq, t: decoded.t, reason: decoded.reason });
          continue;
        }
        reduceSwarmEvent(this.options.state, decoded.envelope.event);
        applied += 1;
      }
      if (rows.length < REPLAY_PAGE) break;
    }
    this.sinceSnapshot = applied + skipped;
    if (this.sinceSnapshot >= SWARM_SNAPSHOT_EVERY) this.saveSnapshot();
    for (const [workerId, worker] of this.options.state.workers) {
      if (!worker.removed && worker.status === "done") this.scheduleSleep(workerId);
    }
    return { applied, skipped, latestSeq: this.options.repo.maxSeq(this.options.projectId), snapshotSeq };
  }

  /**
   * Loads the saved state and returns the seq it covers (0 when there is none or it cannot be trusted: the whole log is
   * then replayed). A snapshot is used only when its version and project match, its shape is whole, the log still
   * has its event at that seq, and that event's stored text hashes to the saved anchor.
   */
  private restoreFromSnapshot(): number {
    const store = this.options.snapshots;
    if (!store) return 0;
    const raw = store.load();
    if (raw === null) return 0;
    const checked = readSnapshot(raw, this.options.projectId);
    if (typeof checked === "string") {
      this.log("warn", "swarm.snapshot_ignored", { reason: checked });
      return 0;
    }
    const row = this.options.repo.since(this.options.projectId, checked.seq - 1, 1)[0];
    if (row === undefined || row.seq !== checked.seq || anchorOf(row.payloadJson) !== checked.anchor) {
      this.log("warn", "swarm.snapshot_ignored", { reason: "log_mismatch", seq: checked.seq });
      return 0;
    }
    restoreSnapshot(this.options.state, checked);
    this.last = { seq: row.seq, payloadJson: row.payloadJson };
    return checked.seq;
  }

  /** Saves the state as of the last known event. A failed save is logged and never stops the run. */
  private saveSnapshot(): void {
    const store = this.options.snapshots;
    if (!store || this.last === null || this.options.readOnly) return;
    try {
      store.save(snapshotOf(this.options.projectId, this.last.seq, this.last.payloadJson, this.options.state));
      this.sinceSnapshot = 0;
    } catch (error) {
      this.log("warn", "swarm.snapshot_save_failed", { message: messageOf(error) });
    }
  }

  /**
   * A finished worker waits in `done` for the grace, then sleeps. Only new work cancels that: a status other
   * than done/sleeping, an action, a wait, or removal. The task record that closes the finished work
   * (task.completed, task.failed) is part of finishing, so it does not cancel the sleep.
   */
  private afterPersist(event: SwarmEvent, workerId: string | null): void {
    if (event.t === "worker.status" && event.status === "done") {
      this.scheduleSleep(event.id);
      return;
    }
    if (event.t === "worker.status" && event.status === "sleeping") return;
    if (event.t === "task.completed" || event.t === "task.failed") return;
    if (workerId !== null) this.cancelSleep(workerId);
  }

  private scheduleSleep(workerId: string): void {
    this.cancelSleep(workerId);
    const handle = this.timers.setTimeout(() => this.onSleepDue(workerId), this.sleepGraceMs);
    this.sleepTimers.set(workerId, handle);
  }

  private cancelSleep(workerId: string): void {
    if (!this.sleepTimers.has(workerId)) return;
    const handle = this.sleepTimers.get(workerId);
    this.sleepTimers.delete(workerId);
    this.timers.clearTimeout(handle);
  }

  private onSleepDue(workerId: string): void {
    this.sleepTimers.delete(workerId);
    const worker = this.options.state.workers.get(workerId);
    if (!worker || worker.removed || worker.status !== "done") return;
    this.emit({ t: "worker.status", at: this.options.now(), id: workerId, status: "sleeping" });
  }

  private closeOpenRequests(workerId: string, at: number): void {
    for (const request of openRequestsOf(this.options.state, workerId)) {
      this.log("info", "swarm.request_closed", { id: workerId, requestId: request.requestId, reason: "worker_removed" });
      this.emit({
        t: "context.deliver",
        at,
        id: workerId,
        requestId: request.requestId,
        itemIds: [],
        kind: KNOWLEDGE_FALLBACK_KIND,
      });
    }
  }

  private skipReadOnly(t: string): void {
    if (this.readOnlyLogged) return;
    this.readOnlyLogged = true;
    this.log("info", "swarm.readonly_skipped", {
      t,
      reason: "project is read-only: swarm events are neither written to the state database nor published",
    });
  }

  /** Logs why an event was dropped. `message` is the zod issue list (BUG-042), cut to 300 characters. */
  private rejected(event: SwarmEvent, reason: string, message?: string): void {
    this.log("warn", "swarm.event_rejected", {
      t: typeof (event as { t?: unknown }).t === "string" ? (event as { t: string }).t : "?",
      reason,
      ...(message !== undefined ? { message: message.slice(0, 300) } : {}),
    });
  }

  private log(level: SwarmLogLevel, message: string, fields: Record<string, unknown> = {}): void {
    this.options.log?.(level, message, { projectId: this.options.projectId, ...fields });
  }
}

/** The worker a non-spawn event belongs to, or null for project-level events. */
export function workerIdOf(event: SwarmEvent): string | null {
  switch (event.t) {
    case "worker.spawned":
      return event.worker.id;
    case "worker.status":
    case "worker.action":
    case "worker.removed":
    case "task.completed":
    case "task.failed":
    case "waiting.on":
    case "context.request":
    case "context.deliver":
      return event.id;
    default:
      return null;
  }
}

function clampText(value: string): string {
  if (value.length <= SWARM_TEXT_MAX_CHARS) return value;
  return `${value.slice(0, SWARM_TEXT_MAX_CHARS - 16)} [truncated]`;
}

/**
 * Stored text is kept whole up to SWARM_TEXT_MAX_CHARS. Anything longer is cut with a marker so one
 * pathological action cannot make the event unreadable. The UI clamps display separately.
 */
function clampSwarmText(event: SwarmEvent): SwarmEvent {
  switch (event.t) {
    case "worker.action":
      return event.object.length > SWARM_TEXT_MAX_CHARS ? { ...event, object: clampText(event.object) } : event;
    case "task.completed":
      return event.summary.length > SWARM_TEXT_MAX_CHARS ? { ...event, summary: clampText(event.summary) } : event;
    case "task.failed":
      return event.error.length > SWARM_TEXT_MAX_CHARS ? { ...event, error: clampText(event.error) } : event;
    case "question.pending":
      return event.text.length > SWARM_TEXT_MAX_CHARS ? { ...event, text: clampText(event.text) } : event;
    case "board.post":
      return event.post.body.length > SWARM_TEXT_MAX_CHARS
        ? { ...event, post: { ...event.post, body: clampText(event.post.body) } }
        : event;
    default:
      return event;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
