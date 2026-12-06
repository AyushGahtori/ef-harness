import crypto from "node:crypto";

export interface HostConnection {
  readonly id: string;
  isAlive(): boolean;
  sendNotification(method: string, params: unknown): void;
}

export interface HostRegistrationInput {
  readonly capabilities?: readonly string[];
  readonly kind?: string;
}

export interface HostRegistrationResult {
  readonly registered: true;
  readonly hostId: string;
  readonly kind: string;
  readonly capabilities: readonly string[];
}

export interface HostRequestOptions {
  readonly capability?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface HostRespondInput {
  readonly requestId?: unknown;
  readonly ok?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

export interface HostRespondResult {
  readonly accepted: boolean;
  readonly reason?: string;
}

export class HostRequestError extends Error {
  readonly code: string;

  constructor(message: string, code = "host_error") {
    super(message);
    this.name = "HostRequestError";
    this.code = code;
  }
}

interface RegisteredHost {
  readonly hostId: string;
  readonly conn: HostConnection;
  readonly kind: string;
  readonly capabilities: readonly string[];
  readonly registeredAt: number;
}

interface PendingHostRequest {
  readonly hostId: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanupAbort: () => void;
}

const DEFAULT_HOST_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Reverse RPC bridge (Fusion H2): lets a connected host (e.g. OpenCode plugin) register capabilities
 * over the existing daemon pipe, receive `host.request` notifications, and reply via `host.respond`.
 */
export class HostBridge {
  private readonly hosts = new Map<HostConnection, RegisteredHost>();
  private readonly pending = new Map<string, PendingHostRequest>();

  register(conn: HostConnection, input: HostRegistrationInput = {}): HostRegistrationResult {
    const existing = this.hosts.get(conn);
    const hostId = existing?.hostId ?? conn.id;
    const kind = typeof input.kind === "string" && input.kind.trim().length > 0 ? input.kind.trim() : "opencode";
    const capabilities = Array.isArray(input.capabilities)
      ? Array.from(new Set(input.capabilities.filter((c): c is string => typeof c === "string" && c.trim().length > 0).map((c) => c.trim())))
      : [];
    const entry: RegisteredHost = {
      hostId,
      conn,
      kind,
      capabilities,
      registeredAt: Date.now(),
    };
    this.hosts.set(conn, entry);
    return {
      registered: true,
      hostId,
      kind,
      capabilities,
    };
  }

  unregister(conn: HostConnection): void {
    const host = this.hosts.get(conn);
    if (!host) return;
    this.hosts.delete(conn);
    for (const [requestId, entry] of this.pending.entries()) {
      if (entry.hostId !== host.hostId) continue;
      this.pending.delete(requestId);
      clearTimeout(entry.timer);
      entry.cleanupAbort();
      entry.reject(new HostRequestError("Host connection closed", "host_disconnected"));
    }
  }

  hasHost(capability?: string): boolean {
    return this.selectHost(capability) !== null;
  }

  listHosts(): ReadonlyArray<{ readonly hostId: string; readonly kind: string; readonly capabilities: readonly string[] }> {
    const out: Array<{ readonly hostId: string; readonly kind: string; readonly capabilities: readonly string[] }> = [];
    for (const host of this.hosts.values()) {
      if (!host.conn.isAlive()) continue;
      out.push({ hostId: host.hostId, kind: host.kind, capabilities: host.capabilities });
    }
    return out;
  }

  request<T = unknown>(method: string, params: unknown, options: HostRequestOptions = {}): Promise<T> {
    if (options.signal?.aborted) {
      return Promise.reject(new HostRequestError("Host request aborted", "aborted"));
    }
    const host = this.selectHost(options.capability);
    if (!host) {
      const suffix = options.capability ? ` with capability "${options.capability}"` : "";
      return Promise.reject(new HostRequestError(`No connected host available${suffix}`, "host_unavailable"));
    }
    const requestId = crypto.randomUUID();
    const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_HOST_REQUEST_TIMEOUT_MS);

    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        const current = this.pending.get(requestId);
        if (!current) return;
        this.pending.delete(requestId);
        clearTimeout(current.timer);
        reject(new HostRequestError("Host request aborted", "aborted"));
      };
      const cleanupAbort = (): void => {
        options.signal?.removeEventListener("abort", onAbort);
      };
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        const current = this.pending.get(requestId);
        if (!current) return;
        this.pending.delete(requestId);
        current.cleanupAbort();
        reject(new HostRequestError(`Host request ${method} timed out after ${String(timeoutMs)}ms`, "timeout"));
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(requestId, {
        hostId: host.hostId,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        cleanupAbort,
      });

      try {
        host.conn.sendNotification("host.request", {
          requestId,
          method,
          params,
        });
      } catch (error) {
        const current = this.pending.get(requestId);
        if (current) {
          this.pending.delete(requestId);
          clearTimeout(current.timer);
          current.cleanupAbort();
        }
        reject(
          error instanceof HostRequestError
            ? error
            : new HostRequestError(error instanceof Error ? error.message : String(error), "send_failed"),
        );
      }
    });
  }

  respond(input: HostRespondInput): HostRespondResult {
    if (typeof input.requestId !== "string" || input.requestId.trim().length === 0) {
      throw new HostRequestError("requestId is required", "invalid_request");
    }
    const requestId = input.requestId.trim();
    const entry = this.pending.get(requestId);
    if (!entry) {
      return { accepted: false, reason: "unknown_or_expired" };
    }
    this.pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.cleanupAbort();

    if (input.ok === false || input.error !== undefined) {
      const err = normalizeHostError(input.error);
      entry.reject(new HostRequestError(err.message, err.code));
      return { accepted: true };
    }
    entry.resolve(input.result);
    return { accepted: true };
  }

  dispose(): void {
    for (const [requestId, entry] of this.pending.entries()) {
      this.pending.delete(requestId);
      clearTimeout(entry.timer);
      entry.cleanupAbort();
      entry.reject(new HostRequestError("Daemon shutting down", "daemon_closed"));
    }
    this.hosts.clear();
  }

  private selectHost(capability?: string): RegisteredHost | null {
    let selected: RegisteredHost | null = null;
    for (const host of this.hosts.values()) {
      if (!host.conn.isAlive()) continue;
      if (capability && !host.capabilities.includes(capability)) continue;
      if (!selected || host.registeredAt >= selected.registeredAt) {
        selected = host;
      }
    }
    return selected;
  }
}

function normalizeHostError(error: unknown): { readonly message: string; readonly code: string } {
  if (typeof error === "string" && error.trim().length > 0) {
    return { message: error.trim(), code: "host_error" };
  }
  if (error && typeof error === "object") {
    const rec = error as Record<string, unknown>;
    const message =
      typeof rec.message === "string" && rec.message.trim().length > 0
        ? rec.message.trim()
        : "Host request failed";
    const code =
      typeof rec.code === "string" && rec.code.trim().length > 0
        ? rec.code.trim()
        : typeof rec.code === "number"
          ? String(rec.code)
          : "host_error";
    return { message, code };
  }
  return { message: "Host request failed", code: "host_error" };
}
