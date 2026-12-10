import { z } from "zod";

/**
 * The Reef swarm event contract (docs/plans/REEF-SWARM-SPEC.md §6.2).
 *
 * Every SwarmEvent is discriminated by `t`. Each event carries `at` (wall-clock ms). Wall clock
 * may move backwards, so ordering is always by the envelope `seq`, never by `at`.
 *
 * Forward compatibility: readers must tolerate event types they do not know. `decodeSwarmEventRow`
 * reports those as `unknown` instead of throwing, so an older reader can skip them and still
 * advance its cursor.
 */

export type WorkerId = string;
export type ThreadId = string;

export type WorkerStatus = "arriving" | "idle" | "working" | "waiting" | "done" | "error" | "sleeping";
export type ActionVerb = "Read" | "Write" | "Edit" | "Run" | "Test" | "Search" | "Think" | "Ask" | "Plan";
export type ContextKind = "discovery" | "spec" | "architecture" | "decision" | "code" | "file";
export type PipelinePhase = "discovery" | "spec" | "architecture" | "planning" | "build";
export type WorkerRole = "discovery" | "spec" | "architect" | "planner" | "builder" | "tester";
export type ThreadStatus = "moving" | "done" | "waiting" | "failed";
export type BoardPostKind = "brief" | "report" | "question" | "error" | "answer";

export const SWARM_PHASES = ["discovery", "spec", "architecture", "planning", "build"] as const;
export const SWARM_WORKER_STATUSES = ["arriving", "idle", "working", "waiting", "done", "error", "sleeping"] as const;
export const SWARM_ACTION_VERBS = ["Read", "Write", "Edit", "Run", "Test", "Search", "Think", "Ask", "Plan"] as const;
export const SWARM_CONTEXT_KINDS = ["discovery", "spec", "architecture", "decision", "code", "file"] as const;
export const SWARM_WORKER_ROLES = ["discovery", "spec", "architect", "planner", "builder", "tester"] as const;
export const SWARM_THREAD_STATUSES = ["moving", "done", "waiting", "failed"] as const;
export const SWARM_BOARD_POST_KINDS = ["brief", "report", "question", "error", "answer"] as const;
/** Number of worker hue slots (spec §3.5). Worker id -> slot is stable; the UI caps visible octopi, the log does not. */
export const SWARM_HUE_SLOTS = 10;
/** Stored free text is kept whole up to this many characters; the UI clamps for display. */
export const SWARM_TEXT_MAX_CHARS = 1_000_000;

export interface PhaseInfo {
  readonly phase: PipelinePhase;
  readonly title: string;
}

export interface ThreadInfo {
  readonly id: ThreadId;
  readonly title: string;
  readonly phase: PipelinePhase;
  readonly status: ThreadStatus;
  readonly description: string;
  readonly done: number;
  readonly total: number;
}

export interface WorkerInfo {
  readonly id: WorkerId;
  readonly handle: string;
  /** 0..9, stable for a given worker id. */
  readonly hueSlot: number;
  readonly role: WorkerRole;
  readonly model: string;
  readonly threadId: ThreadId | null;
}

export interface ContextItemSummary {
  readonly id: string;
  readonly kind: ContextKind;
  readonly title: string;
  readonly tokens: number;
  readonly updatedAt: number;
}

export interface BoardPost {
  readonly seq: number;
  readonly from: string;
  readonly to: readonly string[];
  readonly body: string;
  readonly kind: BoardPostKind;
}

/**
 * Decision readiness behind a context fill: `settled` of `total` active decisions are settled. Carried on
 * `context.updated` so a replayed log reproduces the same fill without re-reading discovery state.
 */
export interface ContextReadiness {
  readonly settled: number;
  readonly total: number;
}

