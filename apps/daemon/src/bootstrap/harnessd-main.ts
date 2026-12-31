import "./boot-line.js";
import fs from "node:fs";
import module from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { resolveOwnProcessStartTime, TelemetryDb } from "@ef-harness/db";
import { warmWhisperBpe } from "@ef-harness/dictation";
import { readAlive, startAliveRecord, unexpectedEnd, writeBoot } from "../lifecycle/beacon.js";
import { vault } from "@ef-harness/governor";
import { useBundledTools } from "../execution/required-tools.js";
import { createModelGateway } from "../models/model-gateway.js";
import { DEFAULT_SANDBOX_PROBE_TIMEOUT_MS, createHarnessDaemon, type HarnessdOptions } from "./daemon-server.js";
import { readDaemonLock } from "./process-lock.js";
import { buildStamp, defaultPipePath, defaultProfileDir, lockFilePath, readyFilePath } from "./paths.js";
import { isProcessAlive } from "./ready-file.js";
import { installShutdownSignals } from "./signals.js";
import { startupTrace } from "./startup-trace.js";

/**
 * The reason this process is about to exit non-zero, kept so the final `process_exit_nonzero` line names it. A fatal exit
 * with no reason was impossible to tell apart from another (a second daemon refused, an uncaught error, a signal).
 */
let lastFatalReason: string | undefined;

/** The profile file naming the last fatal start reason ({ ts, pid, kind, message }); read by the plugin's launcher. */
export const LAST_FATAL_FILE = "harnessd-last-fatal.json";

/** Who holds the pipe and the lock, read from the profile: what a refused second daemon needs to say. */
export function describeHolders(profileDir: string): Record<string, unknown> {
  const holders: Record<string, unknown> = {};
  try {
    const ready = JSON.parse(fs.readFileSync(readyFilePath(profileDir), "utf8")) as { pid?: unknown; daemonVersion?: unknown; profile?: unknown };
    if (typeof ready.pid === "number") {
      holders.readyPid = ready.pid;
      holders.readyPidAlive = isProcessAlive(ready.pid);
    }
    if (typeof ready.daemonVersion === "string") holders.readyVersion = ready.daemonVersion;
    if (typeof ready.profile === "string") holders.readyProfile = ready.profile;
  } catch {
    // No ready file: nothing listening in this profile has announced itself.
  }
  const lock = readDaemonLock(lockFilePath(profileDir));
  if (lock) holders.lockPid = lock.pid;
  return holders;
}

/**
 * A daemon that failed to start (second instance, pipe or database lock held, bad profile) writes why to harnessd.jsonl
 * as one structured fatal line, with the daemon that holds the pipe when the profile can say. Best effort: never throws.
 */
export function recordStartupFailure(profileDir: string, error: unknown, env: NodeJS.ProcessEnv = process.env): void {
  const err = error instanceof Error ? error : new Error(typeof error === "string" ? error : "harnessd failed");
  lastFatalReason = `${err.name}: ${err.message}`;
  appendFatal(profileDir, "startup_failed", err, {
    code: (err as NodeJS.ErrnoException).code,
    profile: profileDir,
    pipe: defaultPipePath(env),
    daemonVersion: text(env.EF_HARNESS_DAEMON_VERSION, buildStamp()),
    ...describeHolders(profileDir),
  });
}

