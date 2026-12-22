// The daemon in the test process. `inProcessDaemon()` calls the real `createHarnessDaemon` with fakes for everything
// that is slow or external, and talks to it over a real named pipe with the real frame codec. No child process starts.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { createRequire } from "node:module";
import { FrameCodec } from "../../../apps/daemon/src/bootstrap/frame-codec.js";
import { readSessionToken } from "../../../apps/daemon/src/bootstrap/session-token.js";
import type { HarnessDaemon, HarnessdOptions } from "../../../apps/daemon/src/bootstrap/daemon-server.js";
import { repoRoot } from "./aliases.js";
import { expect } from "vitest";
import { fakeGateway, fakeProbe, fakeProject } from "./fakes.js";
import { tempDir, uniquePipe } from "./temp.js";

/** How long one RPC may wait for its answer. A test that waits this long has a bug, so it fails instead of hanging. */
const REQUEST_TIMEOUT_MS = 20_000;
/** Idle shutdown never fires inside a test: the daemon's own idle timer is set far away. */
const IDLE_MS = 3_600_000;
const PROTOCOL = "1.1";

export interface DaemonEvent {
  readonly seq: number;
  readonly id: string;
  readonly type: string;
  readonly payload?: unknown;
  readonly projectId?: string | null;
}

export interface EventFilter {
  /** Only events of this project id. Omitted: every project. */
  readonly project?: string;
  /** Replay from this sequence number. Default 0 (the whole log). */
  readonly sinceSeq?: number;
  /** Only events of this type. */
  readonly type?: string;
}

/**
 * Options for `inProcessDaemon`. Every `createHarnessDaemon` option is accepted and passed through (idleMs, simStepMs,
 * handshakeMs, sandboxProbe, sandboxProbeTimeoutMs, sandboxTier, probeOnStartup, diffNote, modelGateway, ...). A value
 * given here replaces the kit's default for that option; an option left undefined keeps the default.
 */
export interface InProcessDaemonOptions extends Partial<Omit<HarnessdOptions, "profileDir" | "pipePath">> {
  /** Profile folder. Default: a fresh temp folder for this test. */
  readonly profileDir?: string;
  /** Named pipe path. Default: a unique pipe for this test. */
  readonly pipePath?: string;
}

/** A daemon this worker opened and has not closed yet, with the test file that opened it. */
interface OpenInProcess {
  readonly testPath: string;
  readonly close: () => Promise<void>;
}
const openInProcess = new Set<OpenInProcess>();

/**
 * A worker runs one test file at a time, so a daemon still open from another file was left open by that file, and that
 * file's open-handle check has already reported it. Such a daemon holds the project state.db singleton (the db package
 * keys open projects by projectId "m1"), so it is closed here before the next daemon boots, instead of that boot failing
 * with "state.db opened at ...". A daemon from the same file is left alone.
 */
async function closeDaemonsLeftByOtherFiles(testPath: string): Promise<void> {
  for (const entry of [...openInProcess]) {
    if (entry.testPath !== testPath) await entry.close();
  }
}

export interface BootTiming {
  /** Loading the daemon module graph (paid once per worker, then cached). */
  readonly importMs: number;
  /** `daemon.start()`: lock, databases, listener, ready file. */
  readonly startMs: number;
}

export interface TestDaemon {
  readonly profileDir: string;
  readonly pipePath: string;
  readonly boot: BootTiming;
  /** The daemon object itself, for the rare test that must reach inside. Prefer RPC. */
  readonly raw: HarnessDaemon;
  /** Authenticates the connection with the session token. Calls before this fail with "unauthorized". */
  hello(): Promise<unknown>;
  /** One RPC. Requires `hello()` first. */
  call<T = unknown>(method: string, params?: Record<string, unknown>, opId?: string): Promise<T>;
  /** Live events (after a replay from `sinceSeq`). The iterator ends when the daemon closes. */
  events(filter?: EventFilter): AsyncGenerator<DaemonEvent>;
  /** Creates and opens a project named `name` in a fresh temp folder. Returns the open-project result. */
  project(name: string): Promise<{ readonly projectId: string; readonly workspaceDir: string; readonly raw: unknown }>;
  /** Stops the daemon and removes its connection. Safe to call twice. */
  close(): Promise<void>;
}

interface Waiter {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

/** The JSON-RPC side of one pipe connection: request/response by id, and notifications to listeners. */
/** The framed connection to a backend, also for tests that start one as its own process. */
export class RpcChannel {
  private readonly codec = new FrameCodec();
  private nextId = 1;
  private readonly waiters = new Map<number, Waiter>();
  private readonly listeners = new Set<(method: string, params: unknown) => void>();
  private closedFlag = false;
  private readonly closeListeners = new Set<() => void>();