export type SwarmEvent =
  | { readonly t: "swarm.started"; readonly at: number; readonly goal: { readonly title: string; readonly summary: string }; readonly phases: readonly PhaseInfo[] }
  | { readonly t: "thread.upserted"; readonly at: number; readonly thread: ThreadInfo }
  | { readonly t: "worker.spawned"; readonly at: number; readonly worker: WorkerInfo }
  | { readonly t: "worker.status"; readonly at: number; readonly id: WorkerId; readonly status: WorkerStatus }
  | { readonly t: "worker.action"; readonly at: number; readonly id: WorkerId; readonly verb: ActionVerb; readonly object: string }
  | { readonly t: "context.request"; readonly at: number; readonly id: WorkerId; readonly topic: string; readonly requestId: string }
  | { readonly t: "context.deliver"; readonly at: number; readonly id: WorkerId; readonly requestId: string; readonly itemIds: readonly string[]; readonly kind: ContextKind }
  | { readonly t: "context.updated"; readonly at: number; readonly fill: number; readonly items: readonly ContextItemSummary[]; readonly readiness?: ContextReadiness | undefined }
  | { readonly t: "board.post"; readonly at: number; readonly post: BoardPost }
  | { readonly t: "task.completed"; readonly at: number; readonly id: WorkerId; readonly taskId: string; readonly summary: string }
  | { readonly t: "task.failed"; readonly at: number; readonly id: WorkerId; readonly taskId: string; readonly error: string; readonly retrying: boolean }
  | { readonly t: "waiting.on"; readonly at: number; readonly id: WorkerId; readonly on: WorkerId | "user"; readonly reason: string }
  | { readonly t: "phase.completed"; readonly at: number; readonly phase: PipelinePhase }
  | { readonly t: "budget.updated"; readonly at: number; readonly usedUsd: number; readonly limitUsd: number; readonly tokens: number }
  | { readonly t: "question.pending"; readonly at: number; readonly questionId: string; readonly text: string }
  | { readonly t: "worker.removed"; readonly at: number; readonly id: WorkerId };

export type SwarmEventType = SwarmEvent["t"];

/** A persisted event with its per-project sequence number. */
export interface SwarmEventEnvelope {
  readonly seq: number;
  readonly projectId: string;
  readonly event: SwarmEvent;
}

export const SWARM_EVENT_TYPES = [
  "swarm.started",
  "thread.upserted",
  "worker.spawned",
  "worker.status",
  "worker.action",
  "context.request",
  "context.deliver",
  "context.updated",
  "board.post",
  "task.completed",
  "task.failed",
  "waiting.on",
  "phase.completed",
  "budget.updated",
  "question.pending",
  "worker.removed",
] as const satisfies readonly SwarmEventType[];

// ---------------------------------------------------------------------------------------------
// Validation. Known shapes are strict about the fields the Reef reads and tolerant about extra
// keys (zod strips them), so a newer daemon may add fields without breaking an older reader.
// ---------------------------------------------------------------------------------------------

const idText = z.string().min(1).max(256);
const bodyText = z.string().max(SWARM_TEXT_MAX_CHARS);
const shortText = z.string().max(4_096);
const wallClock = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const unitFraction = z.number().min(0).max(1);
const count = z.number().int().nonnegative().max(1_000_000);
// A lifetime counter (BUG-042): tokens used across a project grow past the 1 M cap of a per-thread count.
const lifetimeCount = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const PhaseInfoSchema = z.object({
  phase: z.enum(SWARM_PHASES),
  title: shortText,
});

const ThreadInfoSchema = z.object({
  id: idText,
  title: shortText,
  phase: z.enum(SWARM_PHASES),
  status: z.enum(SWARM_THREAD_STATUSES),
  description: bodyText,
  done: count,
  total: count,
});

const WorkerInfoSchema = z.object({
  id: idText,
  handle: z.string().min(1).max(64),
  hueSlot: z.number().int().min(0).max(SWARM_HUE_SLOTS - 1),
  role: z.enum(SWARM_WORKER_ROLES),
  model: z.string().min(1).max(256),
  threadId: idText.nullable(),
});

const ContextItemSummarySchema = z.object({
  id: idText,
  kind: z.enum(SWARM_CONTEXT_KINDS),
  title: shortText,
  tokens: count,
  updatedAt: wallClock,
});

const BoardPostSchema = z.object({
  seq: count,
  from: idText,
  to: z.array(idText).max(64),
  body: bodyText,
  kind: z.enum(SWARM_BOARD_POST_KINDS),
});

const at = wallClock;

