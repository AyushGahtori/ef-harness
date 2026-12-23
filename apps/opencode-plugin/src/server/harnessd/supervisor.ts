import fs from "node:fs";
import type { BackendState, LaunchFailureCode } from "../../rpc.js";
import type { EfPluginConfig } from "../config.js";
import type { PluginLog } from "../log.js";
import { plainFailure } from "../reason-text.js";
import { withinMs } from "./bounded.js";
import { ProfileMismatchError } from "./profile-check.js";
import { liveDaemonPid, terminateHungDaemon } from "./spawn-guard.js";

/**
 * Supervises the one harnessd launch the plugin needs (P0.3.3): the real launch path (`ensureHarnessd`, then the
 * pipe attach) runs through `launch`, and this class decides when it runs, how often, and what the banner says.
 *
 * - One launch at a time per pipe. Launches in flight are shared across every folder's plugin instance in the
 *   sidecar, so a double-clicked Retry, or two windows, start only one.
 * - Automatic retries back off (2 s, 4 s, 8 s … capped at 30 s) and stop after `maxAutoAttempts`. While a daemon pid
 *   of the profile is still alive, they go on past the cap until `aliveRetryCeilingMs` has passed since the first
 *   failure, so a booting or wedged daemon ends in the banner, not in an endless loop. A missing node or harnessd
 *   entry never retries on its own: the install is broken and retrying cannot fix it.
 * - A manual `retry()` always starts a new attempt (unless one is in flight) and clears any scheduled one.
 */

const inflightByPipe = new Map<string, Promise<void>>();

export interface SupervisorPorts {
  /** Re-reads the plugin config, so a repaired install is found on the next manual Retry. */
  readonly resolve: () => EfPluginConfig;
  /** The real launch path: `ensureHarnessd` followed by the pipe attach. Rejects with the reason on failure. */
  readonly launch: (config: EfPluginConfig) => Promise<void>;
  readonly log: PluginLog;
  readonly now?: () => number;
  readonly onChange?: (state: BackendState) => void;
  /** Whether the pipe to harnessd is up now. A ready launch whose pipe dropped is launched again. */
  readonly isConnected: () => boolean;
  readonly maxAutoAttempts?: number;
  readonly baseBackoffMs?: number;
  readonly maxBackoffMs?: number;
  /**
   * Whether a harnessd matching this plugin is listening now. A failed or retrying supervisor asks it, at most once per
   * `probeIntervalMs`, before it refuses an RPC, so a daemon that came up after the failure is picked up without Retry.
   */
  readonly probe?: (config: EfPluginConfig) => Promise<boolean>;
  readonly probeIntervalMs?: number;
  /**
   * A whole launch attempt (retire, start, connect) must settle within this; past it the attempt fails and the banner
   * shows. Default: the boot and connect budgets of the config, plus a margin (attemptBudgetMs).
   */
  readonly attemptTimeoutMs?: number;
  /** Whether a daemon pid of this profile (daemon.lock or the ready file) is alive now. Default: read from the profile. */
  readonly daemonAlive?: (config: EfPluginConfig) => boolean;
  /** While a daemon pid is alive, automatic retries stop this long after the first failure. Default 10 minutes. */
  readonly aliveRetryCeilingMs?: number;
  /**
   * A backend whose pid is alive but whose pipe does not answer is WAITED for (state "retrying", reason "EF backend busy"),
   * never restarted, until this long has passed without an answer. Then its verified harnessd pid is terminated and a
   * fresh start follows. Default 120 s.
   */
  readonly hungKillMs?: number;
  /** Delay between checks while the backend is busy. Default 3 s. */
  readonly busyRetryMs?: number;
  /** Terminates the profile's hung harnessd pid(s). Default: terminateHungDaemon (checks each command line first). */
  readonly terminateHung?: (config: EfPluginConfig) => Promise<number[]>;
}

