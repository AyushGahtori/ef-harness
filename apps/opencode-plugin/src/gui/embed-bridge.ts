/**
 * One EF panel's line to harnessd (fusion plan D8). The panel page is the unchanged renderer; it talks to harnessd
 * through a `MessagePort` exactly as it does in the EF desktop app (`apps/desktop/src/bootstrap/pipe-client.ts`):
 * it posts framed request bytes and receives `{ type: "bytes", encoding: "base64", payload }` and
 * `{ type: "status", status }` messages. This bridge is the Electron-main end of that port. Each panel gets its
 * own pipe session, so its `events.subscribe {projectIds}` filter and its reconnects stay its own.
 *
 * Node built-ins arrive through `EmbedBridgeIo`, so the GUI bundle that also loads in the window never requires
 * `node:net` at the top level, and a test can hand it a real socket and a real `MessageChannel`.
 */

/** The main-process end of the page's MessagePort (Electron `MessagePortMain`, or a Node port in tests). */
export interface BridgePort {
  start(): void;
  postMessage(message: unknown): void;
  onMessage(listener: (data: unknown) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

export interface BridgeSocket {
  write(bytes: Uint8Array): void;
  destroy(): void;
  on(event: "connect", listener: () => void): void;
  on(event: "data", listener: (chunk: Uint8Array) => void): void;
  on(event: "close", listener: () => void): void;
  on(event: "error", listener: (error: Error) => void): void;
}

export interface EmbedBridgeIo {
  connect(pipePath: string): BridgeSocket;
  /** The daemon's `session.token`, or null while it does not exist yet (harnessd still starting). */
  readToken(tokenPath: string): string | null;
  log?(message: string, data?: Record<string, unknown>): void;
}

export interface EmbedBridgeOptions {
  readonly pipePath: string;
  readonly tokenPath: string;
  readonly clientName?: string;
  readonly retryMs?: number;
}

const JSON_CHANNEL = 0;
const BINARY_CHANNEL = 1;
/** Same hello id as the desktop pipe client; the reply is read before any page frame is forwarded. */
const HELLO_ID = 1;
const MAX_FRAME = 64 * 1024 * 1024;

/** Encodes one JSON-RPC frame: 4-byte big-endian length, channel byte, payload. */
export function encodeJsonFrame(message: unknown): Uint8Array {
  const payload = new TextEncoder().encode(JSON.stringify(message));
  const out = new Uint8Array(5 + payload.byteLength);
  new DataView(out.buffer).setUint32(0, payload.byteLength, false);
  out[4] = JSON_CHANNEL;
  out.set(payload, 5);
  return out;
}

/** Splits a byte stream into whole frames; a partial frame waits for the next chunk. */
export class FrameSplitter {
  private pending = new Uint8Array(0);

  push(chunk: Uint8Array): Array<{ channel: number; frame: Uint8Array; payload: Uint8Array }> {
    const merged = new Uint8Array(this.pending.byteLength + chunk.byteLength);
    merged.set(this.pending, 0);
    merged.set(chunk, this.pending.byteLength);
    const out: Array<{ channel: number; frame: Uint8Array; payload: Uint8Array }> = [];
    let offset = 0;
    for (;;) {
      if (merged.byteLength - offset < 5) break;
      const view = new DataView(merged.buffer, merged.byteOffset + offset, 5);
      const length = view.getUint32(0, false);
      const channel = view.getUint8(4);
      if (length > MAX_FRAME) throw new Error(`frame of ${length} bytes is over the limit`);
      if (channel !== JSON_CHANNEL && channel !== BINARY_CHANNEL) throw new Error(`unknown frame channel ${channel}`);
      // Binary frames carry a 4-byte stream id before the payload; the length counts the payload only.
      const header = channel === JSON_CHANNEL ? 5 : 9;
      if (merged.byteLength - offset < header + length) break;
      const frame = merged.slice(offset, offset + header + length);
      out.push({ channel, frame, payload: frame.subarray(header) });
      offset += header + length;
    }
    this.pending = merged.slice(offset);
    return out;
  }

  reset(): void {
    this.pending = new Uint8Array(0);
  }
}

/** Reads the framed bytes a renderer page posts (`bytes:<base64>` or `{type:"bytes", payload}`). */
export function bytesFromPage(data: unknown): Uint8Array | null {
  if (typeof data === "string" && data.startsWith("bytes:")) return base64ToBytes(data.slice("bytes:".length));
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    if (record.type === "bytes") {
      const payload = record.payload;
      if (typeof payload === "string") return base64ToBytes(payload);
      if (payload instanceof Uint8Array) return payload;
      if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
    }
  }
  return null;
}

export class EmbedPipeBridge {
  private socket: BridgeSocket | null = null;
  private authed = false;
  /** True once a session was up. Bytes posted during a later outage are dropped, never replayed. */
  private hadSession = false;
  private stopped = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retries = 0;
  private readonly splitter = new FrameSplitter();
  private readonly outgoing: Uint8Array[] = [];

