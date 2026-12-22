/**
 * Matches a reply to the request that asked for it. Replies can arrive in another order than the requests were sent,
 * or after the caller gave up; only the reply to the newest request of its kind is used.
 */
export class ReplyGate {
  private readonly waiting = new Map<string, number>();

  /** `requestId` is undefined when the sender cannot number requests: every reply is then accepted. */
  expect(kind: string, requestId: number | undefined): void {
    if (requestId === undefined) this.waiting.delete(kind);
    else this.waiting.set(kind, requestId);
  }

  accepts(kind: string, requestId: number | undefined): boolean {
    const expected = this.waiting.get(kind);
    return expected === undefined || requestId === undefined || expected === requestId;
  }

  /** Gives up on a request: its late reply is ignored. True when it was still the one awaited. */
  expire(kind: string, requestId: number): boolean {
    if (this.waiting.get(kind) !== requestId) return false;
    this.waiting.set(kind, -1);
    return true;
  }
}

/** Calls that only read: 10 seconds. A connection test or a model call gets a minute. */
const QUICK_READS = new Set([
  "canvas.intent.impact",
  "connections.list",
  "connections.catalog",
  "connections.usage",
  "connections.cliLogs",
  "connections.oauthStatus",
]);

export function replyTimeoutMs(method: string): number {
  return QUICK_READS.has(method) ? 10_000 : 60_000;
}
