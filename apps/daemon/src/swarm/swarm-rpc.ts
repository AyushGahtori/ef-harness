import { CHANNEL0_MAX_FRAME_BYTES } from "@ef-harness/ipc";
import { bindSwarmEvents, type ProjectStateDb } from "@ef-harness/db";
import {
  decodeSwarmEventRow,
  SwarmEventsSinceParamsSchema,
  type SwarmEventsSinceResult,
} from "@ef-harness/shared-contracts";

export const SWARM_RPC_METHODS = ["swarm.events.since", "context.fill"] as const;

/**
 * The pipe refuses a frame over CHANNEL0_MAX_FRAME_BYTES. A page stops adding events once its encoded size passes three
 * quarters of that, so the envelope around the events always fits (BUG-040).
 */
export const SWARM_PAGE_MAX_BYTES = Math.floor(0.75 * CHANNEL0_MAX_FRAME_BYTES);

export interface SwarmRpcContext {
  /** The open project's state database, or null when the project is not open. */
  readonly resolveStateDb: (projectId: string) => ProjectStateDb | null;
}

export type SwarmDispatch = { readonly handled: false } | { readonly handled: true; readonly result: unknown };

/**
 * `swarm.events.since({projectId, afterSeq, limit})`: one page of the Reef log, ascending by seq.
 *
 * Replay and cold-open rebuild use this. Live events arrive separately on the existing `events.batch`
 * stream. Rows whose type this build does not know are skipped and reported in `skipped`, and the cursor
 * still advances past them, so an older client never gets stuck on a newer event.
 */
export function handleSwarmMethod(method: string, record: Record<string, unknown>, ctx: SwarmRpcContext): SwarmDispatch {
  if (method === "context.fill") return { handled: true, result: contextFill(record, ctx) };
  if (method !== "swarm.events.since") return { handled: false };
  return { handled: true, result: swarmEventsSince(record, ctx) };
}

export interface ContextFillResult {
  /** The latest context fill as a whole percent (0 to 100), or null when the project has no `context.updated` yet. */
  readonly percent: number | null;
  /** When that context.updated was recorded (ms epoch), or null with no value. */
  readonly updatedAt: number | null;
}

/**
 * `context.fill({projectId})`: the project's latest context fill, read from its newest `context.updated` alone. The query
 * takes one row from the top of the log, so the reply stays a few bytes however long the log is (BUG-040).
 */
export function contextFill(record: Record<string, unknown>, ctx: SwarmRpcContext): ContextFillResult {
  const source = typeof record.params === "object" && record.params !== null ? (record.params as Record<string, unknown>) : record;
  const projectId = typeof source.projectId === "string" ? source.projectId.trim() : "";
  if (projectId.length === 0 || projectId.length > 256) throw new Error("context.fill: projectId is required");
  const stateDb = ctx.resolveStateDb(projectId);
  if (stateDb === null) return { percent: null, updatedAt: null };
  const row = stateDb.writer.get(
    "SELECT at, payload_json FROM swarm_events WHERE project_id = :project_id AND t = 'context.updated' ORDER BY seq DESC LIMIT 1",
    { project_id: projectId },
  ) as { at: number; payload_json: string } | undefined;
  if (!row) {
    return { percent: null, updatedAt: null };
  }
  let fill: unknown;
  try {
    fill = (JSON.parse(row.payload_json) as { fill?: unknown }).fill;
  } catch {
    return { percent: null, updatedAt: null };
  }
  if (typeof fill !== "number" || !Number.isFinite(fill)) return { percent: null, updatedAt: null };
  const percent = Math.round(Math.min(1, Math.max(0, fill)) * 100);
  return { percent, updatedAt: Number(row.at) };
}

export function swarmEventsSince(record: Record<string, unknown>, ctx: SwarmRpcContext): SwarmEventsSinceResult {
  const source = typeof record.params === "object" && record.params !== null ? (record.params as Record<string, unknown>) : record;
  const parsed = SwarmEventsSinceParamsSchema.safeParse({
    projectId: source.projectId,
    afterSeq: source.afterSeq,
    limit: source.limit,
  });
  if (!parsed.success) {
    throw new Error(`swarm.events.since: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  const { projectId, afterSeq, limit } = parsed.data;
  const stateDb = ctx.resolveStateDb(projectId);
  if (stateDb === null) throw new Error("swarm.events.since: project is not open");

  const repo = bindSwarmEvents(stateDb);
  // One extra row tells us whether another page exists without a second query.
  const rows = repo.since(projectId, afterSeq, limit + 1);
  let hasMore = rows.length > limit;
  const page = rows.slice(0, limit);

  const events: SwarmEventsSinceResult["events"][number][] = [];
  const skipped: SwarmEventsSinceResult["skipped"][number][] = [];
  let bytes = 0;
  let last: (typeof page)[number] | undefined;
  for (const row of page) {
    const decoded = decodeSwarmEventRow(row);
    if (decoded.ok) {
      const size = Buffer.byteLength(JSON.stringify(decoded.envelope));
      if (size > SWARM_PAGE_MAX_BYTES) {
        // One event larger than the whole budget cannot be sent whole. Its payload is replaced so the cursor still
        // moves past it: a reader sees that the event exists and how big it was, and paging never stops on it.
        const stand: SwarmEventsSinceResult["events"][number] = {
          seq: decoded.envelope.seq,
          projectId: decoded.envelope.projectId,
          event: { t: row.t, truncated: true, bytes: size } as unknown as SwarmEventsSinceResult["events"][number]["event"],
        };
        bytes += Buffer.byteLength(JSON.stringify(stand));
        events.push(stand);
      } else if (bytes + size > SWARM_PAGE_MAX_BYTES) {
        hasMore = true;
        break;
      } else {
        bytes += size;
        events.push(decoded.envelope);
      }
    } else {
      skipped.push({ seq: decoded.seq, t: decoded.t, reason: decoded.reason });
    }
    last = row;
  }
  return {
    projectId,
    events,
    nextAfterSeq: last ? last.seq : afterSeq,
    latestSeq: repo.maxSeq(projectId),
    hasMore,
    skipped,
  };
}
