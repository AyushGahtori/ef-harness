/**
 * Turns a SceneSnapshot into Pixi display objects (spec §3.1 to §3.8). Layers are drawn back to front in the spec's
 * order. Every particle and envelope lives in a fixed sprite pool sized to the director's caps, so the number of display
 * objects is constant once built: a long run cannot grow the scene graph. Worker and bubble views are created when a
 * worker appears and destroyed when it leaves.
 *
 * The canvas draws the art only. All words are normal text in a DOM overlay (overlay/labelLayer.ts).
 *
 * Pixi is used here only for display objects and textures. The module imports pixi.js, so it is exercised under Node
 * (the texture and sprite classes work headless); the GPU-bound canvas is in ReefCanvas.ts and is tested as skipped.
 */
import { Container, Sprite, Texture } from "pixi.js";
import { ATLAS } from "../atlas/catalog.js";
import { CONFETTI_COLORS, DESK_FRONT_PX, DESK_PX, KELP_H, MAX_PAPER_SHEETS, PAD_FRAMES, SCREEN_FRAMES, WATER_HEIGHT, WATER_WAVE_FRAMES, type SignName } from "../atlas/props.js";
import { sceneryRaster } from "../atlas/scenery.js";
import { rasterToTexture } from "../atlas/textures.js";
import { POSE_FRAMES, ROLE_ACCESSORY_KEYS, type WorkerPose } from "../atlas/octling.js";
import { DEFAULT_LAYOUT, MAX_ROOM_WORKERS, type StageLayout } from "../layout/slots.js";
import { deskStateFor, type DeskState } from "../overlay/deskState.js";
import type { ParticleSnapshot, SceneSnapshot, WorkerSnapshot } from "../director/SceneDirector.js";
import { POOL_CAPS } from "../director/SceneDirector.js";
import { createRng, type RandomSource } from "../director/random.js";
import { C, HUE_SLOTS, hueRamp } from "../palette.js";

import type { Mood } from "../../mood/moodEngine.js";
import { Effects } from "./effects.js";
import type { RenderTextures } from "./renderTextures.js";
import { BlinkClock, arcIntervalMs, breathFrame, popScale, teleportFade } from "./motion.js";
import { SpritePool } from "./spritePool.js";

export const FACE_FADE_MS = 120;
export const ARC_LENGTH_MS = 260;
/** Fixed seed for the blink schedule when the caller does not inject one. Tests inject their own. */
const BLINK_SEED = 0x5eed;
/** Sweat drop position, relative to the worker's top-left (spec §3.5). */
const SWEAT_X = 25;
const SWEAT_Y = 6;
const PARTICLE_TONE: Readonly<Record<string, number>> = { event: C.foam, muted: C.water, alert: C.red };
const SWIM_FRAME_MS = 120;
const POSE_FRAME_MS = 260;
const SCREEN_FRAME_MS = 200;
/** Error wobble: three full swings over the first WOBBLE_MS of the error phase (spec §6.1). */
export const WOBBLE_MS = 900;
const WOBBLE_PX = 2;
/** Done bounce: two hops over the first BOUNCE_MS of the done phase, before the octling sleeps. */
export const BOUNCE_MS = 600;
const BOUNCE_PX = 4;
/** Empty desks fade back so the busy ones stand out. */
export const EMPTY_DESK_ALPHA = 0.28;
/** How long a desk's lamp takes to come on or go out. */
const LAMP_MS = 260;
const LINK_DOTS = 200;
const DASH_DOTS = 160;

export interface SceneRenderOptions {
  readonly nowMs: number;
  readonly reducedMotion: boolean;
  readonly hoveredId: string | null;
  readonly selectedId: string | null;
}

interface WorkerView {
  readonly root: Container;
  readonly body: Sprite;
  readonly accessory: Sprite;
  readonly label: Sprite;
  readonly sweat: Sprite;
}

interface DeskView {
  readonly glow: Sprite;
  readonly back: Sprite;
  readonly front: Sprite;
  readonly sign: Sprite;
}

/**
 * Pixel nudge for a worker's error wobble and done bounce. Both play only in their first moments and hold still under
 * reduced motion. Returns +0, never -0, so the offsets compare cleanly.
 */
