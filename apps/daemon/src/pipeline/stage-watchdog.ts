/**
 * Stage watchdog: a pipeline stage that makes no progress for `stallMs` fails visibly instead of waiting forever.
 *
 * "Progress" is any call to `touch()` (a model activity event, a stage checkpoint). The watchdog only rejects when the
 * stage has been silent for the whole window, so a long model call that keeps streaming is never cut short.
 * The stage's own promise is not cancelled: a late result is ignored by the caller, and the Retry starts a fresh run.
 */

export const DEFAULT_STAGE_STALL_MS = 10 * 60_000;

export class StageStalledError extends Error {
  readonly stage: string;
  readonly stalledMs: number;

  constructor(stage: string, stalledMs: number) {
    super(`${stageLabel(stage)} is taking longer than expected. Press Retry to run it again.`);
    this.name = "StageStalledError";
    this.stage = stage;
    this.stalledMs = stalledMs;
  }
}

/** The word the person reads for a stage id: "architecture" becomes "Architecture". */
export function stageLabel(stage: string): string {
  const spaced = stage.replace(/_/g, " ").trim();
  return spaced.length === 0 ? "Stage" : spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** What the watchdog reports while the stage is open. */
export interface StageTick {
  readonly stage: string;
  /** Time since `guard` was called. */
  readonly elapsedMs: number;
  /** Time since the last sign of progress. */
  readonly silentMs: number;
}

/** How often the stage reports that it is still running. */
export const DEFAULT_HEARTBEAT_MS = 5_000;

export interface StageWatchdogOptions {
  readonly stage: string;
  readonly stallMs: number;
  readonly now?: () => number;
  /** Called once when the stage is judged stalled, before the stall error is raised: stop the stage's own work here. */
  readonly onStall?: () => void;
  /** Silence after which `onSoft` fires once ("taking longer than usual"). Absent: no soft limit. */
  readonly softMs?: number;
  readonly onSoft?: (tick: StageTick) => void;
  /** Called every `heartbeatMs` while the stage is open, so a long call still shows a live timer. */
  readonly onHeartbeat?: (tick: StageTick) => void;
  readonly heartbeatMs?: number;
}

export class StageWatchdog {
  private lastProgressAt: number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private settled = false;
  private readonly now: () => number;
  private readonly stage: string;
  private readonly stallMs: number;
  private rejectStall: ((error: StageStalledError) => void) | null = null;
  private readonly onStall: (() => void) | undefined;
  private readonly unsubscribers: Array<() => void> = [];
  private readonly softMs: number | undefined;
  private readonly onSoft: ((tick: StageTick) => void) | undefined;
  private readonly onHeartbeat: ((tick: StageTick) => void) | undefined;
  private readonly heartbeatMs: number;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private startedAt: number;
  private softFired = false;

  constructor(options: StageWatchdogOptions) {
    this.stage = options.stage;
    this.stallMs = Math.max(1, Math.floor(options.stallMs));
    this.now = options.now ?? (() => Date.now());
    this.onStall = options.onStall;
    this.softMs = options.softMs === undefined ? undefined : Math.max(1, Math.floor(options.softMs));
    this.onSoft = options.onSoft;
    this.onHeartbeat = options.onHeartbeat;
    this.heartbeatMs = Math.max(1, Math.floor(options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS));
    this.lastProgressAt = this.now();
    this.startedAt = this.lastProgressAt;
  }

  /**
   * Counts a source of progress that lives outside the stage's own hooks (the model gateway's call events): `subscribe` gets
   * a listener that touches this watchdog and returns the unsubscribe function, which runs when the watchdog is done.
   */
  follow(subscribe: (listener: () => void) => () => void): void {
    this.unsubscribers.push(subscribe(() => this.touch()));
  }

  /** Records progress: the stage is alive, so the stall window starts again. */
  touch(): void {
    this.lastProgressAt = this.now();
    // Progress after a soft warning: the next quiet spell may warn again.
    this.softFired = false;
  }

  /**
   * Races `work` against the stall window. Resolves or rejects with the work's own outcome, or rejects with a
   * `StageStalledError` once the stage has been silent for `stallMs`.
   */
  guard<T>(work: Promise<T>): Promise<T> {
    const stalled = new Promise<never>((_resolve, reject) => {
      this.rejectStall = reject;
    });
    // The abandoned work may still settle later; its outcome must never surface as an unhandled rejection.
    work.catch(() => undefined);
    this.startedAt = this.now();
    this.schedule(this.stallMs);
    this.startHeartbeat();
    return Promise.race([work, stalled]).finally(() => this.dispose());
  }

  private schedule(delayMs: number): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.settled) return;
      const silentFor = this.now() - this.lastProgressAt;
      if (silentFor >= this.stallMs) {
        this.settled = true;
        try {
          this.onStall?.();
        } catch {
          // Stopping the abandoned work is best effort; the stall error still surfaces.
        }
        this.rejectStall?.(new StageStalledError(this.stage, silentFor));
        return;
      }
      this.schedule(this.stallMs - silentFor);
    }, delayMs);
    this.timer.unref?.();
  }

  private tick(): StageTick {
    const at = this.now();
    return { stage: this.stage, elapsedMs: Math.max(0, at - this.startedAt), silentMs: Math.max(0, at - this.lastProgressAt) };
  }

  private startHeartbeat(): void {
    if (this.onHeartbeat === undefined && this.onSoft === undefined) return;
    this.heartbeat = setInterval(() => {
      if (this.settled) return;
      const tick = this.tick();
      try {
        if (this.softMs !== undefined && !this.softFired && tick.silentMs >= this.softMs) {
          this.softFired = true;
          this.onSoft?.(tick);
        }
        this.onHeartbeat?.(tick);
      } catch {
        // A reporting failure must never change the stage's outcome.
      }
    }, this.heartbeatMs);
    this.heartbeat.unref?.();
  }

  private dispose(): void {
    this.settled = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    for (const stop of this.unsubscribers.splice(0)) stop();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
