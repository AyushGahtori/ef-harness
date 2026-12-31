/**
 * The Reef's scene director (spec §6.1). Pure: it turns truth frames and a clock into render-ready snapshots, one
 * animation record per worker plus a global record for the Head and bottle. No Pixi, no DOM, no Date.now: the clock
 * and the RNG are injected, so every burst and timeline is reproducible in Node tests.
 *
 * Lag and bursts: a burst (many events in one frame) snaps each worker straight to its truth state with a poof and
 * skips the intermediate swims. Between frames, any worker whose truth has waited on a swim for MAX_SCENE_LAG_MS is
 * poofed to its latest state, so the scene is never more than MAX_SCENE_LAG_MS behind the truth.
 */
import type { ActionVerb, ContextKind, WorkerRole } from "@ef-harness/shared-contracts";
import type { Mood } from "../../mood/moodEngine.js";
import type { ConnectionState } from "../../store/swarmStore.js";
import type { GlowName } from "../atlas/catalog.js";
import { screenForVerb, type IconKey, type ScreenState } from "../atlas/props.js";
import {
  PRIORITY,
  actionBubbleText,
  bubbleHeight,
  bubbleWidth,
  clampText,
  iconForVerb,
  wrapLines,
  resolveBubbleLayout,
  type BubbleInput,
  type BubbleRect,
} from "../fx/bubbleLayout.js";
import { BoundedPool } from "../fx/pool.js";
import { POP_MS } from "../render/motion.js";
import { DEFAULT_LAYOUT, firstFreeBench, pickDock, type Point, type StageLayout } from "../layout/slots.js";
import {
  bobOffsetPx,
  orbArcPath,
  pointAtDistance,
  reversePath,
  routeBenchToDock,
  routeFromDoor,
  routeFromSide,
  sideDoor,
  travelTimeMs,
  type RoutedPath,
} from "../paths/bezier.js";
import { activeBeat, easeInOutSine, lerpClamped } from "../time/easing.js";
import {
  GLYPH_BOARD,
  GLYPH_BUDGET,
  GLYPH_DEPENDENCY,
  GLYPH_ERROR,
  GLYPH_PROGRESS,
  GLYPH_QUESTION,
  fillerIntervalMs,
  glyphForAction,
  glyphForContextKind,
  pickFiller,
  type GlyphSpec,
} from "./glyphs.js";
import {
  EPHEMERAL_BUBBLE_MS,
  HANDOFF_BEATS,
  HANDOFF_GIVE_UP_MS,
  HANDOFF_TOTAL_MS,
  REVERSE_BEATS,
  REVERSE_TOTAL_MS,
  type HandoffBeatId,
} from "./handoff.js";
import { createRng, type RandomSource } from "./random.js";
import { TokenWindow, tokenLoad } from "./tokenWindow.js";
import type { Cue, FrameInput, TruthScene, TruthWorker } from "./truth.js";
import { isBenchPhase, nextPhase, phaseForTruth, type PhaseEvent, type WorkerPhase } from "./workerPhase.js";

export const MAX_SCENE_LAG_MS = 3_000;
/** A frame gap longer than this means the tab was hidden: jump to the current truth, no catch-up replay. */
export const BIG_TICK_GAP_MS = 5_000;
export const WAVE_EXIT_MS = 800;
/** How long the one-shot moments play: the coordinator's stamp and bell, the ripple of light, the celebration. */
export const STAMP_MS = 1_200;
export const BELL_MS = 1_600;
export const RIPPLE_MS = 1_600;
export const CELEBRATE_MS = 4_000;
export const POOL_CAPS = { ambientBubbles: 30, glyphs: 12, confetti: 40, sparkles: 24, inks: 8, envelopes: 5, plankton: 16 } as const;
/** Plankton flecks drift up through the water: a new one every PLANKTON_EVERY_MS, each living PLANKTON_TTL_MS. */
const PLANKTON_EVERY_MS = 700;
const PLANKTON_TTL_MS = 6_000;

export interface BubbleRequest {
  readonly id: string;
  readonly text: string;
  readonly icon: IconKey | null;
  readonly alert: boolean;
  readonly ephemeral: boolean;
  readonly expiresAtMs: number | null;
}

/** A bubble as the renderer sees it: the stored request plus the per-frame pop age and the hover mini-card lines. */
export interface SceneBubble extends BubbleRequest {
  /** Milliseconds since the bubble popped in (spec §3.7 beat 1), or null when it is not popping. */
  readonly popAgeMs: number | null;
  /** Mini-card lines for a hovered worker (full text, task title, @handle), or null for a normal bubble. */
  readonly card: readonly string[] | null;
}

/** Mini-card lines: the full action text (up to two lines), the task title, and the @handle. Max four lines. */
const CARD_CHARS = 22;
export function miniCardLines(fullText: string, taskTitle: string, handle: string): string[] {
  const body = wrapLines(fullText, CARD_CHARS, 2);
  const title = wrapLines(`task: ${taskTitle}`, CARD_CHARS, 1);
  return [...body, ...title, `@${handle}`];
}

/** "got it" with a sparkle, shown when the hand-off is delivered and again when the envelope snaps (spec §3.7 beat 5). */
function gotItBubble(id: string, nowMs: number): BubbleRequest {
  return { id, text: "got it", icon: "sparkle", alert: false, ephemeral: true, expiresAtMs: nowMs + EPHEMERAL_BUBBLE_MS };
}

/** Red "!" bubble while a worker is in error. Persists until the status changes. */
function errorBubble(id: string): BubbleRequest {
  return { id, text: "error", icon: "bang", alert: true, ephemeral: false, expiresAtMs: null };
}

/** Green check bubble on done. Ephemeral: the action bubble returns after EPHEMERAL_BUBBLE_MS. */
function doneBubble(id: string, nowMs: number): BubbleRequest {
  return { id, text: "done", icon: "check", alert: false, ephemeral: true, expiresAtMs: nowMs + EPHEMERAL_BUBBLE_MS };
}

export interface ParticleSnapshot {
  readonly id: number;
  readonly kind: "bubble" | "glyph" | "confetti" | "sparkle" | "ink" | "plankton";
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly tone: string;
  readonly progress: number;
}

export interface EnvelopeSnapshot {
  readonly workerId: string;
  readonly x: number;
  readonly y: number;
  readonly stage: "orb" | "fold" | "carry" | "open" | "return";
  readonly contextKind: ContextKind | null;
}