export function motionOffset(worker: WorkerSnapshot, reducedMotion: boolean): { readonly dx: number; readonly dy: number } {
  if (reducedMotion) return { dx: 0, dy: 0 };
  if (worker.phase === "error" && worker.phaseAgeMs < WOBBLE_MS) {
    const dx = Math.round(WOBBLE_PX * Math.sin((2 * Math.PI * 3 * worker.phaseAgeMs) / WOBBLE_MS));
    return { dx: dx || 0, dy: 0 };
  }
  if (worker.phase === "done" && worker.phaseAgeMs < BOUNCE_MS) {
    const lift = Math.round(BOUNCE_PX * Math.abs(Math.sin((Math.PI * worker.phaseAgeMs) / (BOUNCE_MS / 2))));
    return { dx: 0, dy: lift === 0 ? 0 : -lift };
  }
  return { dx: 0, dy: 0 };
}

/** Pose for a phase: the octling's animation while it is at a bench, swimming, waving, or celebrating. */
export function poseForWorker(worker: WorkerSnapshot): WorkerPose {
  switch (worker.phase) {
    case "working":
      return "work";
    case "done":
      return "happy";
    case "error":
      return "error";
    case "sleeping":
      return "sleep";
    case "requesting":
    case "receiving":
    case "despawning":
      return "wave";
    case "swimToTable":
    case "swimToBench":
    case "arriving":
    case "reporting":
      return "swim";
    default:
      return "idle";
  }
}

/** Head mood the sprite should show. A lost daemon reads as sleepy; the nod and happy states override the truth. */
export function headFace(snap: SceneSnapshot): { readonly mood: Mood; readonly blink: boolean } {
  if (snap.connection !== "live") return { mood: "sleepy", blink: false };
  if (snap.head.happy) return { mood: "joyful", blink: false };
  if (snap.head.nodding) return { mood: "focused", blink: false };
  return { mood: snap.head.mood, blink: false };
}

function hide(sprites: readonly Sprite[]): void {
  for (const sprite of sprites) sprite.visible = false;
}

export class SceneRenderer {
  readonly root = new Container();
  private readonly layers = {
    scenery: new Container(),
    desks: new Container(),
    links: new Container(),
    bottle: new Container(),
    head: new Container(),
    table: new Container(),
    workers: new Container(),
    fronts: new Container(),
    particles: new Container(),
    overlay: new Container(),
  };
  private readonly kelp: Sprite[] = [];
  private readonly scenery = new Sprite();
  private sceneryKey = "";
  private layout: StageLayout = DEFAULT_LAYOUT;
  private readonly bottleBack = new Sprite();
  private readonly water = new Sprite();
  private readonly bottleFront = new Sprite();
  private readonly glow = new Sprite();
  private readonly arc = new Sprite();
  private readonly faceNow = new Sprite();
  private readonly faceBefore = new Sprite();
  private readonly headBody = new Sprite();
  private readonly table = new Sprite();
  private readonly pad = new Sprite();
  private readonly paper = new Sprite();
  private readonly bell = new Sprite();
  private readonly desks: DeskView[] = [];
  private readonly workerViews = new Map<string, WorkerView>();
  private readonly glyphs: SpritePool;
  private readonly confetti: SpritePool;
  private readonly sparkles: SpritePool;
  private readonly inks: SpritePool;
  private readonly ambient: SpritePool;
  private readonly particlePools: readonly SpritePool[];
  private readonly disconnect = new Sprite();
  private readonly ring: Sprite[] = [];
  private readonly dashes: Sprite[] = [];
  private readonly links: Sprite[] = [];
  private readonly effects: Effects;
  private readonly lamps: number[] = [];
  private lastDeskMs = 0;
  private overlayKey = "";
  private linkKey = "";
  private lastMood: Mood | null = null;
  private faceChangedAtMs = -Infinity;
  private previousMood: Mood | null = null;
  private lastNowMs = 0;
  private readonly blink: BlinkClock;
  private readonly plankton: SpritePool;
  /** Reduced motion: each worker's last drawn position and when it jumped there, for the teleport fade. */
  private readonly teleports = new Map<string, { x: number; y: number; sinceMs: number }>();