/** The time one launch attempt may take: the boot wait, the connect wait, and a margin for retiring a stale daemon. */
export function attemptBudgetMs(config: Pick<EfPluginConfig, "bootTimeoutMs" | "launchTimeoutMs">): number {
  return Math.max(120_000, (config.bootTimeoutMs ?? 90_000) + (config.launchTimeoutMs ?? 30_000) + 60_000);
}

export class BackendUnavailableError extends Error {
  constructor(readonly state: BackendState) {
    super(backendMessage(state));
    this.name = "BackendUnavailableError";
  }
}

export function backendMessage(state: BackendState): string {
  if (state.state === "failed") return `harnessd failed to start: ${state.reason ?? "unknown reason"}`;
  return `harnessd is starting again (attempt ${String(state.attempt)})`;
}

/** Node is the app's own copy in an installed app, so a missing one is a broken install, never something to install. */
function missingNode(nodePath: string): { code: LaunchFailureCode; reason: string } {
  return /[\\/]harnessd[\\/]node(\.exe)?$/i.test(nodePath)
    ? { code: "missing_entry", reason: `A file of EF Harness is missing (${nodePath}). Antivirus software often removes it: allow EF Harness in your antivirus before you reinstall.` }
    : { code: "missing_node", reason: `Node.js was not found at "${nodePath}". Install Node.js 24 or set EF_HARNESS_NODE.` };
}

/** What Windows says when antivirus or a company rule stops a program from starting. */
const BLOCKED = /contains a virus|potentially unwanted|blocked by (group policy|your (system )?administrator)|Access is denied/i;

/** Maps a launch error to a code the banner can explain. Pure, and driven by the messages `launch.ts` raises. */
export function classifyLaunchError(error: unknown, config: EfPluginConfig): { code: LaunchFailureCode; reason: string } {
  const message = error instanceof Error ? error.message : String(error);
  // The pipe answers for another profile: the message is the one fix. Not retried: the user runs `ef stop`, then `ef`.
  if (error instanceof ProfileMismatchError) return { code: "profile_mismatch", reason: message };
  if (config.daemonEntry === undefined) {
    return {
      code: "missing_entry",
      reason: "The EF backend (harnessd-main.js) is missing from this install. Antivirus software sometimes removes it: allow EF Harness in your antivirus, then reinstall.",
    };
  }
  if (/ENOENT/.test(message) && /node|spawn/i.test(message)) {
    return missingNode(config.nodePath);
  }
  if (BLOCKED.test(message)) {
    return { code: "spawn_failed", reason: `Antivirus or a Windows rule is blocking EF's backend. Allow EF Harness in your antivirus. (${message.split("\n")[0]!.slice(0, 160)})` };
  }
  if (/unauthorized/i.test(message)) {
    return { code: "unknown", reason: `The backend refused this window (unauthorized). Close this window and run ef from a normal (non-admin) PowerShell: the daemon rejects a client started as administrator.` };
  }
  // The backend refused data a newer EF wrote (global.db or EF's own records). Only an update helps.
  if (/(made|written) by a newer EF/i.test(message)) {
    return { code: "newer_data", reason: "This data was written by a newer EF. Nothing was changed. Update EF." };
  }
  if (/^harnessd failed to start:/i.test(message)) {
    const detail = message.slice(0, 300);
    return /already in use/i.test(message)
      ? { code: "port_busy", reason: `${detail}. An older EF backend still holds ${config.pipePath}; wait a few seconds and press Retry. Log: ${config.profileDir}/logs/harnessd.jsonl` }
      : { code: "spawn_failed", reason: `${plainFailure(detail)}. Log: ${config.profileDir}/logs/harnessd.jsonl` };
  }
  if (/did not accept this plugin.s session token/i.test(message)) {
    return {
      code: "port_busy",
      reason: `Another EF backend is holding ${config.pipePath} with a different profile than this window (${config.profileDir}). Close it, or start EF with the same EF_HARNESS_PROFILE, then press Retry. If this window was started from an administrator PowerShell, close it and run ef from a normal (non-admin) PowerShell: the daemon refuses an elevated client.`,
    };
  }
  if (/EADDRINUSE|EEXIST|address already in use|already in use|pipe.*busy/i.test(message)) {
    return { code: "port_busy", reason: `Another program is holding ${config.pipePath}. Close it, then press Retry.` };
  }
  if (/is not answering yet/i.test(message)) {
    return { code: "timeout", reason: `${message.slice(0, 200)}. Wait a moment and press Retry. Log: ${config.profileDir}/logs/harnessd.jsonl` };
  }
  if (/did not become ready|did not accept a connection/i.test(message)) {
    return { code: "timeout", reason: `The backend did not answer within ${String(Math.round(config.launchTimeoutMs / 1000))} s. Its log is in ${config.profileDir}.` };
  }
  if (/launcher timed out|launcher exited|spawn/i.test(message)) {
    return { code: "spawn_failed", reason: `The backend could not be started: ${message.slice(0, 200)}` };
  }
  return { code: "unknown", reason: plainFailure(message.slice(0, 200)) || "unknown error" };
}