function appendFatal(profileDir: string, kind: string, err: Error, extra?: Record<string, unknown>): void {
  const memory = process.memoryUsage();
  const line = `${JSON.stringify({
    ts: Date.now(),
    level: "fatal",
    msg: kind,
    pid: process.pid,
    rss: memory.rss,
    heapUsed: memory.heapUsed,
    heapTotal: memory.heapTotal,
    uptime: process.uptime(),
    name: err.name,
    message: err.message,
    stack: err.stack,
    ...extra,
  })}\n`;
  try {
    const logs = path.join(profileDir, "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.appendFileSync(path.join(logs, "harnessd.jsonl"), line);
    fs.appendFileSync(path.join(logs, "harnessd-fatal.log"), line);
    if (kind !== "process_exit_nonzero") {
      // The plugin reads this one small file to show the real reason on its banner (and to retry a taken pipe).
      fs.writeFileSync(path.join(profileDir, LAST_FATAL_FILE), JSON.stringify({ ts: Date.now(), pid: process.pid, kind, code: (extra as { code?: unknown } | undefined)?.code, message: err.message }));
    }
  } catch {
    // A fatal record is best-effort when the profile directory cannot be written.
  }
}

/**
 * System tests only: EF_HARNESS_TEST_LOOPBACK_OPENAI=1 with EF_HARNESS_CHAT_BASE_URL points the daemon's chat at a local fake
 * OpenAI server with a throwaway key. Without both variables nothing changes.
 */
function loopbackModelGateway(env: NodeJS.ProcessEnv, profileDir: string): HarnessdOptions["modelGateway"] | undefined {
  if (env.EF_HARNESS_TEST_LOOPBACK_OPENAI !== "1") return undefined;
  const chatUrl = text(env.EF_HARNESS_CHAT_BASE_URL, "");
  if (chatUrl.length === 0) return undefined;
  return createModelGateway({
    telemetry: TelemetryDb.open({ filePath: path.join(profileDir, "telemetry-loopback.db") }),
    projectId: "m1",
    providerOverride: { provider: "openai", apiKey: "sk-test-loopback-0001", customBaseUrl: chatUrl },
  });
}

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): HarnessdOptions {
  const profileDir = defaultProfileDir(env);
  const loopback = loopbackModelGateway(env, profileDir);
  return {
    profileDir,
    pipePath: defaultPipePath(env, process.platform, (message) => appendWarning(profileDir, "pipe_path_normalised", message)),
    ...(loopback === undefined ? {} : { modelGateway: loopback }),
    daemonVersion: text(env.EF_HARNESS_DAEMON_VERSION, buildStamp()),
    // Unset, the tier is detected at startup (see sandbox.status). Setting it only overrides the simulated task's label.
    ...(env.EF_HARNESS_SANDBOX_TIER ? { sandboxTier: env.EF_HARNESS_SANDBOX_TIER } : {}),
    sandboxProbeTimeoutMs: numberEnv(env.EF_HARNESS_SANDBOX_PROBE_TIMEOUT_MS, DEFAULT_SANDBOX_PROBE_TIMEOUT_MS),
    idleMs: numberEnv(env.EF_HARNESS_IDLE_MS, 60_000),
    // Before the first window connects, a daemon waits 5 minutes (EF_HARNESS_INITIAL_IDLE_MS), not 60 s.
    initialIdleMs: numberEnv(env.EF_HARNESS_INITIAL_IDLE_MS, 300_000),
    handshakeMs: numberEnv(env.EF_HARNESS_HANDSHAKE_MS, 5_000),
    simTask: env.EF_HARNESS_SIM_TASK === "1",
    simStepMs: numberEnv(env.EF_HARNESS_SIM_STEP_MS, 50),
    diffNote: text(env.EF_HARNESS_DIFF_NOTE, "worker note: grouped print rows"),
    largeDiffBytes: numberEnv(env.EF_HARNESS_LARGE_DIFF_BYTES, 0),
    // EF_HARNESS_PROBE_ON_STARTUP=0 skips the sandbox worker probe (system-tier harness tests only).
    ...(env.EF_HARNESS_PROBE_ON_STARTUP === "0" ? { probeOnStartup: false } : {}),
    exitProcess: (code) => process.exit(code),
  };
}

/**
 * The output pipe of a program that never started (its folder path is too long for Windows) errors on its own, with no
 * listener. The failed start is already reported by the child itself, so this must not take the backend down.
 */
export function isFailedSpawnPipeError(error: unknown): boolean {
  const record = error as NodeJS.ErrnoException | null;
  return record?.code === "ENOTCONN" && record.syscall === "read";
}

/** Errors nobody handled in one minute before the backend gives up: more than that is not one bad task. */
export const REJECTION_LIMIT_PER_MINUTE = 10;

/**
 * Whether a background error that nobody handled must stop the backend (S5). One failed task must not stop every
 * running build: only damaged storage or a lost lock does, or a flood of errors. `recent` holds the times of the
 * last minute and is updated.
 */
export function rejectionStopsDaemon(message: string, recent: number[], nowMs: number): boolean {
  if (/SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|file is not a database|process lock|writer lock/i.test(message)) return true;
  while (recent.length > 0 && nowMs - recent[0]! > 60_000) recent.shift();
  recent.push(nowMs);
  return recent.length >= REJECTION_LIMIT_PER_MINUTE;
}

