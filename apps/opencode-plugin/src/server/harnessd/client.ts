import { EventEmitter } from "node:events";
import { NamedPipeClient } from "@ef-harness/ipc/transport/named-pipe-client.js";
import type { EfPluginConfig } from "../config.js";
import { ProfileMismatchError, otherServedProfile } from "./profile-check.js";
import type { PluginLog } from "../log.js";

/** Reads, and opening a project that is already there. */
const SAFE_TO_REPEAT = /\.(?:get|list)$|^project\.open$/;

/** One row of harnessd's durable event stream, as delivered inside an `events.batch` notification. */
export interface HarnessdEvent {
  readonly seq: number;
  readonly type: string;
  readonly payload: Record<string, unknown>;
  readonly [key: string]: unknown;
}

/** harnessd's project-scoped calls (`isProjectScoped` in apps/daemon/src/bootstrap/daemon-server.ts). */
const PROJECT_SCOPED_PREFIXES = ["chat.", "discovery.", "plan.", "build.", "preview.", "canvas.", "resume.", "dev.", "budget.", "undo.", "brownfield.", "offer.", "humanFix.", "inbox.", "landing.", "quick."];
const PROJECT_SCOPED_METHODS = new Set([
  "snapshot.get",
  "project.resetSession",
  "project.setSandboxOptIn",
  "project.continue",
  "project.continuationAudit",
  "diff.get",
]);

export function isProjectScoped(method: string): boolean {
  return PROJECT_SCOPED_METHODS.has(method) || PROJECT_SCOPED_PREFIXES.some((prefix) => method.startsWith(prefix));
}

/** Adds `projectId` to a project-scoped call unless the caller already named one. */
export function withProject(method: string, params: Record<string, unknown>, projectId: string | null): Record<string, unknown> {
  if (projectId === null || !isProjectScoped(method) || typeof params.projectId === "string") return params;
  return { ...params, projectId };
}

export interface CallOptions {
  /** Mutating methods carry an op id so a retried call is a no-op on the daemon. */
  readonly opId?: string;
  readonly timeoutMs?: number;
}

export interface HostRegistrationOptions {
  readonly kind?: string;
  readonly capabilities: readonly string[];
  /** True while the daemon is still opening its databases. */
  readonly starting?: boolean;
}

export type HostRequestHandler = (method: string, params: unknown) => Promise<unknown>;

/**
 * The plugin's one connection to harnessd. It owns the `NamedPipeClient` (hello, heartbeat, reconnect) and adds
 * what the plugin needs on top: `events.subscribe` that resumes from the last seen sequence after every
 * reconnect, and a re-snapshot when the daemon answers `resync_required` (restarted daemon, new stream epoch).
 *
 * Emits: `event` (HarnessdEvent), `connected`, `disconnected`, `resync`.
 */
export class HarnessdClient extends EventEmitter {
  private pipe: NamedPipeClient;
  private lastSeq = 0;
  private epoch = 0;
  private subscribed = false;
  /**
   * True while events.subscribe runs: the batch it returns replays the events missed while disconnected. Named
   * catchingUpFlag because the public accessor `catchingUp` takes the name.
   */
  private catchingUpFlag = false;
  private closed = false;
  private hostRegistration: HostRegistrationOptions | null = null;
  private hostRequestHandler: HostRequestHandler | null = null;
  /** Set when the pipe answered for another profile: that daemon is closed and never used (see connect). */
  private profileMismatch: ProfileMismatchError | null = null;
  /** Awaited before every public call: lets the plugin start harnessd lazily and retry a failed start. */
  gate: (() => Promise<void>) | undefined;
  /**
   * The EF project this plugin instance works on (fusion M1). When it returns an id, every project-scoped call
   * names it, so harnessd answers for this folder's project whatever its foreground project is.
   */
  projectScope: (() => string | null) | undefined;

  constructor(
    private readonly config: EfPluginConfig,
    private readonly log: PluginLog,
  ) {
    super();
    this.pipe = this.createPipe();
  }