  constructor(private readonly textures: RenderTextures, random: RandomSource = createRng(BLINK_SEED)) {
    this.blink = new BlinkClock(random);
    for (const layer of Object.values(this.layers)) this.root.addChild(layer);
    const { scenery, desks, bottle, head, table, links, fronts, particles, overlay } = this.layers;
    const { atlas } = textures;
    this.effects = new Effects(textures);
    this.root.addChildAt(this.effects.back, this.root.getChildIndex(desks));
    this.root.addChildAt(this.effects.front, this.root.getChildIndex(overlay));

    scenery.addChild(this.scenery);
    for (let layer = 0; layer < 4; layer += 1) {
      const sprite = new Sprite(atlas.get(ATLAS.kelp(layer % 3, 0)));
      sprite.alpha = 0.45;
      this.kelp.push(sprite);
      scenery.addChild(sprite);
    }

    this.bottleBack.texture = atlas.get(ATLAS.bottleBack());
    this.glow.alpha = 0.5;
    this.arc.visible = false;
    bottle.addChild(this.glow, this.bottleBack, this.water, this.arc, this.bottleFront);
    this.bottleFront.texture = atlas.get(ATLAS.bottleFront());

    this.headBody.texture = atlas.get(ATLAS.head());
    this.faceBefore.visible = false;
    head.addChild(this.headBody, this.faceBefore, this.faceNow);

    this.table.texture = atlas.get(ATLAS.table());
    table.addChild(this.table, this.paper, this.bell, this.pad);
    this.paper.visible = false;
    const dots = (parent: Container, into: Sprite[], count: number): void => {
      for (let i = 0; i < count; i += 1) {
        const sprite = new Sprite(atlas.get(ATLAS.fx("dot", C.gold)));
        sprite.visible = false;
        into.push(sprite);
        parent.addChild(sprite);
      }
    };
    dots(links, this.links, LINK_DOTS);
    dots(links, this.dashes, DASH_DOTS);

    for (let i = 0; i < MAX_ROOM_WORKERS; i += 1) {
      const view: DeskView = { glow: new Sprite(), back: new Sprite(), front: new Sprite(atlas.get(ATLAS.deskFront())), sign: new Sprite() };
      view.glow.alpha = 0.3;
      view.glow.visible = false;
      view.sign.visible = false;
      this.desks.push(view);
      desks.addChild(view.glow, view.back);
      fronts.addChild(view.front, view.sign);
    }

    this.glyphs = new SpritePool(particles, POOL_CAPS.glyphs);
    this.confetti = new SpritePool(particles, POOL_CAPS.confetti);
    this.sparkles = new SpritePool(particles, POOL_CAPS.sparkles);
    this.inks = new SpritePool(particles, POOL_CAPS.inks);
    this.ambient = new SpritePool(particles, POOL_CAPS.ambientBubbles);
    this.plankton = new SpritePool(particles, POOL_CAPS.plankton);
    this.particlePools = [this.glyphs, this.confetti, this.sparkles, this.inks, this.ambient, this.plankton];

    this.disconnect.visible = false;
    overlay.addChild(this.disconnect);
    dots(overlay, this.ring, 8);
    this.place();
  }

  /** The stage changed shape: move the fixed furniture and redraw the floor at the new size. */
  setLayout(layout: StageLayout): void {
    this.layout = layout;
    this.overlayKey = "";
    this.linkKey = "";
    hide(this.ring);
    hide(this.dashes);
    hide(this.links);
    this.place();
  }

  private place(): void {
    const { layout } = this;
    const key = `${String(layout.width)}x${String(layout.height)}`;
    if (key !== this.sceneryKey) {
      const old = this.scenery.texture;
      this.scenery.texture = rasterToTexture(sceneryRaster(layout.width, layout.height), `scenery:${key}`);
      if (this.sceneryKey !== "") old.destroy(true);
      this.sceneryKey = key;
    }
    this.effects.setLayout(layout);
    this.headBody.position.set(layout.headRect.x, layout.headRect.y);
    this.faceNow.position.set(layout.headRect.x, layout.headRect.y);
    this.faceBefore.position.set(layout.headRect.x, layout.headRect.y);
    this.bottleBack.position.set(layout.bottle.x, layout.bottle.y);
    this.bottleFront.position.set(layout.bottle.x, layout.bottle.y);
    this.table.position.set(layout.table.x, layout.table.y);
    this.desks.forEach((view, index) => {
      const bench = layout.benches[index];
      if (bench === undefined) return;
      // Right-hand desks are mirrored, so every monitor stands on the side toward the coordinator.
      const flip = bench.side === "right" ? -1 : 1;
      const x = bench.seat.x - DESK_PX.seatX * flip;
      const y = bench.seat.y - DESK_PX.seatY;
      view.back.scale.x = flip;
      view.front.scale.x = flip;
      view.back.position.set(x, y);
      view.front.position.set(x, y + DESK_FRONT_PX.top);
      view.sign.position.set(flip === 1 ? x + 37 : x - 50, y - 3);
      view.glow.position.set(bench.seat.x - 26, bench.seat.y - 20);
    });
  }