const SwarmEventObjectSchemas = {
  "swarm.started": z.object({
    t: z.literal("swarm.started"),
    at,
    goal: z.object({ title: shortText, summary: bodyText }),
    phases: z.array(PhaseInfoSchema).max(16),
  }),
  "thread.upserted": z.object({ t: z.literal("thread.upserted"), at, thread: ThreadInfoSchema }),
  "worker.spawned": z.object({ t: z.literal("worker.spawned"), at, worker: WorkerInfoSchema }),
  "worker.status": z.object({ t: z.literal("worker.status"), at, id: idText, status: z.enum(SWARM_WORKER_STATUSES) }),
  "worker.action": z.object({
    t: z.literal("worker.action"),
    at,
    id: idText,
    verb: z.enum(SWARM_ACTION_VERBS),
    object: bodyText,
  }),
  "context.request": z.object({
    t: z.literal("context.request"),
    at,
    id: idText,
    topic: shortText,
    requestId: idText,
  }),
  "context.deliver": z.object({
    t: z.literal("context.deliver"),
    at,
    id: idText,
    requestId: idText,
    itemIds: z.array(idText).max(256),
    kind: z.enum(SWARM_CONTEXT_KINDS),
  }),
  "context.updated": z.object({
    t: z.literal("context.updated"),
    at,
    fill: unitFraction,
    items: z.array(ContextItemSummarySchema).max(10_000),
    readiness: z
      .object({ settled: z.number().int().min(0), total: z.number().int().min(0) })
      .optional(),
  }),
  "board.post": z.object({ t: z.literal("board.post"), at, post: BoardPostSchema }),
  "task.completed": z.object({
    t: z.literal("task.completed"),
    at,
    id: idText,
    taskId: idText,
    summary: bodyText,
  }),
  "task.failed": z.object({
    t: z.literal("task.failed"),
    at,
    id: idText,
    taskId: idText,
    error: bodyText,
    retrying: z.boolean(),
  }),
  "waiting.on": z.object({
    t: z.literal("waiting.on"),
    at,
    id: idText,
    on: z.union([idText, z.literal("user")]),
    reason: shortText,
  }),
  "phase.completed": z.object({ t: z.literal("phase.completed"), at, phase: z.enum(SWARM_PHASES) }),
  "budget.updated": z.object({
    t: z.literal("budget.updated"),
    at,
    usedUsd: z.number().nonnegative().finite(),
    limitUsd: z.number().nonnegative().finite(),
    tokens: lifetimeCount,
  }),
  "question.pending": z.object({
    t: z.literal("question.pending"),
    at,
    questionId: idText,
    text: bodyText,
  }),
  "worker.removed": z.object({ t: z.literal("worker.removed"), at, id: idText }),
} as const;

export const SwarmEventSchema = z.discriminatedUnion("t", [
  SwarmEventObjectSchemas["swarm.started"],
  SwarmEventObjectSchemas["thread.upserted"],
  SwarmEventObjectSchemas["worker.spawned"],
  SwarmEventObjectSchemas["worker.status"],
  SwarmEventObjectSchemas["worker.action"],
  SwarmEventObjectSchemas["context.request"],
  SwarmEventObjectSchemas["context.deliver"],
  SwarmEventObjectSchemas["context.updated"],
  SwarmEventObjectSchemas["board.post"],
  SwarmEventObjectSchemas["task.completed"],
  SwarmEventObjectSchemas["task.failed"],
  SwarmEventObjectSchemas["waiting.on"],
  SwarmEventObjectSchemas["phase.completed"],
  SwarmEventObjectSchemas["budget.updated"],
  SwarmEventObjectSchemas["question.pending"],
  SwarmEventObjectSchemas["worker.removed"],
]);

export const SwarmEventEnvelopeSchema = z.object({
  seq: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  projectId: idText,
  event: SwarmEventSchema,
});

export type SwarmEventDecodeResult =
  | { readonly ok: true; readonly event: SwarmEvent }
  | { readonly ok: false; readonly reason: "unknown"; readonly t: string }
  | { readonly ok: false; readonly reason: "invalid"; readonly message: string };