const NON_RETRYABLE: ReadonlySet<LaunchFailureCode> = new Set(["missing_node", "missing_entry", "profile_mismatch", "newer_data"]);

/** Automatic retry waits after the 1st, 2nd, 3rd and 4th failure (plan 24, item 4). */
export const DEFAULT_RETRY_SCHEDULE_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000];

export class DaemonSupervisor {
  private current: BackendState;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly now: () => number;
  private readonly maxAutoAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  /** True when the caller set its own backoff: the doubling rule then applies instead of the default schedule. */
  private readonly explicitBackoff: boolean;
  private readonly probeIntervalMs: number;
  private readonly attemptTimeoutMs: number | undefined;
  private readonly daemonAlive: (config: EfPluginConfig) => boolean;
  private readonly aliveRetryCeilingMs: number;
  /** When the current run of failures began (the first failure since the last ready launch). */
  private windowStartedAt: number | undefined;
  private nextProbeAt = 0;
  private recovering: Promise<boolean> | undefined;
  /** When the backend first stopped answering while its pid was alive (the busy wait). Reset by a ready launch. */
  private busySince: number | undefined;
  private readonly hungKillMs: number;
  private readonly busyRetryMs: number;
  private disposed = false;

  constructor(private readonly ports: SupervisorPorts) {
    this.hungKillMs = ports.hungKillMs ?? 120_000;
    this.busyRetryMs = ports.busyRetryMs ?? 3_000;
    this.now = ports.now ?? (() => Date.now());
    // Five automatic tries, then the banner's Retry button (plan 24, item 4). Without an explicit backoff, the waits are
    // 1 s, 2 s, 5 s, 10 s (DEFAULT_RETRY_SCHEDULE_MS); an explicit base or cap keeps the doubling rule.
    this.maxAutoAttempts = ports.maxAutoAttempts ?? 5;
    this.explicitBackoff = ports.baseBackoffMs !== undefined || ports.maxBackoffMs !== undefined;
    this.baseBackoffMs = ports.baseBackoffMs ?? 1_000;
    this.maxBackoffMs = ports.maxBackoffMs ?? 10_000;
    this.probeIntervalMs = ports.probeIntervalMs ?? 2_000;
    this.attemptTimeoutMs = ports.attemptTimeoutMs;
    this.daemonAlive = ports.daemonAlive ?? ((config) => liveDaemonPid(config.profileDir) !== null);
    this.aliveRetryCeilingMs = ports.aliveRetryCeilingMs ?? 600_000;
    this.current = {
      state: "idle",
      attempt: 0,
      maxAutoAttempts: this.maxAutoAttempts,
      reason: null,
      code: null,
      nextRetryAt: null,
      autoRetry: true,
    };
  }