  /** Every display object under the root, for leak checks in tests. Bounded: pools are fixed, views are capped by workers. */
  get nodeCount(): number {
    return this.countNodes(this.root);
  }

  get workerNodeCount(): number {
    return this.workerViews.size;
  }

  /** The mood the Head's face layer shows, and the mood it is cross-fading from (null when none). For tests. */
  get headMoods(): { readonly shown: Mood | null; readonly fadingFrom: Mood | null } {
    return { shown: this.lastMood, fadingFrom: this.previousMood };
  }

  /** Alpha of a worker's view, or null when that worker has no view. For tests. */
  workerAlpha(id: string): number | null {
    return this.workerViews.get(id)?.root.alpha ?? null;
  }

  update(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    this.lastNowMs = opts.nowMs;
    this.updateScenery(opts.nowMs, opts.reducedMotion);
    this.effects.ambient(opts.nowMs, opts.reducedMotion);
    this.updateBottle(snap, opts);
    this.updateHead(snap, opts);
    this.updateTable(snap, opts);
    this.updateDesks(snap, opts);
    this.updateWorkers(snap, opts);
    this.effects.update(snap, opts.nowMs, opts.reducedMotion);
    this.updateParticles(snap, opts);
    this.updateLinks(snap);
    this.updateOverlay(snap, opts);
  }

  destroy(): void {
    for (const view of this.workerViews.values()) view.root.destroy({ children: true });
    this.workerViews.clear();
    this.scenery.texture.destroy(true);
    this.effects.destroy();
    this.root.destroy({ children: true });
  }

  private countNodes(node: Container): number {
    let count = 1;
    for (const child of node.children) {
      if (child instanceof Container) count += this.countNodes(child);
      else count += 1;
    }
    return count;
  }

  private updateScenery(nowMs: number, reducedMotion: boolean): void {
    // Slow sway: one step every 450 ms.
    const frame = reducedMotion ? 0 : Math.floor(nowMs / 450) % 4;
    const { width, height } = this.layout;
    const xs = [-6, 10, width - 30, width - 16];
    this.kelp.forEach((sprite, i) => {
      sprite.texture = this.textures.atlas.get(ATLAS.kelp(i % 3, frame));
      sprite.position.set(xs[i] ?? 0, height - KELP_H + (i % 2) * 14);
    });
  }

  private updateBottle(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const { atlas } = this.textures;
    const { bottle } = this.layout;
    this.glow.texture = atlas.get(ATLAS.glow(snap.bottle.glow));
    this.glow.position.set(bottle.x + Math.floor((bottle.w - this.glow.texture.width) / 2), bottle.y + Math.floor((bottle.h - this.glow.texture.height) / 2));

    const wave = opts.reducedMotion ? 0 : Math.floor(opts.nowMs / 250) % WATER_WAVE_FRAMES;
    const level = Math.round(snap.bottle.fill * WATER_HEIGHT);
    const crop = this.textures.bottomCrop(`water|${String(wave)}`, atlas.get(ATLAS.water(wave)), level);
    this.water.visible = crop !== null;
    if (crop !== null) {
      this.water.texture = crop;
      this.water.position.set(bottle.x + 2, bottle.y + bottle.h - 3 - level);
    }
    this.bottleFront.position.set(bottle.x, bottle.y + snap.bottle.dipPx);

    // The arc rate follows the token load (spec §3.4). No load means no arc.
    const period = arcIntervalMs(snap.bottle.arcLoad);
    const arcOn = period !== null && opts.nowMs % period < ARC_LENGTH_MS;
    this.arc.visible = arcOn;
    if (arcOn) {
      const arcFrame = opts.reducedMotion ? 0 : Math.floor(opts.nowMs / 90) % 3;
      this.arc.texture = atlas.get(ATLAS.arc(arcFrame, snap.bottle.glow));
      this.arc.position.set(bottle.x + 4, bottle.y + 8);
    }
  }