  constructor(
    private readonly port: BridgePort,
    private readonly io: EmbedBridgeIo,
    private readonly options: EmbedBridgeOptions,
  ) {}

  start(): void {
    this.port.onMessage((data) => {
      const bytes = bytesFromPage(data);
      if (!bytes || bytes.byteLength === 0) return;
      if (this.socket && this.authed) this.socket.write(bytes);
      else if (!this.hadSession) this.outgoing.push(bytes);
    });
    this.port.onClose(() => this.stop());
    this.port.start();
    this.connect();
  }

  get connected(): boolean {
    return this.authed;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.socket?.destroy();
    this.socket = null;
    try {
      this.port.close();
    } catch {
      // The page side may already be gone.
    }
  }

  private connect(): void {
    if (this.stopped) return;
    const token = this.io.readToken(this.options.tokenPath);
    if (token === null) {
      this.retry();
      return;
    }
    this.splitter.reset();
    const socket = this.io.connect(this.options.pipePath);
    this.socket = socket;
    socket.on("error", (error) => this.io.log?.("embed.pipe_error", { error: error.message }));
    socket.on("connect", () => {
      socket.write(
        encodeJsonFrame({
          jsonrpc: "2.0",
          id: HELLO_ID,
          method: "session.hello",
          params: { token, protocol: "1.1", client: { name: this.options.clientName ?? "ef-opencode-embed", version: "0.0.0" } },
        }),
      );
    });
    socket.on("data", (chunk) => this.onData(socket, chunk));
    socket.on("close", () => {
      const was = this.authed;
      this.authed = false;
      if (this.socket === socket) this.socket = null;
      if (this.stopped) return;
      if (was) this.post({ type: "status", status: "reconnecting" });
      this.retry();
    });
  }

  private onData(socket: BridgeSocket, chunk: Uint8Array): void {
    let frames: ReturnType<FrameSplitter["push"]>;
    try {
      frames = this.splitter.push(chunk);
    } catch (error) {
      this.io.log?.("embed.frame_error", { error: String(error) });
      socket.destroy();
      return;
    }
    for (const { channel, frame, payload } of frames) {
      if (!this.authed) {
        if (channel !== JSON_CHANNEL) continue;
        const reply = parseRecord(payload);
        if (reply?.id !== HELLO_ID) continue;
        if (!reply.result) {
          this.io.log?.("embed.hello_refused", { error: JSON.stringify(reply.error ?? null) });
          socket.destroy();
          return;
        }
        this.authed = true;
        this.hadSession = true;
        for (const pending of this.outgoing.splice(0)) socket.write(pending);
        this.retries = 0;
        this.post({ type: "status", status: "connected" });
        continue;
      }
      this.post({ type: "bytes", encoding: "base64", payload: bytesToBase64(frame) });
    }
  }

  private post(message: unknown): void {
    try {
      this.port.postMessage(message);
    } catch (error) {
      this.io.log?.("embed.port_post_failed", { error: String(error) });
    }
  }

  private retry(): void {
    if (this.stopped) return;
    // Short first pauses: the pipe is usually a moment away. A successful connect starts them again.
    const delay = this.options.retryMs ?? [100, 200][this.retries] ?? 500;
    this.retries += 1;
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }
}

function parseRecord(payload: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(payload));
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

function base64ToBytes(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, "base64"));
}