  get snapshot(): BackendState {
    return this.current;
  }

  /** Called from the gate: starts the first launch, joins one in flight, and refuses to spawn while waiting or failed. */
  async ensureReady(): Promise<void> {
    if (this.disposed) throw new BackendUnavailableError(this.current);
    if (this.current.state === "ready" && this.ports.isConnected()) return;
    const config = this.ports.resolve();
    const running = inflightByPipe.get(config.pipePath);
    if (running) return running;
    if (this.current.state === "failed" || this.current.state === "retrying") {
      // A daemon that came up after the failure is attached by a launch, not by the banner's Retry.
      // Callers that arrive during the same probe share one launch: the first to resume starts it, the rest join it.
      if (await this.listeningNow(config)) return inflightByPipe.get(config.pipePath) ?? this.run(config);
      throw new BackendUnavailableError(this.current);
    }
    return this.run(config);
  }

  /**
   * Whether a matching harnessd answers now. Probes at most once per `probeIntervalMs`; callers that arrive during a
   * probe share it, and callers inside the interval get false without a probe.
   */
  private listeningNow(config: EfPluginConfig): Promise<boolean> {
    const probe = this.ports.probe;
    if (!probe) return Promise.resolve(false);
    if (this.recovering) return this.recovering;
    if (this.now() < this.nextProbeAt) return Promise.resolve(false);
    this.nextProbeAt = this.now() + this.probeIntervalMs;
    const pending = probe(config)
      .catch(() => false)
      .then((up) => {
        if (up) this.ports.log("supervisor.recovered", { pipe: config.pipePath });
        return up;
      })
      .finally(() => {
        this.recovering = undefined;
      });
    this.recovering = pending;
    return pending;
  }

  /**
   * User-turn startup guardrail: waits patiently while EF Harness is starting, retrying, or recovering from a
   * transient startup race so an early chat message ("hi", etc.) starts the backend and is delivered instead of
   * failing immediately. Permanent install/profile errors (`missing_node`, `missing_entry`, `profile_mismatch`)
   * still fail fast.
   */
  async waitUntilReady(
    timeoutMs?: number,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ): Promise<void> {
    if (this.current.state === "ready" && this.ports.isConnected()) return;
    const config = this.ports.resolve();
    const budget = timeoutMs ?? Math.max(config.bootTimeoutMs ?? 90_000, 60_000);
    const deadline = this.now() + budget;
    let triggeredRecovery = false;

    while (true) {
      if (this.current.state === "ready" && this.ports.isConnected()) return;
      try {
        await this.ensureReady();
        if (this.ports.isConnected() || this.current.state === "ready") return;
        // Joined a peer tab's in-flight launch on the same pipe: now connect this tab's own client.
        if (this.now() >= deadline) throw new BackendUnavailableError(this.current);
        continue;
      } catch (error) {
        if (!(error instanceof BackendUnavailableError)) throw error;
        const code = this.current.code;
        if (code !== null && NON_RETRYABLE.has(code)) throw error;
        if (this.now() >= deadline) throw error;

        if (this.current.state === "failed") {
          if (triggeredRecovery) throw error;
          triggeredRecovery = true;
          this.ports.log("supervisor.turn_recovery", { attempt: this.current.attempt, code });
          const next = await this.retry();
          if (next.state === "ready" && this.ports.isConnected()) return;
          if (next.code !== null && NON_RETRYABLE.has(next.code)) throw new BackendUnavailableError(next);
          if (next.state === "failed" && !next.autoRetry) throw new BackendUnavailableError(next);
          continue;
        }

        // State is "starting" or "retrying" (backoff / busy wait): wait briefly and check again.
        const remaining = deadline - this.now();
        if (remaining <= 0) throw error;
        const nextWait =
          this.current.nextRetryAt !== null
            ? Math.max(50, Math.min(500, this.current.nextRetryAt - this.now()))
            : 250;
        await sleep(Math.min(remaining, nextWait));
      }
    }
  }