  private updateHead(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const { atlas } = this.textures;
    const target = headFace(snap);
    const closed = this.blink.isClosed(opts.nowMs);
    const blink = !snap.head.nodding && closed;
    this.headBody.texture = atlas.get(ATLAS.head(breathFrame(opts.nowMs, opts.reducedMotion)));
    if (target.mood !== this.lastMood) {
      this.previousMood = this.lastMood;
      this.lastMood = target.mood;
      this.faceChangedAtMs = opts.nowMs;
    }
    const fading = this.previousMood !== null && opts.nowMs - this.faceChangedAtMs < FACE_FADE_MS && !opts.reducedMotion;
    this.faceNow.texture = atlas.get(ATLAS.face(target.mood, blink));
    this.faceNow.alpha = fading ? 0.5 : 1;
    // The coordinator's face turns a pixel or two toward whoever changed last.
    const seen = opts.reducedMotion ? undefined : snap.workers.find((w) => w.id === snap.moments?.lookAtId && w.benchIndex !== null);
    const { headRect, head } = this.layout;
    const dx = seen === undefined ? 0 : Math.sign(seen.x - head.x) * 2;
    const dy = seen === undefined ? 0 : Math.sign(seen.y - head.y);
    this.faceNow.position.set(headRect.x + dx, headRect.y + dy);
    this.faceBefore.position.set(headRect.x + dx, headRect.y + dy);
    this.faceBefore.visible = fading;
    if (fading && this.previousMood !== null) {
      this.faceBefore.texture = atlas.get(ATLAS.face(this.previousMood, false));
      this.faceBefore.alpha = 0.5;
    }
  }

  private updateTable(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const { atlas } = this.textures;
    const { table, pad } = this.layout;
    this.pad.texture = atlas.get(ATLAS.pad(opts.reducedMotion ? 0 : Math.floor(opts.nowMs / 400) % PAD_FRAMES));
    this.pad.position.set(pad.x - Math.floor(this.pad.texture.width / 2), pad.y - Math.floor(this.pad.texture.height / 2));

    const sheets = Math.min(MAX_PAPER_SHEETS, snap.bottle.openTasks);
    const paperTex = atlas.get(ATLAS.paper());
    const crop = this.textures.bottomCrop("paper", paperTex, sheets === 0 ? 0 : sheets + 1);
    this.paper.visible = crop !== null;
    if (crop !== null) {
      this.paper.texture = crop;
      this.paper.position.set(table.x + 12, table.y + 7 - crop.height);
    }

    // The bell rings when something first needs the owner, and again every few seconds while it still does.
    const pending = snap.bottle.questionsPending > 0;
    const ringing = !opts.reducedMotion && ((snap.moments?.bellAgeMs ?? null) !== null || (pending && opts.nowMs % 4_000 < 700));
    const swing = ringing && Math.floor(opts.nowMs / 90) % 2 === 0;
    this.bell.texture = atlas.get(ATLAS.bell(ringing ? swing : pending));
    this.bell.position.set(table.x + table.w - 20 + (ringing ? (swing ? 1 : -1) : 0), table.y - 2 - (swing ? 1 : 0));
  }

  private updateDesks(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const { atlas } = this.textures;
    const frame = opts.reducedMotion ? 0 : Math.floor(opts.nowMs / SCREEN_FRAME_MS) % SCREEN_FRAMES;
    const occupant = new Map<number, WorkerSnapshot>();
    for (const worker of snap.workers) {
      if (worker.benchIndex !== null && worker.phase !== "standby" && worker.phase !== "gone") occupant.set(worker.benchIndex, worker);
    }
    const dt = Math.max(0, opts.nowMs - this.lastDeskMs);
    this.lastDeskMs = opts.nowMs;
    this.desks.forEach((view, index) => {
      const worker = occupant.get(index);
      // The lamp comes on as a worker settles and goes out as it leaves. A desk first seen is already as it is.
      const target = worker === undefined || worker.phase === "despawning" ? 0 : worker.phase === "arriving" ? 0.3 : 1;
      const before = this.lamps[index];
      const lamp = before === undefined || opts.reducedMotion ? target : before + Math.sign(target - before) * Math.min(Math.abs(target - before), dt / LAMP_MS);
      this.lamps[index] = lamp;
      const state: DeskState =
        worker === undefined ? "empty" : deskStateFor({ status: worker.status ?? worker.phase, verb: worker.verb ?? null, waitingOn: worker.waitingOn });
      const lit = state === "working" || state === "checking";
      const screen = lit ? (worker?.screen === "off" || worker?.screen === undefined ? (state === "checking" ? "testTube" : "gear") : worker.screen) : "off";
      view.back.texture = atlas.get(ATLAS.bench(worker?.hueSlot ?? index % HUE_SLOTS, screen, frame));
      view.back.alpha = EMPTY_DESK_ALPHA + (1 - EMPTY_DESK_ALPHA) * lamp;
      view.front.alpha = view.back.alpha;
      view.glow.alpha = 0.3 * lamp;
      const spot = state === "working" || state === "checking" || state === "waiting" || state === "done" ? state : state === "blocked" || state === "failed" ? "blocked" : null;
      view.glow.visible = spot !== null;
      if (spot !== null) view.glow.texture = atlas.get(ATLAS.deskGlow(spot));
      const leaving = worker?.phase === "despawning";
      const sign: SignName | null = !leaving && (state === "waiting" || state === "blocked" || state === "failed" || state === "done" || state === "checking") ? state : null;
      view.sign.visible = sign !== null;
      if (sign === null) return;
      view.sign.texture = atlas.get(ATLAS.sign(sign));
      const bench = this.layout.benches[index];
      if (bench === undefined) return;
      const flip = bench.side === "right" ? -1 : 1;
      const x = bench.seat.x - DESK_PX.seatX * flip;
      let sx = flip === 1 ? x + 37 : x - 50;
      let sy = bench.seat.y - DESK_PX.seatY - 3;
      if (!opts.reducedMotion && state === "checking") {
        // The magnifier sweeps across the screen.
        sx += Math.round(Math.sin(opts.nowMs / 380) * 5);
        sy += 8 + Math.round(Math.sin(opts.nowMs / 190));
      } else if (!opts.reducedMotion && state === "waiting") {
        sy -= Math.round(Math.abs(Math.sin(opts.nowMs / 260)) * 4);
      }
      view.sign.position.set(sx, sy);
    });
  }

