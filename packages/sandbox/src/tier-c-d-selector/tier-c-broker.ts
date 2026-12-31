import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { MessageChannel, Worker, receiveMessageOnPort, type MessagePort } from "node:worker_threads";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TierCLaunchError } from "./errors.js";

export interface BrokerResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly exitCode?: number;
  readonly pid?: number;
  readonly timedOut?: boolean;
  readonly capabilitySid?: string;
  readonly drive?: string;
  readonly exists?: boolean;
  readonly reparse?: boolean;
  readonly allowModify?: boolean;
  readonly denyWrite?: boolean;
  /** An explicit Deny rule exists for the current user SID (blocks delete for the sandboxed token too). */
  readonly userDeny?: boolean;
  /** A user-SID Deny covers DELETE on the object itself (the `.git` pointer, node_modules). */
  readonly userDenyDelete?: boolean;
  /** A user-SID Deny covers DELETE_CHILD on the directory (the worktree root). */
  readonly userDenyDeleteChild?: boolean;
  /** Mandatory-label SDDL of the object, for example `S:AI(ML;OICI;NW;;;LW)`. Empty when none is set. */
  readonly label?: string;
  /** DACL SDDL of the object. Used with the label as the object's fingerprint. */
  readonly acl?: string;
  readonly applied?: number;
  readonly skippedReparse?: number;
  readonly results?: readonly BrokerResult[];
}

function brokerScriptPath(): string {
  return fileURLToPath(new URL("./tier-c-broker.ps1", import.meta.url));
}