  /** The banner's Retry: a new attempt now, or the launch already in flight. Resolves with the state after it settles. */
  async retry(): Promise<BackendState> {
    if (this.disposed) return this.current;
    const config = this.ports.resolve();
    const running = inflightByPipe.get(config.pipePath);
    if (running) {
      await running.catch(() => undefined);
      return this.current;
    }
    this.clearTimer();
    await this.run(config).catch(() => undefined);
    return this.current;
  }

  /** Stops a scheduled automatic attempt and prevents any in-flight attempt from rescheduling or emitting after cleanup. */
  dispose(): void {
    this.disposed = true;
    this.clearTimer();
  }

  private run(config: EfPluginConfig): Promise<void> {
    if (this.disposed) return Promise.reject(new BackendUnavailableError(this.current));
    const pipe = config.pipePath;
    this.clearTimer();
    const preflight = this.preflight(config);
    if (preflight) {
      this.fail(preflight.code, preflight.reason, false);
      return Promise.reject(new BackendUnavailableError(this.current));
    }
    const attempt = this.current.attempt + 1;
    this.set({ state: attempt === 1 ? "starting" : "retrying", attempt, reason: null, code: null, nextRetryAt: null, autoRetry: true });
    this.ports.log("supervisor.attempt", { attempt, pipe });
    const promise = (async () => {
      const budgetMs = this.attemptTimeoutMs ?? attemptBudgetMs(config);
      try {
        // Always asynchronous, so `promise` below is assigned before the finally can run, even if launch throws at once.
        await withinMs(
          Promise.resolve().then(() => this.ports.launch(config)),
          budgetMs,
          `harnessd did not become ready: the launch did not finish within ${budgetMs} ms`,
        );
        if (this.disposed) return;
        this.failures = 0;
        this.windowStartedAt = undefined;
        this.busySince = undefined;
        this.set({ state: "ready", attempt: this.current.attempt, reason: null, code: null, nextRetryAt: null, autoRetry: true });
        this.ports.log("supervisor.ready", { attempt: this.current.attempt });
      } catch (error) {
        if (this.disposed) return;
        const failure = classifyLaunchError(error, config);
        if (this.isBusy(failure, config)) {
          // Busy, not dead: waited for (never respawned) until hungKillMs without an answer, then terminated.
          if (!(await this.busyOrHung(config))) throw new BackendUnavailableError(this.current);
        }
        if (this.disposed) return;
        if (this.failures === 0) this.windowStartedAt = this.now();
        this.failures += 1;
        const autoRetry = !NON_RETRYABLE.has(failure.code) && this.mayRetry(config);
        this.fail(failure.code, failure.reason, autoRetry);
        this.ports.log("supervisor.failed", { attempt: this.current.attempt, code: failure.code, reason: failure.reason, autoRetry });
        if (autoRetry) this.schedule();
        throw new BackendUnavailableError(this.current);
      } finally {
        // Only one launch per pipe is ever in flight (run() joins any existing one), so this entry is ours.
        inflightByPipe.delete(pipe);
      }
    })();
    inflightByPipe.set(pipe, promise);
    return promise;
  }

  /**
   * A pipe held by a daemon that does not answer (the "is not answering yet" case, or the session-token case) while this
   * profile's own daemon pid is alive: the backend is busy, not gone. A boot that merely ran out of time is not busy.
   */
  private isBusy(failure: { code: LaunchFailureCode; reason: string }, config: EfPluginConfig): boolean {
    const holdsPipe = failure.code === "port_busy" || (failure.code === "timeout" && /not answering/i.test(failure.reason));
    return holdsPipe && this.daemonAlive(config);
  }