  /** A dotted line from the table to a desk while knowledge or finished work is on its way, so a hand-off is easy to follow. */
  private updateLinks(snap: SceneSnapshot): void {
    const lines: { x: number; y: number; done: boolean }[] = [];
    for (const worker of snap.workers) {
      if (worker.benchIndex === null) continue;
      const phase = worker.phase;
      if (phase !== "swimToTable" && phase !== "requesting" && phase !== "receiving" && phase !== "swimToBench" && phase !== "reporting") continue;
      const seat = this.layout.benches[worker.benchIndex]?.seat;
      if (seat === undefined) continue;
      const finished = phase === "reporting" || snap.envelopes.some((e) => e.workerId === worker.id && e.stage === "return");
      lines.push({ x: seat.x, y: seat.y, done: finished });
    }
    const key = lines.map((l) => `${String(l.x)},${String(l.y)},${l.done ? "d" : "c"}`).join(";");
    if (key === this.linkKey) return;
    this.linkKey = key;
    hide(this.links);
    const { pad } = this.layout;
    let used = 0;
    for (const line of lines) {
      const length = Math.hypot(line.x - pad.x, line.y - pad.y);
      const texture = this.textures.atlas.get(ATLAS.fx("dot", line.done ? C.green : C.gold));
      for (let d = 6; d < length - 8; d += 6) {
        const t = d / length;
        const dot = this.links[used++];
        if (dot === undefined) return;
        dot.texture = texture;
        dot.position.set(Math.round(pad.x + (line.x - pad.x) * t) - 1, Math.round(pad.y + (line.y - pad.y) * t) - 1);
        dot.visible = true;
      }
    }
  }

  private updateWorkers(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const seen = new Set<string>();
    for (const worker of snap.workers) {
      if (worker.phase === "standby" || worker.phase === "gone") continue;
      seen.add(worker.id);
      const view = this.workerViews.get(worker.id) ?? this.createWorkerView(worker);
      const body = this.effects.pose(worker, snap, opts.nowMs, opts.reducedMotion);
      const pose = body.pose ?? poseForWorker(worker);
      const pace = body.pose !== null ? body.pace : pose === "swim" ? SWIM_FRAME_MS : POSE_FRAME_MS;
      const frames = POSE_FRAMES[pose];
      const frame = opts.reducedMotion ? 0 : Math.floor(opts.nowMs / pace) % frames;
      view.body.texture = this.textures.atlas.get(ATLAS.octling(worker.hueSlot, pose, frame, body.look));
      view.accessory.texture = this.textures.atlas.get(ATLAS.accessory(ROLE_ACCESSORY_KEYS[worker.role]));
      const x = opts.reducedMotion ? worker.targetX : worker.x;
      const y = opts.reducedMotion ? worker.targetY : worker.y;
      const nudge = motionOffset(worker, opts.reducedMotion);
      // Squash and stretch happen about the worker's base.
      view.root.scale.set(body.scaleX, body.scaleY);
      view.root.position.set(Math.round(x) + nudge.dx, Math.round(y) + 14 + nudge.dy - body.lift);
      view.root.alpha = (worker.sleepingZ ? 0.7 : 1) * this.teleportAlpha(worker.id, Math.round(x), Math.round(y), opts);
      view.label.visible = worker.sleepingZ;
      // Sweat while blocked on another worker or the user, and while errored (spec §3.5).
      const sweating = worker.phase === "waiting" || worker.phase === "error";
      view.sweat.visible = sweating;
      if (sweating) {
        view.sweat.texture = this.textures.atlas.get(ATLAS.sweat());
        view.sweat.position.set(SWEAT_X, SWEAT_Y);
      }
      if (worker.sleepingZ) {
        view.label.texture = this.textures.label("z");
        view.label.position.set(20, -6);
      }
    }
    for (const [id, view] of [...this.workerViews.entries()]) {
      if (seen.has(id)) continue;
      view.root.destroy({ children: true });
      this.workerViews.delete(id);
      this.teleports.delete(id);
    }
  }