function powershellPath(): string {
  const root = process.env.SystemRoot ?? "C:\\Windows";
  return path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

export interface TierCBrokerApi {
  prepare(input: { readonly worktree: string; readonly temp: string; readonly capabilitySid: string; readonly requireEmpty?: boolean }): Promise<BrokerResult>;
  /** Deny-write mark on one existing file or directory (never creates it). */
  protect(input: { readonly path: string; readonly capabilitySid: string; readonly isDirectory: boolean }): Promise<BrokerResult>;
  /** Medium label (NO_WRITE_UP) on one existing pool tree, in one label write. No capability SID is involved. */
  protectPool(input: { readonly path: string }): Promise<BrokerResult>;
  /** Reads back the explicit DACL and mandatory label of one existing object. */
  verify(input: { readonly path: string; readonly capabilitySid: string; readonly isDirectory: boolean }): Promise<BrokerResult>;
  /** Removes the user-SID deny rules from one object so the app can delete it (disposal only). Synchronous. */
  releaseSync(items: readonly { readonly path: string; readonly isDirectory: boolean }[]): BrokerResult;
  /** Several Verify calls in one PowerShell process. Results are in the same order as `items`. */
  verifyMany(input: { readonly items: readonly { readonly path: string; readonly capabilitySid: string; readonly isDirectory: boolean }[] }): Promise<BrokerResult>;
  /** Explicit opt-in walk of an existing tree: `allow` grants Modify, `deny` marks write-deny. */
  tree(input: { readonly root: string; readonly capabilitySid: string; readonly mode: "allow" | "deny" }): Promise<BrokerResult>;
  classify(target: string): Promise<BrokerResult>;
  launch(input: {
    readonly capabilitySid: string;
    readonly suspend: boolean;
    readonly pidFile: string;
    readonly controlFile: string;
    readonly executable: string;
    readonly commandLine: string;
    readonly cwd: string;
    readonly envText: string;
    readonly timeoutMs: number;
    /** "low": no write-restricted check (see tier-c-broker.ps1). Unset is the strict guard. */
    readonly guard?: "low";
  }): Promise<BrokerResult>;
}

/** Non-launch requests (prepare, protect, verify, tree, classify) get the bound the per-call broker always had. */
const ADMIN_TIMEOUT_MS = 120_000;
/** Time a fresh broker process gets to compile its C# and print the ready line. */
const READY_TIMEOUT_MS = 90_000;
/** Launch lanes that can run at once. A suspended or waiting launch holds one for its whole run. */
const MAX_LAUNCH_LANES = 4;
/** An idle lane is stopped after this long, so a finished command does not keep a PowerShell process alive. */
const IDLE_REAP_MS = 30_000;
/** Grace period before a lane whose stdin was closed is force-killed. */
const CLOSE_GRACE_MS = 5_000;

/** Every live lane, so the process exit hook can stop them all. */
const liveLanes = new Set<WarmLane>();

/**
 * One exit hook, installed only while at least one lane is live. It is removed again when the last lane leaves, so the
 * process never accumulates an exit listener per broker, per session, or per module load.
 */
function onProcessExit(): void {
  for (const lane of liveLanes) lane.killNow();
}
let exitHookInstalled = false;

function trackLane(lane: WarmLane): void {
  liveLanes.add(lane);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", onProcessExit);
}

function untrackLane(lane: WarmLane): void {
  liveLanes.delete(lane);
  if (liveLanes.size > 0 || !exitHookInstalled) return;
  exitHookInstalled = false;
  process.off("exit", onProcessExit);
}
interface PendingRequest {
  readonly resolve: (result: BrokerResult) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/**
 * One long-lived `powershell -File tier-c-broker.ps1 -Serve` process. Each request is one JSON line on stdin with an
 * `id`; each reply is one `{"id":N,"result":...}` line on stdout. The process prints `{"ready":true}` once its C# is
 * compiled. Any protocol fault, crash, or request timeout stops the process, which also closes its kill-on-close job.
 */
class WarmLane {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly ready: Promise<void>;
  private resolveReady!: () => void;
  private rejectReady!: (error: Error) => void;
  private readyTimer: NodeJS.Timeout | undefined;
  private reapTimer: NodeJS.Timeout | undefined;
  private buffer = "";
  private stderr = "";
  private nextId = 1;
  private inFlight = 0;
  private closed = false;

  constructor(
    scriptPath: string,
    private readonly onGone: (lane: WarmLane) => void,
  ) {
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.ready.catch(() => undefined);
    this.child = spawn(
      powershellPath(),
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-Serve"],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    trackLane(this);
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.onStdout(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    // A write after the process exits raises EPIPE here; the exit handler below reports the failure instead.
    this.child.stdin.on("error", () => undefined);
    this.child.on("error", (error) => this.fail(new TierCLaunchError(`Tier C broker failed to start: ${error.message}`)));
    this.child.on("exit", (code) =>
      this.fail(new TierCLaunchError(`Tier C broker exited with code ${code ?? "null"}. ${this.stderr.trim()}`.trim())),
    );
    this.readyTimer = setTimeout(() => this.fail(new TierCLaunchError("Tier C broker did not become ready in time.")), READY_TIMEOUT_MS);
  }

  get isUsable(): boolean {
    return !this.closed;
  }

  /** The PowerShell process for this lane. Callers stop it when it still holds a temp folder. */
  childProcess(): ChildProcess {
    return this.child;
  }

  /** Sends one request and resolves with its result. Waits for the ready line first. */
  request(payload: Record<string, unknown>, timeoutMs: number): Promise<BrokerResult> {
    this.inFlight += 1;
    this.unpark();
    return this.ready
      .then(() => this.send(payload, timeoutMs))
      .finally(() => {
        this.inFlight -= 1;
        if (this.inFlight === 0) this.park();
      });
  }

  /** Graceful stop when idle (stdin closed, the process exits on its own). Force stop when a request is still running. */
  close(): void {
    if (this.closed) return;
    if (this.inFlight > 0) {
      this.fail(new TierCLaunchError("Tier C broker was closed while a request was running."));
      return;
    }
    this.closed = true;
    this.unpark();
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.rejectReady(new TierCLaunchError("Tier C broker was closed before it became ready."));
    untrackLane(this);
    this.onGone(this);
    this.child.stdin.end();
    const killTimer = setTimeout(() => this.killNow(), CLOSE_GRACE_MS);
    killTimer.unref();
  }

  killNow(): void {
    if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill();
  }

  private send(payload: Record<string, unknown>, timeoutMs: number): Promise<BrokerResult> {
    if (this.closed) return Promise.reject(new TierCLaunchError("Tier C broker is not running."));
    const id = this.nextId++;
    return new Promise<BrokerResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(new TierCLaunchError(`Tier C broker request timed out after ${timeoutMs} ms. The broker process was stopped.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ ...payload, id })}\n`);
    });
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) this.onLine(line);
      if (this.closed) return;
      newline = this.buffer.indexOf("\n");
    }
  }

  private onLine(line: string): void {
    let message: { ready?: boolean; fatal?: string; id?: number | null; result?: BrokerResult };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      this.fail(new TierCLaunchError(`Tier C broker sent a line that is not JSON: ${line.slice(0, 200)}`));
      return;
    }
    if (message.ready === true) {
      if (this.readyTimer) clearTimeout(this.readyTimer);
      this.readyTimer = undefined;
      this.resolveReady();
      return;
    }
    if (typeof message.fatal === "string") {
      this.fail(new TierCLaunchError(`Tier C broker failed: ${message.fatal}`));
      return;
    }
    const entry = typeof message.id === "number" ? this.pending.get(message.id) : undefined;
    if (entry === undefined || message.result === undefined) {
      this.fail(new TierCLaunchError(`Tier C broker sent a reply that matches no request: ${line.slice(0, 200)}`));
      return;
    }
    this.pending.delete(message.id as number);
    clearTimeout(entry.timer);
    entry.resolve(message.result);
  }

  private fail(error: TierCLaunchError): void {
    if (this.closed) return;
    this.closed = true;
    this.unpark();
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.rejectReady(error);
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
    untrackLane(this);
    this.onGone(this);
    this.killNow();
  }

  private park(): void {
    if (this.closed || this.reapTimer) return;
    this.reapTimer = setTimeout(() => this.close(), IDLE_REAP_MS);
    this.reapTimer.unref();
  }

  private unpark(): void {
    if (this.reapTimer) clearTimeout(this.reapTimer);
    this.reapTimer = undefined;
  }
}