export interface WorkerSnapshot {
  readonly id: string;
  readonly handle: string;
  readonly role: WorkerRole;
  readonly hueSlot: number;
  readonly phase: WorkerPhase;
  readonly x: number;
  readonly y: number;
  readonly targetX: number;
  readonly targetY: number;
  readonly benchIndex: number | null;
  readonly dockSlot: number | null;
  readonly standbyIndex: number | null;
  readonly screen: ScreenState;
  readonly dimmed: boolean;
  readonly sleepingZ: boolean;
  readonly waitingOn: string | null;
  /** The store's status and current verb, for the desk's sign. Absent in hand-made snapshots. */
  readonly status?: TruthWorker["status"];
  readonly verb?: ActionVerb | null;
  readonly handoffBeatId: HandoffBeatId | null;
  readonly handoffProgress: number;
  readonly poofCount: number;
  /** Milliseconds since the worker entered its current phase; drives the error wobble and the done bounce. */
  readonly phaseAgeMs: number;
}

/** One-shot moments, each started by a real event. An age is null when that moment is not playing. */
export interface SceneMoments {
  readonly stampAgeMs: number | null;
  readonly bellAgeMs: number | null;
  readonly rippleAgeMs: number | null;
  readonly rippleX: number;
  readonly rippleY: number;
  readonly celebrateAgeMs: number | null;
  /** The worker whose state changed last: the coordinator looks its way. */
  readonly lookAtId: string | null;
}

export interface SceneSnapshot {
  readonly moments?: SceneMoments;
  readonly workers: readonly WorkerSnapshot[];
  /** `nodding` during the hand-off nod beat; `happy` while a reverse (task done) flow runs. */
  readonly head: { readonly mood: Mood; readonly nodding: boolean; readonly happy: boolean };
  readonly bottle: {
    readonly fill: number;
    readonly targetFill: number;
    readonly glow: GlowName;
    readonly dipPx: 0 | 1;
    readonly openTasks: number;
    readonly questionsPending: number;
    /** Arc load from tokens used in the last TOKEN_WINDOW_MS (0 when idle). Drives the arc rate (spec §3.4). */
    readonly arcLoad: number;
  };
  readonly bubbles: readonly BubbleRect[];
  readonly bubbleRequests: readonly SceneBubble[];
  /** Plankton flecks drifting in the background, pooled (spec §3.1). */
  readonly plankton: readonly ParticleSnapshot[];
  readonly glyphs: readonly ParticleSnapshot[];
  readonly confetti: readonly ParticleSnapshot[];
  readonly sparkles: readonly ParticleSnapshot[];
  readonly inks: readonly ParticleSnapshot[];
  readonly ambientBubbles: readonly ParticleSnapshot[];
  readonly envelopes: readonly EnvelopeSnapshot[];
  readonly standbyCount: number;
  readonly connection: ConnectionState;
  /** Oldest un-materialised truth age in ms. Never above MAX_SCENE_LAG_MS after a tick. */
  readonly lagMs: number;
}

type QueuedWork =
  | { readonly kind: "handoff"; readonly contextKind: ContextKind }
  | { readonly kind: "request"; readonly topic: string }
  | { readonly kind: "report" };

interface WorkerActor {
  truth: TruthWorker;
  phase: WorkerPhase;
  benchIndex: number | null;
  dockSlot: number | null;
  standbyIndex: number | null;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  path: RoutedPath | null;
  pathStartMs: number;
  pathDurationMs: number;
  phaseStartMs: number;
  handoffStartMs: number | null;
  handoffContext: ContextKind | null;
  handoffDelivered: boolean;
  /** The last hand-off beat whose entry effect has fired, so each beat fires once. */
  lastBeatFired: HandoffBeatId | null;
  reverseStartMs: number | null;
  /** Where the reverse envelope leaves from (the dock the worker reported at). */
  reverseFrom: Point | null;
  bubble: BubbleRequest | null;
  queue: QueuedWork[];
  dirtySinceMs: number | null;
  poofCount: number;
  /** When the hand-off request bubble popped in (reached the dock), or null. */
  popStartMs: number | null;
}

interface PooledParticle extends ParticleSnapshot {
  readonly createdAtMs: number;
  readonly ttlMs: number;
}

interface PooledEnvelope extends EnvelopeSnapshot {
  readonly startMs: number;
  readonly ttlMs: number;
}

type Policy = "reject" | "evictOldest";

export class SceneDirector {
  private readonly rng: RandomSource;
  private readonly actors = new Map<string, WorkerActor>();
  private readonly globalQueue: Cue[] = [];
  private readonly glyphs = new BoundedPool<PooledParticle>(POOL_CAPS.glyphs);
  private readonly confetti = new BoundedPool<PooledParticle>(POOL_CAPS.confetti);
  private readonly sparkles = new BoundedPool<PooledParticle>(POOL_CAPS.sparkles);
  private readonly plankton = new BoundedPool<PooledParticle>(POOL_CAPS.plankton);
  private readonly tokens = new TokenWindow();
  private lastPlanktonMs = 0;
  private bubbleLayoutKey = "";
  private bubbleLayoutRects: readonly BubbleRect[] | null = null;
  private readonly inks = new BoundedPool<PooledParticle>(POOL_CAPS.inks);
  private readonly ambientBubbles = new BoundedPool<PooledParticle>(POOL_CAPS.ambientBubbles);
  private readonly envelopes = new BoundedPool<PooledEnvelope>(POOL_CAPS.envelopes);

  private truth: TruthScene | null = null;
  private hoveredId: string | null = null;
  private nowMs = 0;
  private stampAt = -Infinity;
  private bellAt = -Infinity;
  private rippleAt = -Infinity;
  private rippleFrom: Point = { x: 0, y: 0 };
  private celebrateAt = -Infinity;
  private lookAtId: string | null = null;
  private lastTickMs: number | null = null;
  private lastFillerMs = 0;
  private lastAmbientMs = 0;
  private bottleFill = 0;
  private fillFrom = 0;
  private fillStartMs = 0;
  private nextId = 1;
  private layout: StageLayout;

  constructor(options: { readonly random?: RandomSource; readonly layout?: StageLayout } = {}) {
    this.rng = options.random ?? createRng(1);
    this.layout = options.layout ?? DEFAULT_LAYOUT;
  }