  private constructor(private readonly socket: net.Socket) {
    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("close", () => {
      this.closedFlag = true;
      for (const [id, waiter] of this.waiters) {
        this.waiters.delete(id);
        waiter.reject(new Error("connection closed"));
      }
      for (const listener of this.closeListeners) listener();
    });
    socket.on("error", () => undefined);
  }

  static connect(pipePath: string): Promise<RpcChannel> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(pipePath);
      const onError = (error: Error): void => reject(error);
      socket.once("error", onError);
      socket.once("connect", () => {
        socket.off("error", onError);
        resolve(new RpcChannel(socket));
      });
    });
  }

  get closed(): boolean {
    return this.closedFlag;
  }

  private onData(chunk: Buffer): void {
    for (const frame of this.codec.push(chunk)) {
      // Binary stream frames (channel 1) carry bytes, not RPC messages; this kit does not read them.
      if (frame.channel === 1) continue;
      const message = JSON.parse(Buffer.from(frame.payload).toString("utf8")) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
        method?: string;
        params?: unknown;
      };
      if (typeof message.id === "number" && this.waiters.has(message.id)) {
        const waiter = this.waiters.get(message.id);
        this.waiters.delete(message.id);
        if (!waiter) continue;
        if (message.error) waiter.reject(new Error(message.error.message ?? "rpc error"));
        else waiter.resolve(message.result);
      } else if (typeof message.method === "string") {
        for (const listener of this.listeners) listener(message.method, message.params);
      }
    }
  }

  request(method: string, params: unknown, opId?: string): Promise<unknown> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiters.delete(id)) reject(new Error(`timeout ${method}`));
      }, REQUEST_TIMEOUT_MS);
      this.waiters.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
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

  onNotification(listener: (method: string, params: unknown) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onClose(listener: () => void): void {
    this.closeListeners.add(listener);
  }

  /** Destroys the socket and resolves once Node reports it closed, so no pipe handle outlives the call. */
  end(): Promise<void> {
    const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
    if (this.closedFlag) return settle();
    return new Promise<void>((resolve) => {
      this.socket.once("close", () => resolve());
      this.socket.destroy();
    }).then(settle);
  }
}

/** Live pipe handles in this process (client and server sockets). */
function livePipeCount(): number {
  return process.getActiveResourcesInfo().filter((kind) => kind === "PipeWrap").length;
}

