/**
 * Who draws, and when (owner rule: efficiency first). Four paces:
 *  - ticker: the Pixi ticker runs. A busy slow scene draws every second tick (30 Hz); fast motion draws every tick.
 *  - timer: idle for QUIET_AFTER_MS (10 s) and nothing fast moving. The Pixi ticker stops, and one timer draws at QUIET_HZ.
 *  - frozen: idle for FREEZE_AFTER_MS (60 s; 10 s under reduced motion). Nothing draws, and there is no timer and no
 *    ticker. The last frame stays on the canvas.
 *  - stopped: hidden. Nothing draws, and there is no timer and no ticker.
 * A store event, a hover change, a resize or a return to the tab is a wake: back to the ticker at once, and the next
 * tick draws. Scene time (SceneClock) stands still while nothing draws, so the animations resume exactly where they
 * stopped instead of replaying the gap. The scheduler only drives its host, so each transition is tested with a fake host.
 */
import { ActivityClock, drawsThisTick, QUIET_AFTER_MS, TRIM_AFTER_MS } from "./frameCap.js";

/** The still-scene draw rate. */
export const QUIET_HZ = 15;
export const QUIET_INTERVAL_MS = 1000 / QUIET_HZ;
/** Idle time after which the scene freezes: nothing draws until the next wake. */
export const FREEZE_AFTER_MS = 60_000;
/** The freeze under reduced motion: no drift to show after the first ten seconds. */
export const REDUCED_FREEZE_AFTER_MS = 10_000;

export type Pace = "ticker" | "timer" | "frozen" | "stopped";

export interface PaceInput {
  readonly hidden: boolean;
  /** Time since the last store event, hover, resize or return to the tab. */
  readonly idleMs: number;
  readonly reducedMotion: boolean;
  readonly fast: boolean;
}

/** The pace a state calls for. Hidden stops; fast motion always gets the ticker; the idle time decides the rest. */
export function paceFor(input: PaceInput): Pace {
  if (input.hidden) return "stopped";
  if (input.fast) return "ticker";
  if (input.idleMs >= (input.reducedMotion ? REDUCED_FREEZE_AFTER_MS : FREEZE_AFTER_MS)) return "frozen";
  if (input.idleMs >= QUIET_AFTER_MS) return "timer";
  return "ticker";
}

/**
 * Scene time: the wall clock minus the time the scene spent paused. The animations read it, so a frozen or hidden scene
 * resumes exactly where it stopped, with no jump.
 */
export class SceneClock {
  private readonly wall: () => number;
  private offsetMs = 0;
  private pausedAt: number | null = null;

  constructor(wall: () => number) {
    this.wall = wall;
  }

  now(): number {
    return (this.pausedAt ?? this.wall()) - this.offsetMs;
  }

  get paused(): boolean {
    return this.pausedAt !== null;
  }

  pause(): void {
    if (this.pausedAt === null) this.pausedAt = this.wall();
  }

  resume(): void {
    if (this.pausedAt === null) return;
    this.offsetMs += this.wall() - this.pausedAt;
    this.pausedAt = null;
  }
}

/** What the scheduler drives. ReefCanvas implements it over the Pixi ticker, setInterval, and the renderer. */
export interface FrameHost {
  startTicker(): void;
  stopTicker(): void;
  startTimer(intervalMs: number, onTimer: () => void): void;
  stopTimer(): void;
  /** Draws one frame at scene time sceneMs. Returns true when something on the stage is moving fast. */
  draw(sceneMs: number): boolean;
  /** Gives back spare particle sprites after a long idle spell. */
  trim(): void;
  /** Whether reduced motion is on right now (it shortens the freeze). */
  reducedMotion(): boolean;
}

export class FrameScheduler {
  private readonly host: FrameHost;
  private readonly wall: () => number;
  private readonly activity: ActivityClock;
  private readonly scene: SceneClock;
  private pace: Pace | null = null;
  private running = false;
  private hidden: boolean;
  private fast = true;
  private redraw = true;
  private trimmed = false;
  private tickNo = 0;

  constructor(host: FrameHost, wall: () => number, hidden: boolean) {
    this.host = host;
    this.wall = wall;
    this.activity = new ActivityClock(wall());
    this.scene = new SceneClock(wall);
    this.hidden = hidden;
  }

  /** The pace the scheduler is in now, or null before start. For tests and diagnostics. */
  get currentPace(): Pace | null {
    return this.pace;
  }

  /** Scene time for the animations. It stands still while the scene is frozen or hidden. */
  sceneNow(): number {
    return this.scene.now();
  }

  /** Starts driving frames. Until then, wake and setHidden only record state: the host is not up yet. */
  start(): void {
    this.running = true;
    this.settle();
  }

  /** The Pixi ticker's callback. Runs only while the ticker is the pace. */
  tick(): void {
    if (this.pace !== "ticker") return;
    this.tickNo += 1;
    if (drawsThisTick(this.tickNo, this.fast, this.redraw)) this.render();
    this.settle();
  }

  /** The timer's callback. Runs only while the timer is the pace. Every call draws (15 Hz). */
  timerTick(): void {
    if (this.pace !== "timer") return;
    this.render();
    this.settle();
  }

  /** A store event, a hover change, a resize or a return to the tab: wakes the scene at once, and the next tick draws. */
  wake(): void {
    this.activity.touch(this.wall());
    this.redraw = true;
    this.trimmed = false;
    this.settle();
  }

  /** Hidden stops both drivers. Becoming visible is a wake, so the scene runs again from where it stopped. */
  setHidden(hidden: boolean): void {
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    if (hidden) this.settle();
    else this.wake();
  }

  /** Unmount: both drivers stop, and nothing runs until the scheduler is discarded. */
  stop(): void {
    this.running = false;
    // Never started: no driver was touched, so there is nothing to stop (the Pixi app may not be up yet).
    if (this.pace !== null) this.apply("stopped");
  }

  private render(): void {
    const wall = this.wall();
    this.redraw = false;
    if (!this.trimmed && this.activity.isIdleFor(wall, TRIM_AFTER_MS)) {
      this.host.trim();
      this.trimmed = true;
    }
    this.fast = this.host.draw(this.scene.now());
  }

  private settle(): void {
    if (!this.running) return;
    const idleMs = this.activity.idleMs(this.wall());
    this.apply(paceFor({ hidden: this.hidden, idleMs, reducedMotion: this.host.reducedMotion(), fast: this.fast }));
  }

  /** Stops what the new pace does not use, then starts what it does. Only one driver ever runs. */
  private apply(next: Pace): void {
    if (next === this.pace) return;
    if (next !== "ticker") this.host.stopTicker();
    if (next !== "timer") this.host.stopTimer();
    // Scene time stands still while nothing draws, so a frozen or hidden scene resumes where it stopped.
    if (next === "frozen" || next === "stopped") this.scene.pause();
    else this.scene.resume();
    if (next === "ticker") this.host.startTicker();
    if (next === "timer") this.host.startTimer(QUIET_INTERVAL_MS, () => this.timerTick());
    this.pace = next;
  }
}