/** Admin lane plus a capped pool of launch lanes, shared by one TierCBroker instance. */
class WarmBrokerPool {
  private admin: WarmLane | undefined;
  private readonly launchLanes = new Set<WarmLane>();
  private readonly idle: WarmLane[] = [];
  private readonly waiters: Array<{ readonly resolve: (lane: WarmLane) => void; readonly reject: (error: Error) => void }> = [];

  constructor(private readonly scriptPath: string) {}

  runAdmin(payload: Record<string, unknown>, timeoutMs: number): Promise<BrokerResult> {
    if (this.admin === undefined || !this.admin.isUsable) {
      this.admin = new WarmLane(this.scriptPath, (lane) => this.forget(lane));
    }
    return this.admin.request(payload, timeoutMs);
  }

  async runLaunch(payload: Record<string, unknown>, timeoutMs: number): Promise<BrokerResult> {
    const lane = await this.acquireLaunchLane();
    try {
      return await lane.request(payload, timeoutMs);
    } finally {
      this.releaseLaunchLane(lane);
    }
  }

  /** PowerShell processes for lanes that are still tracked. Does not start or stop them. */
  laneProcesses(): ChildProcess[] {
    const lanes: WarmLane[] = [...this.launchLanes];
    if (this.admin) lanes.push(this.admin);
    return lanes.map((lane) => lane.childProcess());
  }