/**
 * Validates one event object. Unknown `t` values are reported as `unknown` (not thrown), so a
 * reader can skip them and keep its cursor moving.
 */
export function decodeSwarmEvent(value: unknown): SwarmEventDecodeResult {
  if (typeof value !== "object" || value === null) {
    return { ok: false, reason: "invalid", message: "swarm event must be an object" };
  }
  const t = (value as { t?: unknown }).t;
  if (typeof t !== "string") return { ok: false, reason: "invalid", message: "swarm event is missing string t" };
  if (!(SWARM_EVENT_TYPES as readonly string[]).includes(t)) {
    return { ok: false, reason: "unknown", t };
  }
  const parsed = SwarmEventSchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, reason: "invalid", message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") };
  }
  return { ok: true, event: parsed.data };
}

/** Throws on any invalid or unknown event. Used on the write path, where the daemon must emit only what it can read back. */
export function assertSwarmEvent(value: unknown): SwarmEvent {
  const decoded = decodeSwarmEvent(value);
  if (!decoded.ok) {
    throw new SwarmEventContractError(
      decoded.reason === "unknown" ? `unknown swarm event type "${decoded.t}"` : decoded.message,
    );
  }
  return decoded.event;
}

export class SwarmEventContractError extends Error {
  readonly code = "SWARM_EVENT_CONTRACT" as const;

  constructor(message: string) {
    super(message);
    this.name = "SwarmEventContractError";
  }
}

/** One row of the `swarm_events` table as read back: `payloadJson` is the serialized SwarmEvent. */
export interface SwarmEventRowLike {
  readonly seq: number;
  readonly projectId: string;
  readonly t: string;
  readonly payloadJson: string;
}

export type SwarmEventRowDecodeResult =
  | { readonly ok: true; readonly envelope: SwarmEventEnvelope }
  | { readonly ok: false; readonly seq: number; readonly reason: "unknown" | "invalid"; readonly t: string };

/** Decodes a stored row. Never throws: a corrupt or unknown row is reported, not fatal to a replay. */
export function decodeSwarmEventRow(row: SwarmEventRowLike): SwarmEventRowDecodeResult {
  // The `t` column is the authoritative discriminator. An unknown column value is reported as
  // "unknown" even when its payload is unreadable, so an older reader skips it without a parse.
  if (!(SWARM_EVENT_TYPES as readonly string[]).includes(row.t)) {
    return { ok: false, seq: row.seq, reason: "unknown", t: row.t };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(row.payloadJson);
  } catch {
    return { ok: false, seq: row.seq, reason: "invalid", t: row.t };
  }
  const decoded = decodeSwarmEvent(raw);
  if (!decoded.ok) {
    return { ok: false, seq: row.seq, reason: decoded.reason === "unknown" ? "invalid" : decoded.reason, t: row.t };
  }
  if (decoded.event.t !== row.t) {
    return { ok: false, seq: row.seq, reason: "invalid", t: row.t };
  }
  return { ok: true, envelope: { seq: row.seq, projectId: row.projectId, event: decoded.event } };
}

// ---------------------------------------------------------------------------------------------
// RPC: swarm.events.since
// ---------------------------------------------------------------------------------------------

export const SWARM_EVENTS_SINCE_MAX_LIMIT = 500;

export const SwarmEventsSinceParamsSchema = z
  .object({
    projectId: idText,
    afterSeq: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
    limit: z.number().int().min(1).max(SWARM_EVENTS_SINCE_MAX_LIMIT).default(200),
  })
  .strict();

export type SwarmEventsSinceParams = z.input<typeof SwarmEventsSinceParamsSchema>;

export interface SwarmEventsSinceSkipped {
  readonly seq: number;
  readonly t: string;
  readonly reason: "unknown" | "invalid";
}

export interface SwarmEventsSinceResult {
  readonly projectId: string;
  readonly events: readonly SwarmEventEnvelope[];
  /** Cursor for the next call. Advances past skipped rows too. */
  readonly nextAfterSeq: number;
  /** Highest seq stored for the project, or 0 when the log is empty. */
  readonly latestSeq: number;
  readonly hasMore: boolean;
  readonly skipped: readonly SwarmEventsSinceSkipped[];
}