  /**
   * Reduced motion jumps a worker to its target (no swim). The jump fades in over TELEPORT_FADE_MS instead of popping.
   * Normal motion returns 1 and forgets the jump.
   */
  private teleportAlpha(id: string, x: number, y: number, opts: SceneRenderOptions): number {
    if (!opts.reducedMotion) {
      this.teleports.delete(id);
      return 1;
    }
    const last = this.teleports.get(id);
    if (last === undefined || last.x !== x || last.y !== y) this.teleports.set(id, { x, y, sinceMs: opts.nowMs });
    return teleportFade(this.teleports.get(id)?.sinceMs ?? opts.nowMs, opts.nowMs);
  }

  private createWorkerView(worker: WorkerSnapshot): WorkerView {
    const root = new Container();
    root.pivot.set(16, 30);
    const body = new Sprite();
    const accessory = new Sprite();
    accessory.position.set(10, 2);
    const label = new Sprite();
    label.visible = false;
    const sweat = new Sprite();
    sweat.visible = false;
    root.addChild(body, accessory, label, sweat);
    this.layers.workers.addChild(root);
    const view: WorkerView = { root, body, accessory, label, sweat };
    this.workerViews.set(worker.id, view);
    return view;
  }

  private updateParticles(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const { atlas } = this.textures;
    this.drawPool(this.glyphs, snap.glyphs, (p) => this.textures.label(p.text, PARTICLE_TONE[p.tone] ?? C.foam), opts.reducedMotion);
    this.drawPool(this.confetti, snap.confetti, (_p, i) => atlas.get(ATLAS.confetti(CONFETTI_COLORS[i % CONFETTI_COLORS.length] ?? C.gold)), opts.reducedMotion);
    this.drawPool(this.sparkles, snap.sparkles, (p) => atlas.get(ATLAS.sparkle(Math.min(2, Math.floor(p.progress * 3)))), opts.reducedMotion);
    this.drawPool(this.inks, snap.inks, (p) => atlas.get(ATLAS.ink(Math.min(4, Math.floor(p.progress * 5)))), false);
    this.drawPool(this.ambient, snap.ambientBubbles, () => atlas.get(ATLAS.plankton(0)), opts.reducedMotion);
    this.drawPlankton(snap.plankton, opts);
    // Decoration stays faint so it never competes with the desks.
    this.ambient.sprites.forEach((sprite) => {
      if (sprite.visible) sprite.alpha *= 0.3;
    });
    this.glyphs.sprites.forEach((sprite, i) => {
      if (sprite.visible && snap.glyphs[i]?.tone === "muted") sprite.alpha *= 0.4;
    });
  }

  /** Plankton flecks drift up and sideways as they age (spec §3.1). Still under reduced motion: they fade, they do not move. */
  private drawPlankton(items: readonly ParticleSnapshot[], opts: SceneRenderOptions): void {
    this.plankton.reserve(items.length);
    this.plankton.sprites.forEach((sprite, index) => {
      const fleck = items[index];
      if (fleck === undefined) {
        sprite.visible = false;
        return;
      }
      const drift = opts.reducedMotion ? 0 : Math.round(Math.sin(fleck.progress * Math.PI * 2 + fleck.id) * 2);
      const rise = opts.reducedMotion ? 0 : Math.round(fleck.progress * 10);
      sprite.texture = this.textures.atlas.get(ATLAS.plankton(fleck.id % 2 === 0 ? 0 : 1));
      sprite.position.set(Math.round(fleck.x) + drift, Math.round(fleck.y) - rise);
      sprite.alpha = Math.max(0.15, 1 - fleck.progress * 0.8) * 0.35;
      sprite.visible = true;
    });
  }