/** Polls until the pipe count is back to `target` or `boundMs` passes. Bounded, so a real leak still shows. */
async function waitForPipeCount(target: number, boundMs: number): Promise<void> {
  const deadline = performance.now() + boundMs;
  while (livePipeCount() > target && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

type DaemonServerModule = { readonly createHarnessDaemon: (options: HarnessdOptions) => HarnessDaemon };

/**
 * Loads the pre-built daemon bundle (fast-global-setup.ts builds it) with Node's own loader. require() of an ES module
 * (Node 22.12+) keeps vitest from transforming the 32 MB bundle; Node caches it for the whole worker.
 */
const requireFromKit = createRequire(import.meta.url);
let daemonModule: DaemonServerModule | null = null;

/** Where fast-global-setup.ts puts the bundle. A fixed path, so the setup file can load it before any test starts. */
export function daemonBundlePath(root: string = repoRoot()): string {
  return path.join(root, "test-results", "daemon-bundle", "daemon.mjs");
}

/** Loads the bundle into this worker (once). Call it from a setup file to keep the first load out of test timers. */
export function preloadDaemonBundle(): void {
  if (daemonModule) return;
  const file = daemonBundlePath();
  if (!fs.existsSync(file)) throw new Error(`the daemon bundle is missing at ${file}: fast-global-setup.ts did not run`);
  daemonModule = requireFromKit(file) as DaemonServerModule;
}

function loadDaemonModule(): DaemonServerModule {
  preloadDaemonBundle();
  if (!daemonModule) throw new Error("the daemon bundle did not load");
  return daemonModule;
}

function daemonOptions(profileDir: string, pipePath: string, options: InProcessDaemonOptions): HarnessdOptions {
  const defaults: HarnessdOptions = {
    profileDir,
    pipePath,
    daemonVersion: "test-kit",
    simTask: true,
    simStepMs: 0,
    idleMs: IDLE_MS,
    handshakeMs: 2_000,
    diffNote: "test-kit diff",
    largeDiffBytes: 0,
    probeOnStartup: false,
    sandboxProbe: fakeProbe("worktree"),
    modelGateway: fakeGateway(),
  };
  // Every other createHarnessDaemon option is passed through as given. profileDir and pipePath come from the arguments above.
  const given: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (key === "profileDir" || key === "pipePath" || value === undefined) continue;
    given[key] = value;
  }
  return { ...defaults, ...given } as HarnessdOptions;
}

/**
 * Boots the real daemon in this process and connects to it over a named pipe. Nothing is spawned.
 * The connection is not authenticated yet: call `hello()` first.
 */
export async function inProcessDaemon(options: InProcessDaemonOptions = {}): Promise<TestDaemon> {
  const profileDir = options.profileDir ?? tempDir("daemon-profile");
  const pipePath = options.pipePath ?? uniquePipe("daemon");
  fs.mkdirSync(profileDir, { recursive: true });

  const alreadyLoaded = daemonModule !== null;
  const importStarted = performance.now();
  const { createHarnessDaemon } = loadDaemonModule();
  const importMs = alreadyLoaded ? 0 : performance.now() - importStarted;

  const testPath = expect.getState().testPath ?? "";
  await closeDaemonsLeftByOtherFiles(testPath);
  const raw = createHarnessDaemon(daemonOptions(profileDir, pipePath, options));
  const startStarted = performance.now();
  await raw.start();
  const startMs = performance.now() - startStarted;

  const pipesBeforeConnect = livePipeCount();
  const channel = await RpcChannel.connect(pipePath);
  let helloResult: Promise<unknown> | null = null;
  let closed = false;

  const requireOpen = (): void => {
    if (closed) throw new Error("the in-process daemon is closed");
  };

  const hello = (): Promise<unknown> => {
    requireOpen();
    helloResult ??= channel.request("session.hello", {
      token: readSessionToken(path.join(profileDir, "session.token")),
      protocol: PROTOCOL,
      client: { name: "test-kit", version: "0" },
    });
    return helloResult;
  };

  const call = async <T = unknown>(method: string, params: Record<string, unknown> = {}, opId?: string): Promise<T> => {
    requireOpen();
    if (helloResult === null) throw new Error(`call ${method} before hello(): the connection is not authenticated`);
    return (await channel.request(method, params, opId)) as T;
  };

  const events = async function* (filter: EventFilter = {}): AsyncGenerator<DaemonEvent> {
    const queue: DaemonEvent[] = [];
    let wake: (() => void) | null = null;
    let ended = false;
    const unsubscribe = channel.onNotification((method, params) => {
      if (method !== "events.batch") return;
      const batch = params as { events?: DaemonEvent[] };
      for (const event of batch.events ?? []) {
        if (filter.type !== undefined && event.type !== filter.type) continue;
        queue.push(event);
      }
      wake?.();
      wake = null;
    });
    channel.onClose(() => {
      ended = true;
      wake?.();
    });
    try {
      await call("events.subscribe", {
        ...(filter.project !== undefined ? { project: filter.project } : {}),
        since_seq: filter.sinceSeq ?? 0,
      });
      while (!ended && !closed) {
        const next = queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      unsubscribe();
    }
  };

  const project = async (name: string) => {
    // project.create runs `git init` when the folder has no .git. fakeProject writes a .git marker, so a fast test does not
    // spawn. Anything that needs a real repository belongs in a system test (gitRepo).
    const workspaceDir = fakeProject(name);
    const raw = await call<Record<string, unknown>>("project.create", { workspaceDir, title: name });
    const opened = raw.project as { projectId?: unknown } | undefined;
    const projectId = typeof opened?.projectId === "string" ? opened.projectId : name;
    return { projectId, workspaceDir, raw };
  };

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    // Shut the daemon down while the client is still connected. The daemon drops its connections from its own list in
    // shutdown, which also clears each connection's handshake timer. A client that closes first would leave that timer
    // armed for the handshake window (the daemon's close handler does not clear it), so the client closes second.
    await raw.shutdown("test-kit close");
    await channel.end();
    // The daemon destroys its server-side socket without waiting for the handle to close, and that teardown can finish a
    // few milliseconds after close() returns (more under load). Wait for it, up to a bound; a handle that outlives the bound
    // is still reported by the open-handle check.
    await waitForPipeCount(pipesBeforeConnect, 1_000);
    openInProcess.delete(record);
  };
  const record: OpenInProcess = { testPath, close };
  openInProcess.add(record);

  return {
    profileDir,
    pipePath,
    boot: { importMs, startMs },
    raw,
    hello,
    call,
    events,
    project,
    close,
  };
}