  /** The stage changed shape: every worker sits down at its desk's new place, and trips in flight are dropped. */
  setLayout(layout: StageLayout): void {
    if (layout === this.layout) return;
    this.layout = layout;
    this.clearTransientFx();
    for (const [id, actor] of [...this.actors.entries()]) {
      if (actor.phase === "despawning" || actor.phase === "gone") {
        this.actors.delete(id);
        continue;
      }
      if (actor.phase === "standby") continue;
      actor.queue.length = 0;
      actor.dirtySinceMs = null;
      actor.path = null;
      actor.dockSlot = null;
      actor.handoffStartMs = null;
      actor.reverseStartMs = null;
      if (actor.benchIndex === null) continue;
      const seat = this.seatOf(actor.benchIndex);
      actor.x = actor.targetX = seat.x;
      actor.y = actor.targetY = seat.y;
      actor.phase = phaseForTruth(actor.truth.status);
    }
    this.promoteStandby(this.nowMs);
  }

  private bench(index: number): StageLayout["benches"][number] {
    return this.layout.benches[index]!;
  }

  private seatOf(index: number): Point {
    return this.bench(index).seat;
  }

  /** Where a queued worker waits: the bottom-left corner. It is not drawn; the coordinator's label counts it. */
  private door(): Point {
    return { x: 8, y: this.layout.height - 18 };
  }

  setHoveredWorker(workerId: string | null): void {
    this.hoveredId = workerId;
  }

  apply(frame: FrameInput, nowMs: number): void {
    this.nowMs = nowMs;
    this.lastTickMs ??= nowMs;
    this.truth = frame.truth;
    this.tokens.record(nowMs, frame.truth.tokens);

    if (frame.hydrate) {
      this.hydrate(frame.truth, nowMs);
      return;
    }

    if (frame.truth.fill !== this.bottleFill) {
      this.fillFrom = this.bottleFill;
      this.fillStartMs = nowMs;
    }

    const burst = frame.eventCount > 3 || frame.cues.length > 6;
    this.syncWorkers(frame.truth, nowMs, burst);

    if (burst) {
      this.globalQueue.length = 0;
      const newestAction = new Map<string, Extract<Cue, { kind: "action" }>>();
      for (const cue of frame.cues) {
        if (cue.kind === "action") newestAction.set(cue.workerId, cue);
        else this.emitCueFx(cue, nowMs);
      }
      for (const action of newestAction.values()) {
        const actor = this.actors.get(action.workerId);
        if (actor !== undefined) actor.bubble = this.makeActionBubble(action.workerId, action.verb, action.object);
      }
      for (const actor of this.actors.values()) {
        if (actor.phase !== "despawning" && actor.phase !== "gone" && actor.phase !== "standby") this.poofToTruth(actor, nowMs);
      }
      return;
    }

    for (const cue of frame.cues) {
      if (this.globalQueue.length >= 16) this.globalQueue.shift();
      this.globalQueue.push(cue);
      this.handleCue(cue, nowMs);
    }
    for (const actor of this.actors.values()) {
      if (actor.phase === "standby") continue;
      const stale = actor.dirtySinceMs !== null && nowMs - actor.dirtySinceMs >= MAX_SCENE_LAG_MS;
      if (actor.queue.length >= 2 || stale) this.poofToTruth(actor, nowMs);
    }
  }

  /** Direct trigger for a context request, for callers without a store cue. Store-driven requests arrive as `request` cues. */
  requestContext(workerId: string, topic: string, nowMs: number): void {
    const actor = this.actors.get(workerId);
    if (actor === undefined || actor.phase === "despawning" || actor.phase === "gone" || actor.phase === "standby") return;
    if (actor.phase === "requesting" || actor.phase === "swimToTable") return;
    this.startDockTrip(actor, { kind: "request", topic }, nowMs);
  }

  tick(nowMs: number): void {
    const prevTick = this.lastTickMs ?? nowMs;
    const dt = nowMs - prevTick;
    this.nowMs = nowMs;
    this.lastTickMs = nowMs;

    if (dt > BIG_TICK_GAP_MS) {
      this.jumpAfterGap(nowMs);
      return;
    }

    this.globalQueue.length = 0;
    const targetFill = this.truth?.fill ?? 0;
    this.bottleFill = lerpClamped(this.fillFrom, targetFill, (nowMs - this.fillStartMs) / 600);

    this.prunePools(nowMs);
    const hasContext = (this.truth?.fill ?? 0) > 0;
    if (nowMs - this.lastFillerMs >= fillerIntervalMs(hasContext)) {
      this.lastFillerMs = nowMs;
      const g = pickFiller(this.rng);
      this.spawnGlyph(g, nowMs);
    }
    if (nowMs - this.lastAmbientMs >= 450) {
      this.lastAmbientMs = nowMs;
      this.spawnParticle(this.ambientBubbles, "bubble", Math.round(24 + this.rng() * (this.layout.width - 48)), this.layout.height - 6, "o", "muted", nowMs, 4_000, "evictOldest");
    }
    if (nowMs - this.lastPlanktonMs >= PLANKTON_EVERY_MS) {
      this.lastPlanktonMs = nowMs;
      const x = Math.round(16 + this.rng() * (this.layout.width - 32));
      const y = Math.round(this.layout.height * (0.15 + this.rng() * 0.75));
      this.spawnParticle(this.plankton, "plankton", x, y, "", "muted", nowMs, PLANKTON_TTL_MS, "evictOldest");
    }

    for (const [id, actor] of [...this.actors.entries()]) {
      if (actor.bubble?.ephemeral && actor.bubble.expiresAtMs !== null && nowMs >= actor.bubble.expiresAtMs) {
        actor.bubble = actor.truth.actionVerb !== null ? this.makeActionBubble(actor.truth.id, actor.truth.actionVerb, actor.truth.actionObject ?? "") : null;
      }
      const stale = actor.dirtySinceMs !== null && nowMs - actor.dirtySinceMs >= MAX_SCENE_LAG_MS;
      if (stale && actor.phase !== "requesting") {
        this.poofToTruth(actor, nowMs);
        continue;
      }
      this.stepActor(actor, nowMs);
      if (actor.phase === "gone") {
        this.actors.delete(id);
        this.promoteStandby(nowMs);
      }
    }
    this.seatBusyStandby(nowMs);
  }

