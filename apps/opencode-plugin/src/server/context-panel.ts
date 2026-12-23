import type { DiscoveryQaEntry } from "../rpc.js";

/**
 * The reads behind the EF Context panel (`contextPanel` in rpc-handlers.ts): the context fill out of the swarm log, and
 * the discovery questions out of harnessd's `discovery.qa`. Pure parsing lives here so it is tested without a daemon.
 */

const rec = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

/** Page size of `swarm.events.since`; the daemon caps it at 500. */
export const SWARM_PAGE_LIMIT = 500;

/** The fill of the latest `context.updated` among swarm envelopes (`{ seq, projectId, event }`), or null when there is none. */
export function contextFillIn(envelopes: readonly unknown[]): number | null {
  let fill: number | null = null;
  for (const envelope of envelopes) {
    const event = rec(rec(envelope).event);
    if (
      event.t === "context.updated" &&
      typeof event.fill === "number" &&
      Number.isFinite(event.fill)
    ) {
      fill = Math.min(1, Math.max(0, event.fill));
    }
  }
  return fill;
}

/** The narrow part of the harnessd client this read needs. */
export interface SwarmLogReader {
  call<T = unknown>(
    method: string,
    params?: Record<string, unknown>,
    options?: { readonly timeoutMs?: number },
  ): Promise<T>;
}

/** True for the error an older daemon gives for a method it does not have (`method not found: <name>`). */
export function isMethodNotFound(error: unknown): boolean {
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
        ? String((error as { message: unknown }).message)
        : String(error);
  return /method not found/i.test(text);
}

/**
 * The project's latest context fill. A current daemon answers `context.fill` from its newest `context.updated` alone
 * (BUG-040). Only "method not found" from an older daemon selects the log fallback.
 */
export async function readContextFill(
  client: SwarmLogReader,
  projectId: string,
): Promise<number | null> {
  let reply: Record<string, unknown> | null = null;
  try {
    reply = rec(await client.call("context.fill", { projectId }, { timeoutMs: 10_000 }));
  } catch (error) {
    if (!isMethodNotFound(error)) throw error;
  }
  if (reply !== null && "percent" in reply) {
    return typeof reply.percent === "number" && Number.isFinite(reply.percent)
      ? Math.min(1, Math.max(0, reply.percent / 100))
      : null;
  }
  return readContextFillFromLog(client, projectId);
}

/**
 * Fallback for a daemon without `context.fill`: one page, the newest SWARM_PAGE_LIMIT events of the log. It stops at
 * that page, so an older daemon costs two small reads, not a walk through the log.
 */
export async function readContextFillFromLog(
  client: SwarmLogReader,
  projectId: string,
): Promise<number | null> {
  const head = rec(
    await client.call(
      "swarm.events.since",
      { projectId, afterSeq: 0, limit: 1 },
      { timeoutMs: 10_000 },
    ),
  );
  const latest = typeof head.latestSeq === "number" ? head.latestSeq : 0;
  const body = rec(
    await client.call(
      "swarm.events.since",
      { projectId, afterSeq: Math.max(0, latest - SWARM_PAGE_LIMIT), limit: SWARM_PAGE_LIMIT },
      { timeoutMs: 10_000 },
    ),
  );
  const envelopes = Array.isArray(body.events) ? body.events : [];
  return contextFillIn(envelopes);
}

/** The `discovery.qa` reply as panel rows. A row without a criterion id is dropped; null when the reply has no list. */
export function readDiscoveryQaEntries(value: unknown): DiscoveryQaEntry[] | null {
  const list = rec(value).entries;
  if (!Array.isArray(list)) return null;
  const entries: DiscoveryQaEntry[] = [];
  for (const item of list) {
    const row = rec(item);
    if (typeof row.criterionId !== "string" || row.criterionId.length === 0) continue;
    entries.push({
      criterionId: row.criterionId,
      question: typeof row.question === "string" ? row.question : "",
      answer: typeof row.answer === "string" ? row.answer : "",
      status: typeof row.status === "string" ? row.status : "",
      basis: typeof row.basis === "string" ? row.basis : null,
      recommended: row.recommended === true,
      chosenForYou: row.chosenForYou === true,
      mustAsk: row.mustAsk === true,
      ...(row.source === "message" || row.source === "asked" ? { source: row.source } : {}),
      ...(typeof row.fromText === "string" && row.fromText.length > 0 ? { fromText: row.fromText } : {}),
    });
  }
  return entries;
}
