// S1 bridge probe. Bundled with esbuild into one ESM file and imported by the spike plugin INSIDE the stock
// OpenCode sidecar (a Bun process), so the named pipe is held by Bun, exactly as the production EF plugin would.
//
// It speaks the real harnessd wire protocol (5-byte frames, JSON-RPC, `session.hello`, `snapshot.get`,
// `events.subscribe`) using the repo's own FrameCodec and JSON-RPC helpers. It does NOT use
// `NamedPipeClient`, because that class silently drops JSON-RPC notifications (`events.batch`): a finding of
// this spike, recorded in REPORT.md.
import fs from "node:fs";
import net from "node:net";
import { FrameCodec } from "../../../packages/ipc/src/transport/frame-codec.js";
import { decodeJsonPayload, encodeJsonRpc } from "../../../packages/ipc/src/transport/json-rpc.js";

export interface SoakOptions {
  readonly pipePath: string;
  readonly tokenPath: string;
  readonly durationMs: number;
  /** Force one socket teardown at this fraction of the run and resume from the last seen seq. */
  readonly reconnectAt?: number;
  readonly pingEveryMs?: number;
}

export interface SoakResult {
  readonly runtime: string;
  readonly startedAtSeq: number;
  readonly streamEpoch: number;
  readonly lastSeq: number;
  readonly eventsReceived: number;
  readonly gaps: readonly { readonly after: number; readonly next: number }[];
  readonly duplicates: number;
  readonly reconnects: number;
  readonly resumeStatuses: readonly string[];
  readonly pings: number;
  readonly pingFailures: number;
  readonly maxBatch: number;
  readonly elapsedMs: number;
  readonly error?: string;
}

interface Conn {
  readonly socket: net.Socket;
  request(method: string, params: unknown): Promise<unknown>;
  close(): void;
}

function connect(
  options: SoakOptions,
  onEvents: (events: readonly { seq: number }[]) => void,
): Promise<Conn> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(options.pipePath);
    const codec = new FrameCodec();
    const pending = new Map<
      number,
      { resolve: (value: unknown) => void; reject: (error: Error) => void }
    >();
    let nextId = 1;
    socket.on("data", (chunk: Buffer) => {
      for (const frame of codec.push(chunk)) {
        if (frame.channel !== 0) continue;
        const message = decodeJsonPayload(frame) as {
          id?: number | null;
          method?: string;
          params?: { events?: { seq: number }[] };
          result?: unknown;
          error?: { message: string };
        };
        if (message.method === "events.batch" && message.params?.events) {
          onEvents(message.params.events);
          continue;
        }
        if (typeof message.id !== "number") continue;
        const waiter = pending.get(message.id);
        if (!waiter) continue;
        pending.delete(message.id);
        if (message.error) waiter.reject(new Error(message.error.message));
        else waiter.resolve(message.result);
      }
    });
    socket.on("close", () => {
      for (const waiter of pending.values()) waiter.reject(new Error("pipe closed"));
      pending.clear();
    });
    const request = (method: string, params: unknown): Promise<unknown> =>
      new Promise((resolveRequest, rejectRequest) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          rejectRequest(new Error(`${method} timed out`));
        }, 15_000);
        pending.set(id, {
          resolve: (value) => {
            clearTimeout(timer);
            resolveRequest(value);
          },
          reject: (error) => {
            clearTimeout(timer);
            rejectRequest(error);
          },
        });
        socket.write(encodeJsonRpc({ jsonrpc: "2.0", id, method, params }));
      });
    socket.once("error", reject);
    socket.once("connect", async () => {
      socket.off("error", reject);
      try {
        const token = fs.readFileSync(options.tokenPath, "utf8").trim().toLowerCase();
        await request("session.hello", {
          token,
          protocol: "1.1",
          client: { name: "opencode-plugin-spike", version: "0.0.0" },
        });
        resolve({ socket, request, close: () => socket.destroy() });
      } catch (error) {
        socket.destroy();
        reject(error);
      }
    });
  });
}

export async function runSoak(options: SoakOptions): Promise<SoakResult> {
  const started = Date.now();
  const seen = new Set<number>();
  const gaps: { after: number; next: number }[] = [];
  const resumeStatuses: string[] = [];
  let duplicates = 0;
  let lastSeq = 0;
  let maxBatch = 0;
  let reconnects = 0;
  let pings = 0;
  let pingFailures = 0;
  let epoch = 0;
  const onEvents = (events: readonly { seq: number }[]): void => {
    maxBatch = Math.max(maxBatch, events.length);
    for (const event of events) {
      if (seen.has(event.seq)) {
        duplicates += 1;
        continue;
      }
      if (lastSeq !== 0 && event.seq !== lastSeq + 1)
        gaps.push({ after: lastSeq, next: event.seq });
      seen.add(event.seq);
      lastSeq = event.seq;
    }
  };
  const runtime =
    typeof (globalThis as { Bun?: { version: string } }).Bun !== "undefined"
      ? `bun ${(globalThis as unknown as { Bun: { version: string } }).Bun.version}`
      : `node ${process.version}`;
  try {
    let conn = await connect(options, onEvents);
    const snapshot = (await conn.request("snapshot.get", {})) as {
      as_of_seq: number;
      stream_epoch: number;
    };
    epoch = snapshot.stream_epoch;
    lastSeq = snapshot.as_of_seq;
    const startedAtSeq = snapshot.as_of_seq;
    const sub = (await conn.request("events.subscribe", {
      since_seq: lastSeq,
      stream_epoch: epoch,
    })) as { status: string };
    resumeStatuses.push(sub.status);
    const pingTimer = setInterval(() => {
      conn.request("session.ping", {}).then(
        () => {
          pings += 1;
        },
        () => {
          pingFailures += 1;
        },
      );
    }, options.pingEveryMs ?? 30_000);
    let reconnected = false;
    const reconnectAt = options.reconnectAt ?? 0.5;
    while (Date.now() - started < options.durationMs) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (!reconnected && Date.now() - started > options.durationMs * reconnectAt) {
        reconnected = true;
        reconnects += 1;
        conn.close();
        // a real outage: events keep being produced while this client is away
        await new Promise((resolve) => setTimeout(resolve, 1500));
        conn = await connect(options, onEvents);
        const resumed = (await conn.request("events.subscribe", {
          since_seq: lastSeq,
          stream_epoch: epoch,
        })) as { status: string };
        resumeStatuses.push(resumed.status);
      }
    }
    // drain: let the last batches arrive before the caller reads the daemon's final seq
    await new Promise((resolve) => setTimeout(resolve, 1500));
    clearInterval(pingTimer);
    conn.close();
    return {
      runtime,
      startedAtSeq,
      streamEpoch: epoch,
      lastSeq,
      eventsReceived: seen.size,
      gaps,
      duplicates,
      reconnects,
      resumeStatuses,
      pings,
      pingFailures,
      maxBatch,
      elapsedMs: Date.now() - started,
    };
  } catch (error) {
    return {
      runtime,
      startedAtSeq: 0,
      streamEpoch: epoch,
      lastSeq,
      eventsReceived: seen.size,
      gaps,
      duplicates,
      reconnects,
      resumeStatuses,
      pings,
      pingFailures,
      maxBatch,
      elapsedMs: Date.now() - started,
      error: String((error as Error)?.stack ?? error),
    };
  }
}