  /**
   * Records one busy check. Returns false while the backend may still answer (the state becomes "retrying" with a busy
   * reason, and a check is scheduled; nothing is counted as a failure). Returns true once it has been silent for hungKillMs:
   * its verified harnessd pid is terminated and the caller falls through to a fresh start.
   */
  private async busyOrHung(config: EfPluginConfig): Promise<boolean> {
    this.busySince ??= this.now();
    const silentMs = this.now() - this.busySince;
    if (silentMs >= this.hungKillMs) {
      this.busySince = undefined;
      this.ports.log("supervisor.hung", { silentMs, pipe: config.pipePath });
      const pids = await (this.ports.terminateHung ?? ((c: EfPluginConfig) => terminateHungDaemon(c.profileDir, { log: this.ports.log })))(config).catch(
        (error: unknown) => {
          this.ports.log("supervisor.terminate_failed", { error: String(error) });
          return [] as number[];
        },
      );
      this.ports.log("supervisor.terminated", { pids });
      return true;
    }
    const pid = liveDaemonPid(config.profileDir);
    const waitedS = Math.round(silentMs / 1000);
    const reason = `EF backend busy: its process${pid !== null ? ` (pid ${String(pid)})` : ""} holds ${config.pipePath} but is not answering (${String(waitedS)} s). Waiting; it is restarted after ${String(Math.round(this.hungKillMs / 1000))} s without an answer. Log: ${config.profileDir}/logs/harnessd.jsonl`;
    this.set({ state: "retrying", attempt: this.current.attempt, reason, code: "port_busy", nextRetryAt: this.now() + this.busyRetryMs, autoRetry: true });
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.run(this.ports.resolve()).catch(() => undefined);
    }, this.busyRetryMs);
    this.timer.unref?.();
    this.ports.log("supervisor.busy", { attempt: this.current.attempt, silentMs, pid });
    return false;
  }

  private preflight(config: EfPluginConfig): { code: LaunchFailureCode; reason: string } | null {
    if (config.daemonEntry === undefined) {
      return classifyLaunchError(new Error("harnessd-main.js was not found"), config);
    }
    if (config.nodePath !== "node" && !fs.existsSync(config.nodePath)) {
      return missingNode(config.nodePath);
    }
    return null;
  }

  /**
   * Under the cap, always. Past it, only while a daemon pid of this profile is alive and the ceiling has not passed since
   * the first failure: a booting daemon gets its time, a wedged one still ends in the banner.
   */
  private mayRetry(config: EfPluginConfig): boolean {
    if (this.failures < this.maxAutoAttempts) return true;
    const since = this.windowStartedAt ?? this.now();
    return this.now() - since < this.aliveRetryCeilingMs && this.daemonAlive(config);
  }

  private fail(code: LaunchFailureCode, reason: string, autoRetry: boolean): void {
    this.set({
      state: "failed",
      attempt: this.current.attempt,
      reason,
      code,
      nextRetryAt: null,
      autoRetry,
    });
  }

  private schedule(): void {
    if (this.disposed) return;
    const delay = this.explicitBackoff
      ? Math.min(this.maxBackoffMs, this.baseBackoffMs * 2 ** Math.max(0, this.failures - 1))
      : (DEFAULT_RETRY_SCHEDULE_MS[Math.min(DEFAULT_RETRY_SCHEDULE_MS.length, Math.max(1, this.failures)) - 1] ?? 10_000);
    this.set({
      state: "retrying",
      attempt: this.current.attempt,
      reason: this.current.reason,
      code: this.current.code,
      nextRetryAt: this.now() + delay,
      autoRetry: true,
    });
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.run(this.ports.resolve()).catch(() => undefined);
    }, delay);
    this.timer.unref?.();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private set(next: Omit<BackendState, "maxAutoAttempts">): void {
    if (this.disposed) return;
    this.current = { ...next, maxAutoAttempts: this.maxAutoAttempts };
    this.ports.onChange?.(this.current);
  }
}
