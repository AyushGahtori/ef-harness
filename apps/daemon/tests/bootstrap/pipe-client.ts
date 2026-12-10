// Test helper (not a test file): a JSON-RPC client for the daemon's named pipe. It starts no process. Every timer it
// starts is cleared when its request settles, so a finished test leaves no timer or socket behind.
import net from "node:net";
import { FrameCodec } from "../../src/bootstrap/frame-codec.js";

const REQUEST_TIMEOUT_MS = 20_000;

interface Waiter {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class PipeClient {
  private readonly socket: net.Socket;
  private readonly codec = new FrameCodec();
  private nextId = 1;
  private readonly waiters = new Map<number, Waiter>();
  private readonly notes: unknown[] = [];
  private readonly binary = new Map<number, Buffer[]>();

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("error", () => undefined);
  }

  /** Connects and authenticates with `token`. Resolves once session.hello is answered. */
  static async connect(pipePath: string, token: string): Promise<PipeClient> {
    const client = await PipeClient.open(pipePath);
    await client.request("session.hello", { token, protocol: "1.1", client: { name: "test", version: "0" } });
    return client;
  }

  /** Connects without authenticating (for the tests that send their own hello or none). */
  static open(pipePath: string): Promise<PipeClient> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(pipePath);
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        resolve(new PipeClient(socket));
      });
    });
  }

  private onData(chunk: Buffer): void {
    for (const frame of this.codec.push(chunk)) {
      if (frame.channel === 1 && frame.streamId !== null) {
        const list = this.binary.get(frame.streamId) ?? [];
        list.push(Buffer.from(frame.payload));
        this.binary.set(frame.streamId, list);
        continue;
      }
      const message = JSON.parse(Buffer.from(frame.payload).toString("utf8")) as {
        id?: number;
        result?: unknown;
        error?: { message?: string; code?: number };
        method?: string;
        params?: unknown;
      };
      const waiter = typeof message.id === "number" ? this.waiters.get(message.id) : undefined;
      if (waiter && typeof message.id === "number") {
        this.waiters.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new RpcError(message.error.message ?? "rpc error", message.error.code));
        else waiter.resolve(message.result);
      } else {
        this.notes.push(message);
      }
    }
  }

  request(method: string, params: unknown): Promise<unknown> {
    return this.send(method, params);
  }

  requestEnvelope(method: string, params: unknown, opId: string): Promise<unknown> {
    return this.send(method, params, opId);
  }

  /** The error code of a failed call, or undefined when the call succeeded. */
  async errorCode(method: string, params: unknown): Promise<number | undefined> {
    try {
      await this.send(method, params);
      return undefined;
    } catch (error) {
      return error instanceof RpcError ? error.code : undefined;
    }
  }

  private send(method: string, params: unknown, opId?: string): Promise<unknown> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiters.delete(id)) reject(new Error(`timeout ${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.waiters.set(id, { resolve, reject, timer });
      const message: { jsonrpc: "2.0"; id: number; method: string; params: unknown; op_id?: string } = {
        jsonrpc: "2.0",
        id,
        method,
        params,
      };
      if (opId !== undefined) message.op_id = opId;
      this.socket.write(FrameCodec.encodeJson(Buffer.from(JSON.stringify(message))));
    });
  }

  notifications(): readonly unknown[] {
    return this.notes;
  }

  binaryBytes(streamId: number): Buffer {
    return Buffer.concat(this.binary.get(streamId) ?? []);
  }

  close(): void {
    this.socket.destroy();
  }
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

/** One raw frame on a fresh connection: the answer to a single message, or undefined when the daemon closed first. */
export function rawCall(pipePath: string, message: unknown): Promise<{ error?: { code?: number }; result?: unknown } | undefined> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipePath);
    const codec = new FrameCodec();
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("raw call timed out"));
    }, REQUEST_TIMEOUT_MS);
    const done = (value: { error?: { code?: number }; result?: unknown } | undefined): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    socket.on("error", () => done(undefined));
    socket.on("close", () => done(undefined));
    socket.on("connect", () => {
      socket.write(FrameCodec.encodeJson(Buffer.from(JSON.stringify(message))));
    });
    socket.on("data", (chunk: Buffer) => {
      for (const frame of codec.push(chunk)) {
        if (frame.channel !== 0) continue;
        done(JSON.parse(Buffer.from(frame.payload).toString("utf8")) as { error?: { code?: number } });
        return;
      }
    });
  });
}