export function installHarnessdCrashHandlers(profileDir = defaultProfileDir()): void {
  const writeFatal = (kind: string, error: unknown, extra?: Record<string, unknown>): void => {
    const err = error instanceof Error ? error : new Error(typeof error === "string" ? error : "fatal");
    if (kind !== "process_exit_nonzero") lastFatalReason = `${kind}: ${err.message}`;
    appendFatal(profileDir, kind, err, extra);
  };
  process.on("uncaughtException", (err, origin) => {
    if (isFailedSpawnPipeError(err)) {
      appendWarning(profileDir, "spawn_pipe_error", err.message);
      return;
    }
    writeFatal("uncaughtException", err, { origin });
    process.exit(1);
  });
  const recent: number[] = [];
  process.on("unhandledRejection", (reason) => {
    const message = reason instanceof Error ? reason.message : String(reason);
    const error = reason instanceof Error ? reason : new Error(message);
    // A lost connection is expected and does not count.
    if (!/FrameTooLarge|EPIPE|ECONNRESET|ECONNREFUSED/.test(message) && rejectionStopsDaemon(message, recent, Date.now())) {
      writeFatal("unhandledRejection", error);
      process.exit(1);
    }
    appendWarning(profileDir, "unhandled_rejection", `${error.name}: ${error.message}\n${error.stack ?? ""}`);
  });
  process.on("exit", (code) => {
    if (code !== 0) writeFatal("process_exit_nonzero", new Error(`exit code ${code}`), lastFatalReason ? { reason: lastFatalReason } : undefined);
  });
}