  /** Gives back the spare particle sprites after a quiet spell (see render/spritePool.ts). Pools grow back on the next draw that needs them. */
  trimPools(): void {
    for (const pool of this.particlePools) pool.trim();
  }

  private drawPool(pool: SpritePool, items: readonly ParticleSnapshot[], textureFor: (p: ParticleSnapshot, index: number) => Texture, hidden: boolean): void {
    pool.reserve(hidden ? 0 : items.length);
    pool.sprites.forEach((sprite, index) => {
      const particle = items[index];
      if (hidden || particle === undefined) {
        sprite.visible = false;
        return;
      }
      sprite.texture = textureFor(particle, index);
      sprite.position.set(Math.round(particle.x - sprite.texture.width / 2), Math.round(particle.y - sprite.texture.height / 2));
      sprite.alpha = Math.max(0.15, 1 - particle.progress * 0.8);
      sprite.visible = true;
    });
  }

  private updateOverlay(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    this.disconnect.visible = snap.connection !== "live";
    if (this.disconnect.visible) {
      this.disconnect.texture = this.textures.label("...");
      this.disconnect.position.set(this.layout.head.x - 4, Math.max(0, this.layout.headRect.y - 6));
    }

    const rings: { x: number; y: number; color: number }[] = [];
    const ringed = [opts.hoveredId, opts.selectedId].filter((id): id is string => id !== null);
    for (const id of ringed) {
      const worker = snap.workers.find((w) => w.id === id);
      if (worker === undefined || worker.phase === "standby" || worker.phase === "gone") continue;
      const x = Math.round(opts.reducedMotion ? worker.targetX : worker.x) - 17;
      const y = Math.round(opts.reducedMotion ? worker.targetY : worker.y) - 17;
      rings.push({ x, y, color: hueRamp(worker.hueSlot % HUE_SLOTS).base });
    }

    const segments: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
    for (const worker of snap.workers) {
      if (worker.waitingOn === null || worker.phase === "standby" || worker.phase === "gone") continue;
      const from = { x: worker.x, y: worker.y - 16 };
      if (worker.waitingOn === "user") {
        segments.push({ from, to: { x: this.layout.head.x, y: this.layout.head.y } });
        continue;
      }
      const other = snap.workers.find((w) => w.id === worker.waitingOn);
      if (other !== undefined) segments.push({ from, to: { x: other.x, y: other.y - 16 } });
    }

    // Redraw only when the geometry changed: Graphics re-tessellates on every clear, and the overlay is usually still.
    const key = rings.map((r) => `${r.x},${r.y},${r.color}`).join(";") + "|" + segments.map((s) => `${s.from.x},${s.from.y},${s.to.x},${s.to.y}`).join(";");
    if (key === this.overlayKey) return;
    this.overlayKey = key;
    hide(this.ring);
    rings.forEach((r, i) => {
      // Four thin sides, made by stretching one dot of the worker's colour.
      const texture = this.textures.atlas.get(ATLAS.fx("dot", r.color));
      const sides = [[r.x, r.y, 34, 1], [r.x, r.y + 33, 34, 1], [r.x, r.y, 1, 34], [r.x + 33, r.y, 1, 34]] as const;
      sides.forEach(([x, y, w, h], side) => {
        const sprite = this.ring[i * 4 + side];
        if (sprite === undefined) return;
        sprite.texture = texture;
        sprite.position.set(x, y);
        sprite.scale.set(w / 2, h / 2);
        sprite.visible = true;
      });
    });
    hide(this.dashes);
    let used = 0;
    for (const s of segments) used = this.drawDashedLine(s.from, s.to, used);
  }

  private drawDashedLine(from: { x: number; y: number }, to: { x: number; y: number }, used: number): number {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.floor(length / 4);
    for (let i = 0; i < steps; i += 2) {
      const t = i / Math.max(1, steps);
      const dot = this.dashes[used++];
      if (dot === undefined) return used;
      dot.position.set(Math.round(from.x + (to.x - from.x) * t), Math.round(from.y + (to.y - from.y) * t));
      dot.visible = true;
    }
    return used;
  }
}