  private createPipe(): NamedPipeClient {
    const pipe = new NamedPipeClient({
      pipePath: this.config.pipePath,
      tokenPath: this.config.tokenPath,
      clientName: "opencode-plugin",
      opIdInParams: true,
      clientVersion: "0.0.0",
      requestTimeoutMs: 15_000,
      backoffBaseMs: 100,
      backoffMaxMs: 2_000,
    });
    pipe.on("events", (params: unknown) => {
      if (this.pipe !== pipe) return;
      this.onBatch(params);
    });
    pipe.on("notification", (notification: unknown) => {
      if (this.pipe !== pipe) return;
      this.onNotification(notification);
    });
    pipe.on("connected", () => {
      if (this.pipe !== pipe) return;
      // The daemon must serve this client's profile. One that serves another is closed here and never used.
      const other = otherServedProfile(pipe.hello?.profile, this.config.profileDir);
      if (other !== null) {
        this.profileMismatch = new ProfileMismatchError(other);
        this.log("client.profile_mismatch", { served: other, expected: this.config.profileDir });
        void pipe.close();
        return;
      }
      this.subscribed = false;
      this.emit("connected");
      void this.subscribe().catch((error: unknown) => {
        this.log("client.subscribe_failed", { error: String(error) });
      });
      void this.registerHostIfConfigured().catch((error: unknown) => {
        this.log("client.host_register_failed", { error: String(error) });
      });
    });
    pipe.on("disconnected", () => {
      if (this.pipe !== pipe) return;
      this.subscribed = false;
      this.emit("disconnected");
    });
    return pipe;
  }

  /**
   * Replaces a wedged or stopped `NamedPipeClient` with a fresh one bound to the same handlers.
   * Fire-and-forgets closing the old pipe so a stuck reconnect loop can never block recovery.
   */
  resetPipe(): void {
    if (this.closed) return;
    const stale = this.pipe;
    this.subscribed = false;
    this.profileMismatch = null;
    this.pipe = this.createPipe();
    void stale.close().catch(() => undefined);
  }

  get connected(): boolean {
    return this.pipe.connected;
  }

  get sequence(): number {
    return this.lastSeq;
  }

  get streamEpoch(): number {
    return this.epoch;
  }