  /**
   * A run can have more workers than desks, and finished ones keep theirs until they are removed. A queued worker
   * with work in hand takes the desk of a finished one, so the desks always show what is happening now.
   */
  private seatBusyStandby(nowMs: number): void {
    const busy = (s: TruthWorker["status"]): boolean => s === "working" || s === "waiting" || s === "error";
    for (const waiting of this.actors.values()) {
      if (waiting.phase !== "standby" || !busy(waiting.truth.status)) continue;
      const rested = [...this.actors.values()].find(
        (a) => a.benchIndex !== null && (a.phase === "done" || a.phase === "sleeping") && (a.truth.status === "done" || a.truth.status === "sleeping"),
      );
      if (rested === undefined) return;
      const bench = rested.benchIndex!;
      const seat = this.seatOf(bench);
      rested.benchIndex = null;
      rested.phase = "standby";
      rested.standbyIndex = waiting.standbyIndex;
      rested.bubble = null;
      rested.queue.length = 0;
      waiting.standbyIndex = null;
      waiting.benchIndex = bench;
      waiting.phase = phaseForTruth(waiting.truth.status);
      waiting.phaseStartMs = nowMs;
      waiting.x = waiting.targetX = seat.x;
      waiting.y = waiting.targetY = seat.y;
      if (waiting.truth.actionVerb !== null) waiting.bubble = this.makeActionBubble(waiting.truth.id, waiting.truth.actionVerb, waiting.truth.actionObject ?? "");
    }
  }

  snapshot(): SceneSnapshot {
    const workers: WorkerSnapshot[] = [];
    let nodding = false;
    let happy = false;
    let dipPx: 0 | 1 = 0;
    let standbyCount = 0;
    let maxLag = 0;

    for (const actor of this.actors.values()) {
      if (actor.phase === "standby") standbyCount += 1;
      if (actor.reverseStartMs !== null) happy = true;
      if (actor.dirtySinceMs !== null) maxLag = Math.max(maxLag, this.nowMs - actor.dirtySinceMs);
      let handoffBeatId: HandoffBeatId | null = null;
      let handoffProgress = 0;
      if (actor.handoffStartMs !== null) {
        const beat = activeBeat(HANDOFF_BEATS, this.nowMs - actor.handoffStartMs);
        if (beat !== null) {
          handoffBeatId = beat.beat.id as HandoffBeatId;
          handoffProgress = beat.progress;
          if (handoffBeatId === "headNod") nodding = true;
          if (handoffBeatId === "bottleDip") dipPx = 1;
        }
      }
      const screen: ScreenState = actor.phase === "working" && actor.truth.actionVerb !== null ? screenForVerb(actor.truth.actionVerb) : "off";
      workers.push({
        id: actor.truth.id,
        handle: actor.truth.handle,
        role: actor.truth.role,
        hueSlot: actor.truth.hueSlot,
        phase: actor.phase,
        x: Math.round(actor.x),
        y: Math.round(actor.y),
        targetX: actor.targetX,
        targetY: actor.targetY,
        benchIndex: actor.benchIndex,
        dockSlot: actor.dockSlot,
        standbyIndex: actor.standbyIndex,
        screen,
        dimmed: actor.phase === "idle" || actor.phase === "sleeping",
        sleepingZ: actor.phase === "sleeping",
        waitingOn: actor.truth.waitingOn,
        status: actor.truth.status,
        verb: actor.truth.actionVerb,
        handoffBeatId,
        handoffProgress,
        poofCount: actor.poofCount,
        phaseAgeMs: Math.max(0, this.nowMs - actor.phaseStartMs),
      });
    }

    const { rects, requests } = this.layoutBubbles();
    return {
      workers,
      head: { mood: this.truth?.mood ?? "curious", nodding, happy },
      bottle: {
        fill: this.bottleFill,
        targetFill: this.truth?.fill ?? 0,
        glow: this.truth?.glow ?? "blue",
        dipPx,
        openTasks: this.truth?.openTasks ?? 0,
        questionsPending: this.truth?.questionsPending ?? 0,
        arcLoad: tokenLoad(this.tokens.deltaTokens(this.nowMs)),
      },
      moments: this.moments(),
      bubbles: rects,
      bubbleRequests: requests,
      glyphs: this.particlesView(this.glyphs, this.nowMs),
      confetti: this.particlesView(this.confetti, this.nowMs),
      sparkles: this.particlesView(this.sparkles, this.nowMs),
      inks: this.particlesView(this.inks, this.nowMs),
      ambientBubbles: this.particlesView(this.ambientBubbles, this.nowMs),
      plankton: this.particlesView(this.plankton, this.nowMs),
      envelopes: this.envelopes.values(),
      standbyCount,
      connection: this.truth?.connection ?? "paused",
      lagMs: Math.max(0, maxLag),
    };
  }

  private moments(): SceneMoments {
    const age = (at: number, length: number): number | null => (this.nowMs - at < length ? Math.max(0, this.nowMs - at) : null);
    return {
      stampAgeMs: age(this.stampAt, STAMP_MS),
      bellAgeMs: age(this.bellAt, BELL_MS),
      rippleAgeMs: age(this.rippleAt, RIPPLE_MS),
      rippleX: this.rippleFrom.x,
      rippleY: this.rippleFrom.y,
      celebrateAgeMs: age(this.celebrateAt, CELEBRATE_MS),
      lookAtId: this.lookAtId,
    };
  }

  private hydrate(truth: TruthScene, nowMs: number): void {
    this.actors.clear();
    this.globalQueue.length = 0;
    this.clearTransientFx();
    this.bottleFill = truth.fill;
    this.fillFrom = truth.fill;
    this.fillStartMs = nowMs;
    this.lastFillerMs = nowMs;
    this.lastAmbientMs = nowMs;

    const taken = new Set<number>();
    let standby = 0;
    for (const w of truth.workers) {
      const bench = firstFreeBench(taken);
      if (bench !== null) {
        taken.add(bench);
        const actor = this.makeActor(w, phaseForTruth(w.status), bench, null, this.seatOf(bench), nowMs);
        if (w.status === "error") actor.bubble = errorBubble(w.id);
        else if (w.actionVerb !== null) actor.bubble = this.makeActionBubble(w.id, w.actionVerb, w.actionObject ?? "");
        this.actors.set(w.id, actor);
      } else {
        this.actors.set(w.id, this.makeActor(w, "standby", null, standby, this.door(), nowMs));
        standby += 1;
      }
    }
  }