export async function main(env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const profileDir = env.EF_HARNESS_PROFILE && env.EF_HARNESS_PROFILE.length > 0 ? env.EF_HARNESS_PROFILE : defaultProfileDir(env);
  installHarnessdCrashHandlers(profileDir);
  startupTrace(profileDir, "main: code loaded");
  // The same query boot-line.ts began; started here for a launch it does not recognise.
  void resolveOwnProcessStartTime();
  // The installed app carries Git, npm and pnpm in `harnessd/tools`, one folder above this bundle.
  useBundledTools(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
  const daemon = createHarnessDaemon(optionsFromEnv(env));
  installShutdownSignals(daemon);
  // Read before this start overwrites it (S3).
  const previous = unexpectedEnd(readAlive(profileDir));
  await daemon.start();
  writeBoot(profileDir, "listening");
  // Node writes the compiled code only when a process ends by itself, which a stopped backend on Windows never does.
  // A moment after listening, so the first request is not held up.
  setTimeout(() => module.flushCompileCache?.(), 1_000).unref();
  if (previous !== null) {
    appendWarning(profileDir, "session_ended_unexpectedly", previous);
    daemon.noticeUnexpectedEnd(previous);
  }
  const recordStop = startAliveRecord(profileDir, () => daemon.currentStep());
  process.on("exit", (code) => recordStop(code === 0 ? "planned stop" : `exit code ${String(code)}: ${lastFatalReason ?? "unknown"}`));
  scheduleVaultWarmStart(profileDir);
  scheduleDictationWarmStart(profileDir);
  startEventLoopMonitor(profileDir, { step: () => daemon.currentStep() });
}

/** How long after listening the dictation tokenizer is loaded, so the first dictation does not pay for it. */
export const DICTATION_WARM_DELAY_MS = 3_000;

/** Loads the Whisper tokenizer in the background (about 150 ms), after the start and its first requests. */
export function scheduleDictationWarmStart(profileDir: string, warm: () => unknown = warmWhisperBpe): void {
  setTimeout(() => {
    try {
      warm();
    } catch (error) {
      // The first dictation loads it again and reports the failure.
      appendWarning(profileDir, "dictation_warm_failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
    }
  }, DICTATION_WARM_DELAY_MS).unref();
}

/** A stall longer than this (max event-loop delay within one check window) is logged as `loop.stall`. */
export const LOOP_STALL_MS = 2_000;
/** How often the window is checked and reset. */
export const LOOP_CHECK_MS = 5_000;

export interface LoopHistogram {
  readonly max: number;
  percentile(percentile: number): number;
  reset(): void;
  enable(): boolean;
  disable(): boolean;
}

export interface EventLoopMonitorDeps {
  readonly createHistogram?: (() => LoopHistogram) | undefined;
  readonly setIntervalFn?: ((fn: () => void, ms: number) => { unref(): unknown }) | undefined;
  readonly clearIntervalFn?: ((timer: { unref(): unknown }) => void) | undefined;
  /** Receives the `loop.stall` message. Defaults to a warning line in harnessd.jsonl. */
  readonly log?: ((message: string) => void) | undefined;
  /** What the backend was doing, so a freeze can be traced to it (S7). */
  readonly step?: (() => string) | undefined;
}

/**
 * Measures how long the daemon's event loop is blocked. Every LOOP_CHECK_MS, if the worst delay in that window exceeds
 * LOOP_STALL_MS, one `loop.stall` line goes to harnessd.jsonl with the max and p99 in milliseconds. The window is then reset.
 * The timer is unref'd so it never keeps the process alive. Returns a stop function.
 */
export function startEventLoopMonitor(profileDir: string, deps: EventLoopMonitorDeps = {}): () => void {
  const histogram: LoopHistogram = deps.createHistogram ? deps.createHistogram() : monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();
  const log = deps.log ?? ((message: string) => appendWarning(profileDir, "loop.stall", message));
  const timer = (deps.setIntervalFn ?? ((fn: () => void, ms: number) => setInterval(fn, ms)))(() => {
    const maxMs = histogram.max / 1e6;
    if (maxMs > LOOP_STALL_MS) {
      const p99Ms = histogram.percentile(99) / 1e6;
      log(`max_ms=${maxMs.toFixed(0)} p99_ms=${p99Ms.toFixed(0)}${deps.step ? ` step=${deps.step()}` : ""}`);
    }
    histogram.reset();
  }, LOOP_CHECK_MS);
  timer.unref();
  return () => {
    (deps.clearIntervalFn ?? ((t: { unref(): unknown }) => clearInterval(t as unknown as NodeJS.Timeout)))(timer);
    histogram.disable();
  };
}

/**
 * Starts the DPAPI bridge in the background once the daemon listens, so the first saved-key read finds it running. Windows
 * only. A timer, not awaited, so it never delays listening. A failure is logged to harnessd.jsonl and never thrown.
 */
export function scheduleVaultWarmStart(profileDir: string, platform: NodeJS.Platform = process.platform): void {
  if (platform !== "win32") return;
  setTimeout(() => {
    vault.sharedDpapiMaterialStore(path.join(profileDir, "vault")).warm().catch((error: unknown) => {
      logWarmStartFailure(profileDir, error);
    });
  }, 0);
}

function logWarmStartFailure(profileDir: string, error: unknown): void {
  appendWarning(profileDir, "vault_bridge_warm_failed", error instanceof Error ? `${error.name}: ${error.message}` : String(error));
}

/** One warning line in harnessd.jsonl. Best effort: a line that cannot be written never fails the daemon. */
function appendWarning(profileDir: string, msg: string, message: string): void {
  try {
    const logs = path.join(profileDir, "logs");
    fs.mkdirSync(logs, { recursive: true });
    fs.appendFileSync(path.join(logs, "harnessd.jsonl"), `${JSON.stringify({ ts: Date.now(), level: "warn", msg, pid: process.pid, message })}\n`);
  } catch {
    // Best effort.
  }
}

function text(value: string | undefined, fallback: string): string {
  return value && value.length > 0 ? value : fallback;
}

function numberEnv(value: string | undefined, fallback: number): number {
  if (value === undefined || value.length === 0) return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function harnessdEntryPath(): string {
  return fileURLToPath(import.meta.url);
}

/** Every fatal start reason: logs/harnessd.jsonl (with the reason kept for the exit line), the profile-root log, then exit 1. */
export function reportMainFailure(error: unknown, env: NodeJS.ProcessEnv = process.env): void {
  const message = error instanceof Error ? error.message : "harnessd failed";
  const profile = env.EF_HARNESS_PROFILE && env.EF_HARNESS_PROFILE.length > 0 ? env.EF_HARNESS_PROFILE : defaultProfileDir(env);
  recordStartupFailure(profile, error, env);
  try {
    fs.mkdirSync(profile, { recursive: true });
    fs.appendFileSync(path.join(profile, "harnessd-fatal.log"), `${message}
`);
  } catch {
    // Best effort.
  }
  process.exitCode = 1;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entry.length > 0 && (entry === harnessdEntryPath() || /harnessd-main\.(ts|js)$/.test(entry))) {
  main().catch((error: unknown) => reportMainFailure(error));
}
