import { EventEmitter } from "node:events";
import fs from "node:fs";
import net from "node:net";
import {
  BINARY_STREAM_CHANNEL,
  CURRENT_PROTOCOL,
  DEFAULT_BACKOFF_BASE_MS,
  DEFAULT_BACKOFF_MAX_MS,
  DEFAULT_HEARTBEAT_MS,
  DEFAULT_MAX_OUTBOUND_BYTES,
  JSON_IPC_HARD_MAX_BYTES,
  RPC_PROTOCOL_MISMATCH,
  type ProtocolVersion,
} from "./constants.js";
import { CHANNEL0_MAX_FRAME_BYTES } from "../protocol/constants.js";
import { ConnectionClosedError, ProtocolVersionMismatchError } from "./errors.js";
import { FrameCodec } from "./frame-codec.js";
import {
  decodeJsonPayload,
  encodeJsonRpc,
  isFailure,
  readHelloResult,
  readNotification,
  readResponse,
  type SessionHelloResult,
} from "./json-rpc.js";
import type { MessagePortBridge } from "./message-port-bridge.js";
import type { StructuredLogger } from "./redaction.js";
import { asWritable, SocketWriter } from "./socket-writer.js";

export interface NamedPipeClientOptions {
  readonly pipePath: string;
  readonly tokenPath?: string;
  readonly token?: string;
  readonly logger?: StructuredLogger;
  readonly clientName?: string;
  readonly clientVersion?: string;
  readonly protocol?: ProtocolVersion;
  readonly heartbeatMs?: number;
  /** Consecutive missed pings before the socket is destroyed. One miss (a busy event loop) never tears the link down. */
  readonly heartbeatMisses?: number;
  /** How long one ping may take before it counts as a miss. Separate from the request timeout. */
  readonly heartbeatTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly backoffBaseMs?: number;
  readonly backoffMaxMs?: number;
  readonly maxRetries?: number;
  readonly bridge?: MessagePortBridge;
  readonly maxOutboundBytes?: number;
  /**
   * Also write `op_id` into the params of a call that has one. harnessd reads it there and answers "op_id required"
   * otherwise; the session protocol router of this package validates params strictly and would reject the extra key,
   * so this stays off unless the peer is harnessd.
   */
  readonly opIdInParams?: boolean;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

function delayFor(attempt: number, baseMs: number, maxMs: number): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** attempt);
  return exponential + Math.floor(Math.random() * Math.min(25, exponential));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const silentLogger: StructuredLogger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class NamedPipeClient extends EventEmitter {
  private readonly pipePath: string;
  private readonly tokenPath: string | undefined;
  private readonly staticToken: string | undefined;
  private readonly logger: StructuredLogger;
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly protocol: ProtocolVersion;
  private readonly heartbeatMs: number;
  private readonly heartbeatMisses: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly backoffBaseMs: number;
  private readonly backoffMaxMs: number;
  private readonly maxRetries: number;
  private readonly bridge: MessagePortBridge | undefined;
  private readonly maxOutboundBytes: number;
  private readonly opIdInParams: boolean;
  private socket: net.Socket | undefined;
  private writer: SocketWriter | undefined;
  private codec = new FrameCodec({ jsonHardLimit: JSON_IPC_HARD_MAX_BYTES });
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private authed = false;
  private stopped = false;
  private heartbeat: NodeJS.Timeout | undefined;
  private loop: Promise<void> | undefined;
  private firstResolve: (() => void) | undefined;
  private firstReject: ((error: Error) => void) | undefined;
  private readonly firstConnected: Promise<void>;
  private closedNotice: (() => void) | undefined;
  hello: SessionHelloResult | undefined;

  constructor(options: NamedPipeClientOptions) {
    super();
    if (options.token === undefined && options.tokenPath === undefined) {
      throw new Error("named pipe client requires a session token or tokenPath");
    }
    this.pipePath = options.pipePath;
    this.tokenPath = options.tokenPath;
    this.staticToken = options.token;
    this.logger = options.logger ?? silentLogger;
    this.clientName = options.clientName ?? "ef-harness";
    this.clientVersion = options.clientVersion ?? "0.0.0";
    this.protocol = options.protocol ?? CURRENT_PROTOCOL;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.heartbeatMisses = Math.max(1, Math.floor(options.heartbeatMisses ?? 3));
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 20_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.backoffBaseMs = options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS;
    this.backoffMaxMs = options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS;
    this.maxRetries = options.maxRetries ?? Number.POSITIVE_INFINITY;
    this.bridge = options.bridge;
    this.maxOutboundBytes = options.maxOutboundBytes ?? DEFAULT_MAX_OUTBOUND_BYTES;
    this.opIdInParams = options.opIdInParams ?? false;
    this.firstConnected = new Promise((resolve, reject) => {
      this.firstResolve = resolve;
      this.firstReject = reject;
    });
    // A client closed before anyone awaited start() (a plugin instance disposed during a reload) must not raise an unhandled
    // rejection in the host process; callers that do await start() still see the rejection.
    this.firstConnected.catch(() => undefined);
  }

  get connected(): boolean {
    return this.authed;
  }

  start(): Promise<void> {
    if (!this.loop) this.loop = this.run();
    return this.firstConnected;
  }

  async request(method: string, params: unknown = {}, opId?: string, timeoutMs?: number): Promise<unknown> {
    const writer = this.writer;
    if (!this.authed || !writer) throw new ConnectionClosedError("not connected");
    const id = this.nextId;
    this.nextId += 1;
    // harnessd reads `op_id` from the params of a mutating call (opt in), the envelope field is kept for peers
    // that read it there. Never overwrite an `op_id` the caller already put in the params.
    const sent =
      this.opIdInParams && opId !== undefined && isPlainRecord(params) && params.op_id === undefined
        ? { ...params, op_id: opId }
        : params;
    const message: {
      jsonrpc: "2.0";
      id: number;
      method: string;
      params: unknown;
      op_id?: string;
    } = { jsonrpc: "2.0", id, method, params: sent };
    if (opId !== undefined) message.op_id = opId;
    const frame = encodeJsonRpc(message);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`request ${method} timed out`));
      }, timeoutMs ?? this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      writer.write(frame).catch((error: unknown) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new ConnectionClosedError());
      });
    });
  }

  sendBinary(streamId: number, payload: Uint8Array): Promise<void> {
    if (!this.authed || !this.writer) return Promise.reject(new ConnectionClosedError("not connected"));
    return this.writer.write(FrameCodec.encode({ channel: BINARY_STREAM_CHANNEL, streamId, payload }));
  }

  async close(): Promise<void> {
    this.stopped = true;
    this.stopHeartbeat();
    this.failPending(new ConnectionClosedError("client closed"));
    this.failFirst(new ConnectionClosedError("client closed"));
    this.socket?.destroy();
    this.closedNotice?.();
    await this.loop;
  }

  private async run(): Promise<void> {
    let attempt = 0;
    while (!this.stopped) {
      let settled = false;
      const disconnected = new Promise<void>((resolve) => {
        this.closedNotice = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
      });
      try {
        await this.connectOnce();
        attempt = 0;
        await disconnected;
        if (this.stopped) break;
        this.emit("disconnected");
      } catch (error) {
        this.detachSocket();
        if (this.stopped) break;
        if (error instanceof ProtocolVersionMismatchError) {
          this.failFirst(error);
          this.emit("disconnected", error);
          break;
        }
        this.emit("disconnected", error);
      }
      if (this.stopped) break;
      if (attempt >= this.maxRetries) {
        this.failFirst(new ConnectionClosedError("reconnect attempts exhausted"));
        break;
      }
      const delayMs = delayFor(attempt, this.backoffBaseMs, this.backoffMaxMs);
      attempt += 1;
      this.emit("reconnecting", { attempt, delayMs });
      await sleep(delayMs);
    }
  }

  private async connectOnce(): Promise<void> {
    const token = (await this.loadToken()).trim().toLowerCase();
    const socket = await openSocket(this.pipePath, Math.min(this.requestTimeoutMs, 10_000));
    this.socket = socket;
    this.writer = new SocketWriter(asWritable(socket), this.maxOutboundBytes);
    this.codec = new FrameCodec();
    this.authed = false;
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("error", () => this.detachSocket());
    socket.on("close", () => this.detachSocket());
    const id = this.nextId;
    this.nextId += 1;
    const hello = new Promise<SessionHelloResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("session.hello timed out"));
      }, this.requestTimeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          const result = readHelloResult(value);
          if (!result) {
            reject(new Error("session.hello result is invalid"));
            return;
          }
          resolve(result);
        },
        reject,
        timer,
      });
    });
    // If the write below fails, `hello` is never awaited: its later rejection is already reported by the thrown error.
    hello.catch(() => undefined);
    const writer = this.writer;
    if (!writer) throw new ConnectionClosedError("not connected");
    await writer.write(
      encodeJsonRpc({
        jsonrpc: "2.0",
        id,
        method: "session.hello",
        params: {
          token,
          protocol: this.protocol,
          client: { name: this.clientName, version: this.clientVersion },
        },
      }),
    );
    this.hello = await hello;
    this.authed = true;
    this.startHeartbeat();
    this.firstResolve?.();
    this.firstResolve = undefined;
    this.firstReject = undefined;
    this.emit("connected", this.hello);
    this.logger.info("named pipe client connected", { protocol: this.hello.protocol });
  }

  private onData(chunk: Buffer): void {
    let frames;
    try {
      frames = this.codec.push(chunk);
    } catch (error) {
      this.logger.warn("client frame rejected", { name: error instanceof Error ? error.name : "Error" });
      this.socket?.destroy();
      return;
    }
    for (const frame of frames) {
      if (frame.channel === BINARY_STREAM_CHANNEL) {
        this.bridge?.forwardFrame(frame);
        this.emit("binary", { streamId: frame.streamId, payload: frame.payload });
        continue;
      }
      if (frame.payload.byteLength > CHANNEL0_MAX_FRAME_BYTES) {
        if (!this.rejectOversizedReply(frame.payload)) return;
        continue;
      }
      let parsed: unknown;
      try {
        parsed = decodeJsonPayload(frame);
      } catch {
        continue;
      }
      const notification = readNotification(parsed);
      if (notification) {
        this.emit("notification", notification);
        if (notification.method === "events.batch") this.emit("events", notification.params);
        continue;
      }
      const response = readResponse(parsed);
      if (!response || response.id === null || typeof response.id !== "number") continue;
      const waiter = this.pending.get(response.id);
      if (!waiter) continue;
      clearTimeout(waiter.timer);
      this.pending.delete(response.id);
      if (isFailure(response)) {
        if (response.error.code === RPC_PROTOCOL_MISMATCH) {
          const protocol = protocolFrom(response.error.data);
          waiter.reject(new ProtocolVersionMismatchError(protocol, ["1.0", "1.1"]));
        } else {
          waiter.reject(new Error(response.error.message));
        }
      } else {
        waiter.resolve(response.result);
      }
    }
  }

  /**
   * A reply above CHANNEL0_MAX_FRAME_BYTES fails only its own request, and the socket stays up. Returns false when the frame
   * cannot be matched to a request (not JSON): the stream can no longer be trusted, so the socket is destroyed.
   */
  private rejectOversizedReply(payload: Uint8Array): boolean {
    const bytes = payload.byteLength;
    let id: unknown;
    try {
      const parsed = JSON.parse(Buffer.from(payload).toString("utf8")) as { id?: unknown } | null;
      id = parsed?.id;
    } catch {
      this.logger.warn("client oversized frame unparsable", { bytes });
      this.socket?.destroy();
      return false;
    }
    if (typeof id !== "number") return true;
    const waiter = this.pending.get(id);
    if (!waiter) return true;
    clearTimeout(waiter.timer);
    this.pending.delete(id);
    waiter.reject(new Error(`reply too large (${bytes} bytes)`));
    return true;
  }

  private async loadToken(): Promise<string> {
    if (this.tokenPath) {
      try {
        const text = await fs.promises.readFile(this.tokenPath, "utf8");
        const token = text.trim();
        if (token.length === 0) throw new Error("unable to read session token");
        return token;
      } catch (error) {
        if (error instanceof Error && error.message === "unable to read session token") throw error;
        throw new Error("unable to read session token");
      }
    }
    if (this.staticToken !== undefined) return this.staticToken;
    throw new Error("unable to read session token");
  }

  /**
   * One ping per interval, never two at once. The socket is destroyed only after `heartbeatMisses` consecutive misses;
   * a ping timeout rejects only its own ping (request() drops just that pending entry), never other in-flight requests.
   */
  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.heartbeatMs <= 0) return;
    let misses = 0;
    let inFlight = false;
    const timer = setInterval(() => {
      if (inFlight) return;
      inFlight = true;
      this.request("session.ping", {}, undefined, this.heartbeatTimeoutMs)
        .then(() => {
          misses = 0;
        })
        .catch(() => {
          // A ping that fails after the link was stopped (close, detach) is not a miss of this link.
          if (this.heartbeat !== timer) return;
          misses += 1;
          if (misses < this.heartbeatMisses) return;
          this.logger.warn("named pipe heartbeat lost", { misses });
          this.socket?.destroy();
        })
        .finally(() => {
          inFlight = false;
        });
    }, this.heartbeatMs);
    this.heartbeat = timer;
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  private detachSocket(): void {
    if (!this.socket && !this.authed) return;
    this.authed = false;
    this.stopHeartbeat();
    this.writer?.close();
    this.writer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    if (socket && !socket.destroyed) socket.destroy();
    this.failPending(new ConnectionClosedError());
    this.closedNotice?.();
    this.closedNotice = undefined;
  }

  private failPending(error: Error): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }

  private failFirst(error: Error): void {
    this.firstReject?.(error);
    this.firstResolve = undefined;
    this.firstReject = undefined;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function protocolFrom(data: unknown): string {
  if (data && typeof data === "object" && "protocol" in data && typeof data.protocol === "string") {
    return data.protocol;
  }
  return "unknown";
}

function openSocket(pipePath: string, timeoutMs = 10_000): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipePath);
    let settled = false;
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off("error", onError);
      socket.off("connect", onConnect);
      socket.off("close", onClose);
    };
    const onError = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onClose = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new ConnectionClosedError("socket closed before connect"));
    };
    const onConnect = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(socket);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.on("error", () => undefined);
      socket.destroy();
      reject(new Error(`named pipe connect timed out after ${String(timeoutMs)} ms`));
    }, timeoutMs);
    timer.unref?.();
    socket.once("error", onError);
    socket.once("close", onClose);
    socket.once("connect", onConnect);
  });
}
