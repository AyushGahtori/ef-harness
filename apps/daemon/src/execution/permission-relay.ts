/**
 * Permission relay for a foreign runtime's shell asks (OpenCode).
 *
 * The OpenCode adapter holds a shell request that a generated ask rule matched until the host answers it
 * (`respondPermission`); with no answer inside the adapter's timeout the request is denied. The relay runs while the
 * turn is open: each undecided `permission_requested` becomes one card (surfaced as a build event), and the user's
 * answer goes back through `answer`. Requests the adapter decides by itself (`permission_decided` follows at once)
 * never become cards.
 */

export interface RelayEvent {
  readonly type: string;
  readonly requestId?: string;
  readonly tool?: string;
  readonly detail?: string;
}

export interface RelayAdapter {
  inspect(sessionId: string): { readonly events: readonly RelayEvent[] };
  respondPermission(sessionId: string, requestId: string, decision: "allow" | "deny"): Promise<unknown>;
}

export interface PermissionCard {
  readonly attemptId: string;
  readonly taskId: string;
  readonly requestId: string;
  readonly tool: string;
  readonly detail: string | null;
  readonly requestedAt: number;
}

export interface PermissionRelayOptions {
  readonly adapter: RelayAdapter;
  readonly sessionId: string;
  readonly attemptId: string;
  readonly taskId: string;
  readonly emit: (card: PermissionCard) => void;
  readonly now?: () => number;
  readonly intervalMs?: number;
}

export class PermissionRelayError extends Error {
  constructor(readonly code: "unknown_permission_request", message: string) {
    super(message);
    this.name = "PermissionRelayError";
  }
}

export class PermissionRelay {
  private readonly seen = new Set<string>();
  private readonly pending = new Map<string, PermissionCard>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: PermissionRelayOptions) {}

  start(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => this.poll(), this.options.intervalMs ?? 250);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Emits one card per undecided request the adapter has not shown yet. */
  poll(): void {
    const events = this.options.adapter.inspect(this.options.sessionId).events;
    const decided = new Set(events.filter((event) => event.type === "permission_decided").map((event) => event.requestId));
    for (const event of events) {
      if (event.type !== "permission_requested" || event.requestId === undefined) continue;
      if (this.seen.has(event.requestId) || decided.has(event.requestId)) continue;
      this.seen.add(event.requestId);
      const card: PermissionCard = {
        attemptId: this.options.attemptId,
        taskId: this.options.taskId,
        requestId: event.requestId,
        tool: event.tool ?? "unknown",
        detail: event.detail ?? null,
        requestedAt: (this.options.now ?? Date.now)(),
      };
      this.pending.set(event.requestId, card);
      this.options.emit(card);
    }
  }

  pendingCards(): PermissionCard[] {
    return [...this.pending.values()];
  }

  /** Sends the user's answer for a pending card. An id that is not pending is refused. */
  async answer(requestId: string, decision: "allow" | "deny"): Promise<{ readonly requestId: string; readonly decision: "allow" | "deny" }> {
    if (!this.pending.has(requestId)) {
      throw new PermissionRelayError("unknown_permission_request", `no pending permission request ${requestId}`);
    }
    this.pending.delete(requestId);
    await this.options.adapter.respondPermission(this.options.sessionId, requestId, decision);
    return { requestId, decision };
  }
}

export interface PermissionAnswerParams {
  readonly attemptId: string;
  readonly requestId: string;
  readonly decision: "allow" | "deny";
}

/**
 * Checks the `build.permissionAnswer` parameters. Throws a plain error naming what is wrong; the RPC layer turns it into
 * an invalid-request error.
 */
export function parsePermissionAnswer(params: Record<string, unknown>): PermissionAnswerParams {
  const attemptId = typeof params.attemptId === "string" ? params.attemptId : "";
  const requestId = typeof params.requestId === "string" ? params.requestId : "";
  if (attemptId.length === 0) throw new Error("build.permissionAnswer needs attemptId");
  if (requestId.length === 0) throw new Error("build.permissionAnswer needs requestId");
  if (params.decision !== "allow" && params.decision !== "deny") {
    throw new Error(`build.permissionAnswer decision must be "allow" or "deny", got ${JSON.stringify(params.decision ?? null)}`);
  }
  return { attemptId, requestId, decision: params.decision };
}