  private clearTransientFx(): void {
    this.glyphs.clear();
    this.confetti.clear();
    this.sparkles.clear();
    this.inks.clear();
    this.envelopes.clear();
    this.ambientBubbles.clear();
    this.plankton.clear();
    this.stampAt = this.bellAt = this.rippleAt = this.celebrateAt = -Infinity;
    this.lookAtId = null;
  }

  private syncWorkers(truth: TruthScene, nowMs: number, burst: boolean): void {
    const liveIds = new Set(truth.workers.map((w) => w.id));
    for (const actor of this.actors.values()) {
      if (!liveIds.has(actor.truth.id) && actor.phase !== "despawning" && actor.phase !== "gone") {
        this.removeActor(actor, nowMs);
      }
    }

    const taken = this.takenBenches();
    let standbyCount = [...this.actors.values()].filter((a) => a.phase === "standby").length;
    for (const w of truth.workers) {
      const existing = this.actors.get(w.id);
      if (existing === undefined) {
        const bench = firstFreeBench(taken);
        if (bench !== null) {
          taken.add(bench);
          const b = this.bench(bench);
          const phase = burst ? phaseForTruth(w.status) : nextPhase("gone", { type: "spawn", inRoom: true });
          const actor = this.makeActor(w, phase, bench, null, burst ? b.seat : sideDoor(b.side, b.seat, this.layout), nowMs);
          if (!burst) this.startPath(actor, routeFromSide(b.side, b.seat, this.layout), b.seat, nowMs, 0);
          this.actors.set(w.id, actor);
        } else {
          this.actors.set(w.id, this.makeActor(w, "standby", null, standbyCount, this.door(), nowMs));
          standbyCount += 1;
        }
        continue;
      }

      const statusChanged = existing.truth.status !== w.status;
      existing.truth = w;
      if (statusChanged) {
        this.applyStatusBubble(existing, nowMs);
        this.lookAtId = w.id;
      }
      if (statusChanged && !burst) {
        const event: PhaseEvent = { type: "truth", phase: w.status };
        const updated = nextPhase(existing.phase, event);
        if (updated !== existing.phase) {
          existing.phase = updated;
          existing.phaseStartMs = nowMs;
          existing.dirtySinceMs = null;
        } else if (!isBenchPhase(existing.phase)) {
          existing.dirtySinceMs ??= nowMs;
        }
      }
      if (w.status === "error" && statusChanged) this.spawnBurst(this.inks, "ink", existing.x, existing.y, 1, "alert", nowMs, 900);
    }
  }

  /** Status bubble: "!" on error, check on done. Leaving either status restores the action bubble. */
  private applyStatusBubble(actor: WorkerActor, nowMs: number): void {
    const status = actor.truth.status;
    if (status === "error") actor.bubble = errorBubble(actor.truth.id);
    else if (status === "done") actor.bubble = doneBubble(actor.truth.id, nowMs);
    else if (actor.bubble?.alert === true || actor.bubble?.icon === "check") {
      actor.bubble = actor.truth.actionVerb !== null ? this.makeActionBubble(actor.truth.id, actor.truth.actionVerb, actor.truth.actionObject ?? "") : null;
    }
  }

  private removeActor(actor: WorkerActor, nowMs: number): void {
    actor.dockSlot = null;
    actor.handoffStartMs = null;
    actor.reverseStartMs = null;
    actor.queue.length = 0;
    actor.dirtySinceMs = null;
    actor.phase = nextPhase(actor.phase, { type: "removed" });
    actor.phaseStartMs = nowMs;
    if (actor.phase === "despawning" && actor.benchIndex !== null) {
      const b = this.bench(actor.benchIndex);
      this.startPath(actor, reversePath(routeFromSide(b.side, b.seat, this.layout)), sideDoor(b.side, b.seat, this.layout), nowMs, WAVE_EXIT_MS);
    }
  }

  private handleCue(cue: Cue, nowMs: number): void {
    this.emitCueFx(cue, nowMs);
    if (cue.kind === "action") {
      const actor = this.actors.get(cue.workerId);
      if (actor === undefined) return;
      if (cue.verb === "Ask" && isBenchPhase(actor.phase)) this.startDockTrip(actor, { kind: "request", topic: cue.object }, nowMs);
      // Mid-request, the "need" bubble stays: an Ask action must not overwrite it.
      else if (actor.phase !== "swimToTable" && actor.phase !== "requesting") actor.bubble = this.makeActionBubble(cue.workerId, cue.verb, cue.object);
    } else if (cue.kind === "handoff") {
      const actor = this.actors.get(cue.workerId);
      if (actor === undefined || actor.phase === "standby" || actor.phase === "despawning" || actor.phase === "gone") return;
      if (actor.phase === "requesting") {
        actor.phase = nextPhase(actor.phase, { type: "delivered" });
        actor.handoffDelivered = true;
        actor.handoffContext = cue.contextKind;
        actor.handoffStartMs = nowMs;
        actor.phaseStartMs = nowMs;
        actor.bubble = gotItBubble(actor.truth.id, nowMs);
      } else if (actor.phase === "swimToTable") {
        actor.handoffDelivered = true;
        actor.handoffContext = cue.contextKind;
      } else {
        this.startDockTrip(actor, { kind: "handoff", contextKind: cue.contextKind }, nowMs);
      }
    } else if (cue.kind === "taskDone") {
      const actor = this.actors.get(cue.workerId);
      if (actor !== undefined && isBenchPhase(actor.phase)) this.startDockTrip(actor, { kind: "report" }, nowMs);
    } else if (cue.kind === "request") {
      const actor = this.actors.get(cue.workerId);
      // An Ask action may already have sent this worker to the dock. Do not send it twice.
      if (actor === undefined || actor.phase === "requesting" || actor.phase === "swimToTable") return;
      this.startDockTrip(actor, { kind: "request", topic: cue.topic }, nowMs);
    }
  }