  /** Stops every lane and rejects anyone waiting for a launch lane. The next request starts new lanes. */
  close(): void {
    for (const waiter of this.waiters.splice(0)) waiter.reject(new TierCLaunchError("Tier C broker pool was closed."));
    const lanes = [...this.launchLanes];
    if (this.admin) lanes.push(this.admin);
    for (const lane of lanes) lane.close();
    this.idle.length = 0;
    this.admin = undefined;
  }

  private acquireLaunchLane(): Promise<WarmLane> {
    const idle = this.takeIdle();
    if (idle) return Promise.resolve(idle);
    if (this.launchLanes.size < MAX_LAUNCH_LANES) return Promise.resolve(this.newLaunchLane());
    return new Promise<WarmLane>((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  private newLaunchLane(): WarmLane {
    const lane = new WarmLane(this.scriptPath, (gone) => this.forget(gone));
    this.launchLanes.add(lane);
    return lane;
  }

  private takeIdle(): WarmLane | undefined {
    while (this.idle.length > 0) {
      const lane = this.idle.pop();
      if (lane !== undefined && lane.isUsable) return lane;
    }
    return undefined;
  }

  private releaseLaunchLane(lane: WarmLane): void {
    if (!lane.isUsable) return;
    const waiter = this.waiters.shift();
    if (waiter) {
      waiter.resolve(lane);
      return;
    }
    this.idle.push(lane);
  }

  /** Called once for every lane that stops, whether it failed, was closed, or was reaped. */
  private forget(lane: WarmLane): void {
    if (this.admin === lane) {
      this.admin = undefined;
      return;
    }
    if (!this.launchLanes.delete(lane)) return;
    const index = this.idle.indexOf(lane);
    if (index !== -1) this.idle.splice(index, 1);
    // The slot this lane freed belongs to the oldest waiter, if there is one.
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve(this.newLaunchLane());
  }
}

/** Longest a synchronous release may hold its caller. The same bound the file-mode release had. */
const RELEASE_TIMEOUT_MS = 120_000;

/**
 * The worker thread that owns one warm `-Serve` PowerShell lane. The calling thread blocks on Atomics.wait while that
 * thread does the lane I/O, so releaseSync stays synchronous without compiling the C# on every call. The worker is a
 * real file: an eval worker that called `require` threw, and with no `error` listener that throw killed the daemon.
 */
function releaseWorkerUrl(): URL {
  const compiled = new URL("./tier-c-release-worker.js", import.meta.url);
  if (fs.existsSync(fileURLToPath(compiled))) return compiled;
  // Vitest loads this module from TypeScript. Node runs that file in the worker directly.
  const source = new URL("./tier-c-release-worker.ts", import.meta.url);
  if (fs.existsSync(fileURLToPath(source))) return source;
  throw new TierCLaunchError("Tier C release worker file is missing.");
}

interface ReleaseReply {
  readonly id: number;
  readonly ok: boolean;
  readonly result?: BrokerResult;
  readonly error?: string;
  readonly fatal?: boolean;
}

interface ReleaseLane {
  readonly worker: Worker;
  readonly port: MessagePort;
  readonly flag: Int32Array;
  failure: string | undefined;
  abandoned: boolean;
}

let releaseLaneState: ReleaseLane | undefined;
let releaseRequestCounter = 0;
const releaseSleepCell = new Int32Array(new SharedArrayBuffer(4));

function openReleaseLane(): ReleaseLane {
  if (releaseLaneState !== undefined) return releaseLaneState;
  const channel = new MessageChannel();
  const flag = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(releaseWorkerUrl(), {
    // Do not inherit the host's loader flags (vitest, tsx). Node runs the worker file on its own.
    execArgv: [],
    workerData: { port: channel.port2, flag, fault: process.env.EF_HARNESS_TIER_C_RELEASE_FAULT ?? "" },
    transferList: [channel.port2],
  });
  const lane: ReleaseLane = { worker, port: channel.port1, flag, failure: undefined, abandoned: false };
  // A worker error must never surface as an uncaught exception on the daemon. Wake a blocked releaseSync, then
  // drop the lane so the next release starts a fresh worker.
  worker.on("error", (error) => {
    if (lane.abandoned) return;
    const message = error instanceof Error ? error.message : String(error);
    if (lane.failure === undefined) lane.failure = message;
    process.stderr.write(`tier-c release worker failed: ${message}\n`);
    Atomics.store(flag, 0, 1);
    Atomics.notify(flag, 0);
    if (releaseLaneState === lane) releaseLaneState = undefined;
  });
  // The worker and its port must not keep an otherwise idle process alive. Its lane stops when the process exits.
  worker.unref();
  channel.port1.unref();
  releaseLaneState = lane;
  return lane;
}

/** Logs the failure, drops the lane, and throws. The process stays up; only this release fails. */
function failReleaseLane(lane: ReleaseLane, message: string): never {
  lane.abandoned = true;
  if (releaseLaneState === lane) releaseLaneState = undefined;
  process.stderr.write(`tier-c release worker failed: ${message}\n`);
  void lane.worker.terminate().catch(() => undefined);
  const text = message.startsWith("Tier C release") ? message : `Tier C release worker failed: ${message}`;
  throw new TierCLaunchError(text);
}

/** Releases through the warm lane, blocking the caller until its reply arrives. Same result shape as file mode. */
function releaseOnWarmLane(scriptPath: string, items: readonly { readonly path: string; readonly isDirectory: boolean }[]): BrokerResult {
  const lane = openReleaseLane();
  releaseRequestCounter += 1;
  const id = releaseRequestCounter;
  lane.flag[0] = 0;
  try {
    lane.port.postMessage({ id, items, scriptPath, powershell: powershellPath() });
  } catch (error) {
    failReleaseLane(lane, error instanceof Error ? error.message : String(error));
  }
  const waited = Atomics.wait(lane.flag, 0, 0, RELEASE_TIMEOUT_MS);
  if (lane.failure !== undefined) failReleaseLane(lane, lane.failure);
  if (waited === "timed-out") {
    // A stalled lane is abandoned, so a late reply can never be matched to a later request.
    failReleaseLane(lane, `Tier C release timed out for ${items.length} object(s).`);
  }
  let reply: ReleaseReply | undefined;
  for (let spin = 0; spin < 10_000 && reply === undefined; spin += 1) {
    const received = receiveMessageOnPort(lane.port);
    if (received === undefined) {
      Atomics.wait(releaseSleepCell, 0, 0, 1);
      continue;
    }
    const message = received.message as ReleaseReply;
    if (message.id === id) reply = message;
  }
  if (lane.failure !== undefined) failReleaseLane(lane, lane.failure);
  if (reply === undefined) failReleaseLane(lane, `Tier C release produced no reply for ${items.length} object(s).`);
  if (reply.fatal === true) failReleaseLane(lane, reply.error ?? "release worker failed");
  if (!reply.ok || reply.result === undefined) throw new TierCLaunchError(`Tier C release failed: ${reply.error ?? "no result"}`);
  return reply.result;
}

export class TierCBroker implements TierCBrokerApi {
  private readonly pool: WarmBrokerPool;

  constructor(private readonly scriptPath = brokerScriptPath()) {
    this.pool = new WarmBrokerPool(scriptPath);
  }

  prepare(input: { readonly worktree: string; readonly temp: string; readonly capabilitySid: string; readonly requireEmpty?: boolean }): Promise<BrokerResult> {
    return this.invoke({
      action: "prepare",
      worktree: input.worktree,
      temp: input.temp,
      capabilitySid: input.capabilitySid,
      requireEmpty: input.requireEmpty !== false,
    });
  }

  protect(input: { readonly path: string; readonly capabilitySid: string; readonly isDirectory: boolean }): Promise<BrokerResult> {
    return this.invoke({ action: "protect", path: input.path, capabilitySid: input.capabilitySid, isDirectory: input.isDirectory });
  }

  protectPool(input: { readonly path: string }): Promise<BrokerResult> {
    return this.invoke({ action: "protect-pool", path: input.path });
  }

  verify(input: { readonly path: string; readonly capabilitySid: string; readonly isDirectory: boolean }): Promise<BrokerResult> {
    return this.invoke({ action: "verify", path: input.path, capabilitySid: input.capabilitySid, isDirectory: input.isDirectory });
  }

  releaseSync(items: readonly { readonly path: string; readonly isDirectory: boolean }[]): BrokerResult {
    return releaseOnWarmLane(this.scriptPath, items);
  }

  verifyMany(input: { readonly items: readonly { readonly path: string; readonly capabilitySid: string; readonly isDirectory: boolean }[] }): Promise<BrokerResult> {
    return this.invoke({ action: "verify-many", items: input.items.map((item) => ({ path: item.path, capabilitySid: item.capabilitySid, isDirectory: item.isDirectory })) });
  }

  tree(input: { readonly root: string; readonly capabilitySid: string; readonly mode: "allow" | "deny" }): Promise<BrokerResult> {
    return this.invoke({ action: "tree", root: input.root, capabilitySid: input.capabilitySid, mode: input.mode });
  }

  classify(target: string): Promise<BrokerResult> {
    return this.invoke({ action: "classify", path: target });
  }

  launch(input: {
    readonly capabilitySid: string;
    readonly suspend: boolean;
    readonly pidFile: string;
    readonly controlFile: string;
    readonly executable: string;
    readonly commandLine: string;
    readonly cwd: string;
    readonly envText: string;
    readonly timeoutMs: number;
    readonly guard?: "low";
  }): Promise<BrokerResult> {
    return this.invoke({
      action: "launch",
      guard: input.guard,
      capabilitySid: input.capabilitySid,
      suspend: input.suspend,
      pidFile: input.pidFile,
      controlFile: input.controlFile,
      executable: input.executable,
      commandLine: input.commandLine,
      cwd: input.cwd,
      envB64: Buffer.from(input.envText, "utf8").toString("base64"),
      timeoutMs: input.timeoutMs,
    });
  }

  /** Stops the warm broker processes. Safe to call more than once; the next request starts new ones. */
  close(): void {
    this.pool.close();
  }

  /**
   * PowerShell lanes this broker has started and not yet forgotten. A test stops them with `killProcessTree`
   * before deleting a temp folder they still hold. Does not start or stop anything.
   */
  laneProcesses(): ChildProcess[] {
    return this.pool.laneProcesses();
  }

  private invoke(request: Record<string, unknown>): Promise<BrokerResult> {
    // A launch may run for its whole timeout, so its bound is that timeout plus slack. A timed-out broker call is
    // reported as a launch failure, never as a pass.
    if (request.action === "launch") {
      const timeoutMs = typeof request.timeoutMs === "number" ? request.timeoutMs + 20_000 : ADMIN_TIMEOUT_MS;
      return this.pool.runLaunch(request, timeoutMs);
    }
    return this.pool.runAdmin(request, ADMIN_TIMEOUT_MS);
  }
}

let sharedBroker: TierCBroker | undefined;
/** One broker per process, so every checkout, provider and selector reuses the same warm lanes. */
export function sharedTierCBroker(): TierCBroker {
  if (sharedBroker === undefined) sharedBroker = new TierCBroker();
  return sharedBroker;
}

/**
 * Starts the helper that prepares task folders, so the first task does not wait the four seconds that takes. It only
 * asks what kind of folder the temp folder is. A helper that cannot start is reported by the first task that needs it.
 */
export function warmTierCBroker(): void {
  if (process.platform !== "win32") return;
  sharedTierCBroker().classify(os.tmpdir()).catch(() => undefined);
}