  /**
   * Resolves when connected, rejecting after `timeoutMs`.
   * If the existing pipe client does not reattach promptly (for example because a half-open Windows named pipe
   * wedged its reconnect loop after a daemon restart), resets the underlying `NamedPipeClient` and connects fresh.
   */
  async waitConnected(timeoutMs: number): Promise<void> {
    if (this.pipe.connected) return;
    if (this.closed) throw new Error("harnessd client is closed");
    const deadline = Date.now() + timeoutMs;
    const softWaitDeadline = Date.now() + Math.min(2_000, Math.max(250, Math.floor(timeoutMs / 4)));
    while (!this.pipe.connected) {
      if (this.closed) throw new Error("harnessd client is closed");
      if (Date.now() >= softWaitDeadline) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (this.pipe.connected) return;
    this.log("client.pipe_reset", { pipePath: this.config.pipePath });
    this.resetPipe();
    void this.pipe.start().catch(() => undefined);
    while (!this.pipe.connected) {
      if (this.closed) throw new Error("harnessd client is closed");
      if (this.profileMismatch !== null) throw this.profileMismatch;
      if (Date.now() > deadline) throw new Error("harnessd did not accept a connection in time");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  /** Resolves once the daemon accepted `session.hello`. */
  async connect(): Promise<void> {
    if (this.pipe.connected) {
      if (this.profileMismatch !== null) throw this.profileMismatch;
      return;
    }
    await this.pipe.start();
    if (this.profileMismatch !== null) throw this.profileMismatch;
  }

  /**
   * Registers this client as a reverse-channel host (Fusion H2) and re-registers automatically
   * whenever the pipe reconnects.
   */
  registerHost(options: HostRegistrationOptions, handler: HostRequestHandler): void {
    this.hostRegistration = options;
    this.hostRequestHandler = handler;
    if (this.pipe.connected) {
      void this.registerHostIfConfigured().catch((error: unknown) => {
        this.log("client.host_register_failed", { error: String(error) });
      });
    }
  }

  async call<T = unknown>(method: string, params: Record<string, unknown> = {}, options: CallOptions = {}): Promise<T> {
    if (this.gate) await this.gate();
    const send = () => this.rawCall<T>(method, withProject(method, params, this.projectScope?.() ?? null), options);
    try {
      return await send();
    } catch (error) {
      // harnessd can die between the gate and the reply, before this side has seen the pipe drop. A call that only reads
      // is safe to ask again once the gate has it back; one that changes something is left to the person.
      if (!(error instanceof Error && error.name === "ConnectionClosedError") || !SAFE_TO_REPEAT.test(method)) throw error;
      this.log("client.call_repeated", { method });
      if (this.gate) await this.gate();
      return send();
    }
  }

  private async rawCall<T>(method: string, params: Record<string, unknown>, options: CallOptions = {}): Promise<T> {
    return (await this.pipe.request(method, params, options.opId, options.timeoutMs ?? this.config.turnTimeoutMs)) as T;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.pipe.close();
  }

  /** Subscribe from "now" the first time, from the last seen sequence after a reconnect. */
  private async subscribe(): Promise<void> {
    if (this.closed || this.subscribed) return;
    if (this.epoch === 0) await this.rebase();
    this.catchingUpFlag = true;
    try {
      let result = (await this.rawCall<Record<string, unknown>>("events.subscribe", {
        since_seq: this.lastSeq,
        stream_epoch: this.epoch,
      })) as { status?: string };
      if (result.status === "resync_required") {
        this.log("client.resync", { lastSeq: this.lastSeq, epoch: this.epoch });
        await this.rebase();
        this.emit("resync");
        result = (await this.rawCall("events.subscribe", { since_seq: this.lastSeq, stream_epoch: this.epoch })) as {
          status?: string;
        };
      }
      this.subscribed = result.status === "live";
      this.log("client.subscribed", { status: result.status, from: this.lastSeq, epoch: this.epoch });
    } finally {
      this.catchingUpFlag = false;
    }
  }

  /** True while the subscribe batch that replays missed events is being read. */
  get catchingUp(): boolean {
    return this.catchingUpFlag;
  }

  private async rebase(): Promise<void> {
    // daemon.status names the stream position without opening a project (fusion M1); older daemons do not, so
    // the snapshot stays the fallback.
    const status = await this.rawCall<{ latestSeq?: number; streamEpoch?: number }>("daemon.status", {}).catch(() => null);
    if (status && typeof status.latestSeq === "number" && typeof status.streamEpoch === "number") {
      this.lastSeq = status.latestSeq;
      this.epoch = status.streamEpoch;
      return;
    }
    const snapshot = await this.rawCall<{ as_of_seq?: number; stream_epoch?: number }>("snapshot.get", {});
    this.lastSeq = typeof snapshot.as_of_seq === "number" ? snapshot.as_of_seq : 0;
    this.epoch = typeof snapshot.stream_epoch === "number" ? snapshot.stream_epoch : 0;
  }

  private onBatch(params: unknown): void {
    const events = (params as { events?: unknown } | null)?.events;
    if (!Array.isArray(events)) return;
    for (const raw of events) {
      const event = raw as HarnessdEvent;
      // Ephemeral events (live model thinking, daemon `broadcast` only) are never stored, so they carry the daemon's
      // current head sequence, not a new one. They skip the cursor: gating them on `seq` dropped every one of them.
      if (event?.ephemeral === true && typeof event.type === "string") {
        this.dispatch(event);
        continue;
      }
      if (typeof event?.seq !== "number" || event.seq <= this.lastSeq) continue;
      this.lastSeq = event.seq;
      this.dispatch(event);
    }
  }

  private dispatch(event: HarnessdEvent): void {
    try {
      this.emit("event", event);
    } catch (error) {
      this.log("client.listener_failed", { type: event.type, error: String(error) });
    }
  }

  private async registerHostIfConfigured(): Promise<void> {
    if (!this.hostRegistration || this.closed || !this.pipe.connected) return;
    await this.rawCall("host.register", {
      kind: this.hostRegistration.kind ?? "opencode",
      capabilities: [...this.hostRegistration.capabilities],
    });
  }

  private onNotification(raw: unknown): void {
    if (!raw || typeof raw !== "object") return;
    const note = raw as { method?: unknown; params?: unknown };
    if (note.method !== "host.request") return;
    const params = note.params && typeof note.params === "object" ? (note.params as Record<string, unknown>) : {};
    const requestId = typeof params.requestId === "string" ? params.requestId : "";
    const method = typeof params.method === "string" ? params.method : "";
    if (!requestId || !method) return;
    void this.dispatchHostRequest(requestId, method, params.params);
  }

  private async dispatchHostRequest(requestId: string, method: string, params: unknown): Promise<void> {
    const handler = this.hostRequestHandler;
    if (!handler) {
      await this.rawCall("host.respond", {
        requestId,
        ok: false,
        error: { code: "host_unhandled", message: `No host handler for ${method}` },
      }).catch(() => undefined);
      return;
    }
    try {
      const result = await handler(method, params);
      await this.rawCall("host.respond", { requestId, ok: true, result });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.rawCall("host.respond", {
        requestId,
        ok: false,
        error: { code: "host_error", message },
      }).catch(() => undefined);
    }
  }
}