  private emitCueFx(cue: Cue, nowMs: number): void {
    if (cue.kind === "board") this.spawnGlyph(GLYPH_BOARD, nowMs);
    else if (cue.kind === "budget") this.spawnGlyph(GLYPH_BUDGET, nowMs);
    else if (cue.kind === "phaseDone") {
      this.spawnGlyph(GLYPH_PROGRESS, nowMs);
      this.spawnBurst(this.confetti, "confetti", this.layout.head.x, this.layout.head.y, 12, "event", nowMs, 1_600);
      if (cue.phase === "build") this.celebrateAt = nowMs;
    } else if (cue.kind === "waiting") {
      this.spawnGlyph(GLYPH_DEPENDENCY, nowMs);
      this.lookAtId = cue.workerId;
      if (cue.on === "user") this.bellAt = nowMs;
    } else if (cue.kind === "question") {
      this.spawnGlyph(GLYPH_QUESTION, nowMs);
      this.bellAt = nowMs;
    } else if (cue.kind === "taskFailed") {
      this.spawnGlyph(GLYPH_ERROR, nowMs);
      const actor = this.actors.get(cue.workerId);
      if (actor !== undefined) this.spawnBurst(this.inks, "ink", actor.x, actor.y, 1, "alert", nowMs, 900);
    } else if (cue.kind === "taskDone") {
      this.spawnGlyph(GLYPH_PROGRESS, nowMs);
      const actor = this.actors.get(cue.workerId);
      // A finished task is merged work: the coordinator stamps it and a ripple of light leaves that desk.
      this.stampAt = this.rippleAt = nowMs;
      this.rippleFrom = actor === undefined ? this.layout.pad : { x: actor.x, y: actor.y };
      if (actor !== undefined) this.spawnBurst(this.confetti, "confetti", actor.x, actor.y, 6, "event", nowMs, 1_400);
    } else if (cue.kind === "action") {
      const g = glyphForAction(cue.verb, cue.object);
      if (g !== null) this.spawnGlyph(g, nowMs);
    } else if (cue.kind === "handoff") {
      for (let i = 0; i < 3; i += 1) this.spawnGlyph(glyphForContextKind(cue.contextKind), nowMs);
    }
  }

  private startDockTrip(actor: WorkerActor, work: QueuedWork, nowMs: number): void {
    if (actor.benchIndex === null) return;
    if (!isBenchPhase(actor.phase)) {
      actor.queue.push(work);
      actor.dirtySinceMs ??= nowMs;
      return;
    }
    const bench = this.bench(actor.benchIndex);
    const dock = pickDock(bench.side, this.takenDocks());
    if (dock === null) {
      actor.queue.push(work);
      actor.dirtySinceMs ??= nowMs;
      return;
    }
    actor.dockSlot = dock;
    const dockPt = this.layout.docks[dock]!;
    this.startPath(actor, routeBenchToDock(bench.seat, bench.side, bench.row, dockPt, this.layout), dockPt, nowMs, 0);
    actor.phase = nextPhase(actor.phase, { type: work.kind === "report" ? "report" : "requested" });
    actor.phaseStartMs = nowMs;
    actor.handoffDelivered = work.kind === "handoff";
    actor.handoffContext = work.kind === "handoff" ? work.contextKind : null;
    actor.lastBeatFired = null;
    // No dirty mark here: a swim to the dock is the scene showing the cue, not lagging behind it.
    if (work.kind === "request") {
      actor.bubble = { id: actor.truth.id, text: clampText(`need: ${work.topic}`), icon: "question", alert: false, ephemeral: false, expiresAtMs: null };
    }
  }

  private startPath(actor: WorkerActor, path: RoutedPath, target: Point, nowMs: number, delayMs: number): void {
    actor.path = path;
    actor.pathStartMs = nowMs + delayMs;
    actor.pathDurationMs = travelTimeMs(path.lengthPx);
    actor.targetX = target.x;
    actor.targetY = target.y;
  }

  private stepActor(actor: WorkerActor, nowMs: number): void {
    if (actor.path !== null && nowMs >= actor.pathStartMs) {
      const elapsed = nowMs - actor.pathStartMs;
      const d = actor.pathDurationMs <= 0 ? actor.path.lengthPx : easeInOutSine(elapsed / actor.pathDurationMs) * actor.path.lengthPx;
      const pt = pointAtDistance(actor.path, d);
      actor.x = pt.x;
      actor.y = pt.y + bobOffsetPx(elapsed);
      if (elapsed >= actor.pathDurationMs) {
        actor.path = null;
        actor.x = actor.targetX;
        actor.y = actor.targetY;
        this.onPathFinished(actor, nowMs);
      }
    }

    if (actor.phase === "requesting" && !actor.handoffDelivered && nowMs - actor.phaseStartMs >= HANDOFF_GIVE_UP_MS) {
      actor.phase = nextPhase(actor.phase, { type: "giveUp" });
      actor.phaseStartMs = nowMs;
      actor.bubble = { id: actor.truth.id, text: "...", icon: null, alert: false, ephemeral: true, expiresAtMs: nowMs + EPHEMERAL_BUBBLE_MS };
      this.launchReturnToBench(actor, nowMs);
    }

    if (actor.handoffStartMs !== null) this.stepHandoff(actor, nowMs);
    if (actor.reverseStartMs !== null) this.stepReverse(actor, nowMs);

    if (actor.phase === "done" && nowMs - actor.phaseStartMs >= EPHEMERAL_BUBBLE_MS) {
      actor.phase = nextPhase(actor.phase, { type: "celebrated" });
      actor.phaseStartMs = nowMs;
    }
  }

  /**
   * The 7-beat hand-off (spec §3.7). Beats with a per-frame position (orbArc) update the envelope every tick; beats with
   * an entry effect (padFold, envelopeSnap, returnLaunch) fire once, on the first tick they are active.
   */
  private stepHandoff(actor: WorkerActor, nowMs: number): void {
    const beatElapsed = nowMs - (actor.handoffStartMs ?? nowMs);
    if (beatElapsed >= HANDOFF_TOTAL_MS) {
      actor.handoffStartMs = null;
      actor.handoffContext = null;
      this.envelopes.removeWhere((e) => e.workerId === actor.truth.id);
      return;
    }
    const beat = activeBeat(HANDOFF_BEATS, beatElapsed);
    if (beat === null) return;
    const id = beat.beat.id;

    if (id === "orbArc") {
      const arc = orbArcPath(this.layout.bottleMouth, this.layout.pad);
      const orb = pointAtDistance(arc, beat.progress * arc.lengthPx);
      this.setEnvelope(actor, { x: Math.round(orb.x), y: Math.round(orb.y), stage: "orb" }, nowMs, 100);
    }
    if (id === actor.lastBeatFired) return;
    actor.lastBeatFired = id;

    if (id === "padFold") {
      this.setEnvelope(actor, { x: this.layout.pad.x, y: this.layout.pad.y, stage: "fold" }, nowMs, 220);
      this.spawnBurst(this.sparkles, "sparkle", this.layout.pad.x, this.layout.pad.y, 6, "event", nowMs, 450);
    } else if (id === "envelopeSnap") {
      this.setEnvelope(actor, { x: Math.round(actor.x), y: Math.round(actor.y) - 20, stage: "carry" }, nowMs, HANDOFF_TOTAL_MS);
      actor.bubble = gotItBubble(actor.truth.id, nowMs);
    } else if (id === "returnLaunch" && actor.phase === "receiving") {
      actor.phase = nextPhase(actor.phase, { type: "launched" });
      actor.phaseStartMs = nowMs;
      this.launchReturnToBench(actor, nowMs);
    }
  }

  /**
   * The reverse flow (spec §3.7, task done): the envelope leaves the worker's dock, arcs back into the bottle, and the
   * Head reads as happy while it does. The swim back to the bench runs on the path clock, not this one.
   */
  private stepReverse(actor: WorkerActor, nowMs: number): void {
    const start = actor.reverseStartMs;
    if (start === null) return;
    const elapsed = nowMs - start;
    if (elapsed >= REVERSE_TOTAL_MS) {
      actor.reverseStartMs = null;
      this.envelopes.removeWhere((e) => e.workerId === actor.truth.id);
      return;
    }
    const beat = activeBeat(REVERSE_BEATS, elapsed);
    if (beat?.beat.id === "arcIn" && actor.reverseFrom !== null) {
      const arc = orbArcPath(actor.reverseFrom, this.layout.bottleMouth);
      const pt = pointAtDistance(arc, beat.progress * arc.lengthPx);
      this.setEnvelope(actor, { x: Math.round(pt.x), y: Math.round(pt.y), stage: "return" }, nowMs, 100);
    }
  }

  private setEnvelope(actor: WorkerActor, at: { x: number; y: number; stage: PooledEnvelope["stage"] }, nowMs: number, ttlMs: number): void {
    const id = actor.truth.id;
    this.envelopes.removeWhere((e) => e.workerId === id);
    this.envelopes.add({ workerId: id, x: at.x, y: at.y, stage: at.stage, contextKind: actor.handoffContext, startMs: nowMs, ttlMs }, "reject");
  }

  private onPathFinished(actor: WorkerActor, nowMs: number): void {
    if (actor.phase === "arriving" || actor.phase === "swimToBench") {
      actor.phase = nextPhase(actor.phase, { type: "arrived" });
      actor.phase = nextPhase(actor.phase, { type: "truth", phase: actor.truth.status });
      actor.phaseStartMs = nowMs;
      actor.dirtySinceMs = null;
      const queued = actor.queue.shift();
      if (queued !== undefined) this.startDockTrip(actor, queued, nowMs);
    } else if (actor.phase === "swimToTable") {
      actor.phase = nextPhase(actor.phase, { type: "docked" });
      actor.phaseStartMs = nowMs;
      if (actor.handoffDelivered) {
        actor.phase = nextPhase(actor.phase, { type: "delivered" });
        actor.handoffStartMs = nowMs;
      } else {
        // The "need" bubble pops in as the worker reaches the dock (spec §3.7, beat 1).
        actor.popStartMs = nowMs;
      }
    } else if (actor.phase === "reporting") {
      actor.phase = nextPhase(actor.phase, { type: "docked" });
      actor.reverseStartMs = nowMs;
      actor.reverseFrom = { x: actor.x, y: actor.y };
      actor.phaseStartMs = nowMs;
      this.launchReturnToBench(actor, nowMs);
    } else if (actor.phase === "despawning") {
      actor.phase = nextPhase(actor.phase, { type: "despawned" });
      actor.benchIndex = null;
    }
  }

  private launchReturnToBench(actor: WorkerActor, nowMs: number): void {
    if (actor.benchIndex === null) return;
    const dockIdx = actor.dockSlot;
    actor.dockSlot = null;
    const bench = this.bench(actor.benchIndex);
    const from = dockIdx !== null ? this.layout.docks[dockIdx]! : { x: actor.x, y: actor.y };
    this.startPath(actor, reversePath(routeBenchToDock(bench.seat, bench.side, bench.row, from, this.layout)), bench.seat, nowMs, 0);
  }

  private poofToTruth(actor: WorkerActor, nowMs: number): void {
    actor.queue.length = 0;
    actor.dirtySinceMs = null;
    // A worker that is leaving stays on its way out. A poof must never pull it back to a bench (that would strand it).
    if (actor.phase === "despawning" || actor.phase === "gone" || actor.phase === "standby") return;
    actor.path = null;
    actor.dockSlot = null;
    actor.handoffStartMs = null;
    actor.reverseStartMs = null;
    actor.dirtySinceMs = null;
    actor.poofCount += 1;
    this.spawnBurst(this.inks, "ink", actor.x, actor.y, 1, "muted", nowMs, 600);
    if (actor.benchIndex !== null) {
      const seat = this.seatOf(actor.benchIndex);
      actor.x = seat.x;
      actor.y = seat.y;
      actor.targetX = seat.x;
      actor.targetY = seat.y;
      actor.phase = phaseForTruth(actor.truth.status);
    }
  }

  private jumpAfterGap(nowMs: number): void {
    this.globalQueue.length = 0;
    this.bottleFill = this.truth?.fill ?? 0;
    this.fillFrom = this.bottleFill;
    this.fillStartMs = nowMs;
    this.lastFillerMs = nowMs;
    this.lastAmbientMs = nowMs;
    this.clearTransientFx();
    for (const [id, actor] of [...this.actors.entries()]) {
      if (actor.phase === "despawning" || actor.phase === "gone") {
        this.actors.delete(id);
        continue;
      }
      if (actor.phase !== "standby") this.poofToTruth(actor, nowMs);
    }
    this.promoteStandby(nowMs);
  }

  private promoteStandby(nowMs: number): void {
    const taken = this.takenBenches();
    const waiting = [...this.actors.values()]
      .filter((a) => a.phase === "standby")
      .sort((a, b) => (a.standbyIndex ?? 0) - (b.standbyIndex ?? 0));
    for (const actor of waiting) {
      const bench = firstFreeBench(taken);
      if (bench === null) break;
      taken.add(bench);
      const b = this.bench(bench);
      actor.benchIndex = bench;
      actor.standbyIndex = null;
      actor.phase = nextPhase("standby", { type: "promote" });
      actor.phaseStartMs = nowMs;
      actor.x = this.door().x;
      actor.y = this.door().y;
      this.startPath(actor, routeFromDoor(this.door(), b.side, b.seat, this.layout), b.seat, nowMs, 0);
    }
  }

  private layoutBubbles(): { rects: readonly BubbleRect[]; requests: readonly SceneBubble[] } {
    const inputs: BubbleInput[] = [];
    const requests: SceneBubble[] = [];
    for (const actor of this.actors.values()) {
      if (actor.bubble === null || actor.phase === "standby" || actor.phase === "gone") continue;
      const focused = actor.truth.id === this.truth?.selectedWorkerId || actor.truth.id === this.hoveredId;
      const priority = focused
        ? PRIORITY.selected
        : actor.bubble.alert
          ? PRIORITY.alert
          : actor.phase === "waiting"
            ? PRIORITY.waiting
            : actor.phase === "done"
              ? PRIORITY.done
              : actor.phase === "working"
                ? PRIORITY.working
                : PRIORITY.idle;
      const bubble = actor.bubble;
      // A hovered worker's bubble becomes a mini-card: the full action text, the task title, and the @handle.
      const hovered = actor.truth.id === this.hoveredId;
      const fullText = actor.truth.actionVerb !== null ? `${actor.truth.actionVerb} ${actor.truth.actionObject ?? ""}`.trim() : bubble.text;
      const card = hovered ? miniCardLines(fullText, actor.truth.taskTitle, actor.truth.handle) : null;
      const width = card !== null ? Math.max(...card.map((line) => bubbleWidth(line, false))) : bubbleWidth(bubble.text, bubble.icon !== null);
      const popAge = actor.popStartMs !== null && this.nowMs - actor.popStartMs < POP_MS ? this.nowMs - actor.popStartMs : null;
      inputs.push({
        id: actor.truth.id,
        anchorX: actor.x,
        anchorY: actor.y - 16,
        width,
        height: bubbleHeight(card !== null ? card.length : 1),
        priority,
      });
      requests.push({ ...bubble, popAgeMs: popAge, card });
    }
    // The layout depends only on the inputs. Reuse it while they are unchanged, which is most ticks.
    const key = inputs.map((input) => `${input.id}|${input.anchorX}|${input.anchorY}|${input.width}|${input.height}|${input.priority}`).join(";");
    if (key !== this.bubbleLayoutKey || this.bubbleLayoutRects === null) {
      this.bubbleLayoutKey = key;
      this.bubbleLayoutRects = resolveBubbleLayout(inputs).rects;
    }
    return { rects: this.bubbleLayoutRects, requests };
  }

  private makeActor(truth: TruthWorker, phase: WorkerPhase, benchIndex: number | null, standbyIndex: number | null, pos: Point, nowMs: number): WorkerActor {
    return {
      truth,
      phase,
      benchIndex,
      dockSlot: null,
      standbyIndex,
      x: pos.x,
      y: pos.y,
      targetX: pos.x,
      targetY: pos.y,
      path: null,
      pathStartMs: nowMs,
      pathDurationMs: 0,
      phaseStartMs: nowMs,
      handoffStartMs: null,
      handoffContext: null,
      handoffDelivered: false,
      lastBeatFired: null,
      reverseStartMs: null,
      reverseFrom: null,
      bubble: null,
      queue: [],
      dirtySinceMs: null,
      poofCount: 0,
      popStartMs: null,
    };
  }

  private makeActionBubble(id: string, verb: ActionVerb, object: string): BubbleRequest {
    return { id, text: actionBubbleText(verb, object), icon: iconForVerb(verb), alert: false, ephemeral: false, expiresAtMs: null };
  }

  private spawnGlyph(spec: GlyphSpec, nowMs: number): void {
    this.spawnParticle(this.glyphs, "glyph", this.layout.bottleMouth.x + Math.round((this.rng() - 0.5) * 8), this.layout.bottleMouth.y - 2, spec.ch, spec.tone, nowMs, 2_200, "reject");
  }

  private spawnBurst(pool: BoundedPool<PooledParticle>, kind: PooledParticle["kind"], x: number, y: number, count: number, tone: string, nowMs: number, ttlMs: number): void {
    for (let i = 0; i < count; i += 1) {
      this.spawnParticle(pool, kind, x + Math.round((this.rng() - 0.5) * 12), y + Math.round((this.rng() - 0.5) * 8), "", tone, nowMs, ttlMs, "evictOldest");
    }
  }

  private spawnParticle(pool: BoundedPool<PooledParticle>, kind: PooledParticle["kind"], x: number, y: number, text: string, tone: string, nowMs: number, ttlMs: number, policy: Policy): void {
    pool.add({ id: this.nextId++, kind, x, y, text, tone, progress: 0, createdAtMs: nowMs, ttlMs }, policy);
  }

  private prunePools(nowMs: number): void {
    for (const pool of [this.glyphs, this.confetti, this.sparkles, this.inks, this.ambientBubbles, this.plankton]) {
      pool.removeWhere((p) => nowMs - p.createdAtMs >= p.ttlMs);
    }
    this.envelopes.removeWhere((e) => nowMs - e.startMs >= e.ttlMs);
  }

  /** Read-only view of a pool: each particle with its life progress (0 at spawn, 1 at expiry). */
  private particlesView(pool: BoundedPool<PooledParticle>, nowMs: number): ParticleSnapshot[] {
    return pool.values().map((p) => ({
      id: p.id,
      kind: p.kind,
      x: p.x,
      y: p.y,
      text: p.text,
      tone: p.tone,
      progress: Math.min(1, Math.max(0, (nowMs - p.createdAtMs) / p.ttlMs)),
    }));
  }

  private takenBenches(): Set<number> {
    const out = new Set<number>();
    for (const a of this.actors.values()) if (a.benchIndex !== null && a.phase !== "gone") out.add(a.benchIndex);
    return out;
  }

  private takenDocks(): Set<number> {
    const out = new Set<number>();
    for (const a of this.actors.values()) if (a.dockSlot !== null) out.add(a.dockSlot);
    return out;
  }
}
