/**
 * Turns a SceneSnapshot into Pixi display objects (spec §3.1 to §3.8). Layers are drawn back to front in the spec's
 * order. Every particle and envelope lives in a fixed sprite pool sized to the director's caps, so the number of display
 * objects is constant once built: a long run cannot grow the scene graph. Worker and bubble views are created when a
 * worker appears and destroyed when it leaves.
 *
 * Pixi is used here only for display objects and textures. The module imports pixi.js, so it is exercised under Node
 * (the texture and sprite classes work headless); the GPU-bound canvas is in ReefCanvas.ts and is tested as skipped.
 */
import { Container, Graphics, NineSliceSprite, Sprite, Texture } from "pixi.js";
import { ATLAS } from "../atlas/catalog.js";
import { BUBBLE_SLICE, CONFETTI_COLORS, ENVELOPE_FOLD_STAGES, ICON_SIZE, MAX_PAPER_SHEETS, PAD_FRAMES, SCREEN_FRAMES, WATER_HEIGHT, WATER_WAVE_FRAMES } from "../atlas/props.js";
import { POSE_FRAMES, ROLE_ACCESSORY_KEYS, type WorkerPose } from "../atlas/octling.js";
import { BENCHES, BOTTLE_SPRITE, HEAD_CENTER, HEAD_SPRITE, PAD, STANDBY_VISIBLE, TABLE, standbySlot } from "../layout/slots.js";
import type { ParticleSnapshot, SceneBubble, SceneSnapshot, WorkerSnapshot } from "../director/SceneDirector.js";
import { POOL_CAPS } from "../director/SceneDirector.js";
import { createRng, type RandomSource } from "../director/random.js";
import { LINE_HEIGHT } from "../atlas/font.js";
import { BUBBLE_PAD_X, BUBBLE_PAD_Y, type BubbleRect } from "../fx/bubbleLayout.js";
import { C, HUE_SLOTS, hueRamp, paletteRgb } from "../palette.js";
import type { Mood } from "../../mood/moodEngine.js";
import type { RenderTextures } from "./renderTextures.js";
import { BlinkClock, arcIntervalMs, breathFrame, popScale, teleportFade } from "./motion.js";
import { SpritePool } from "./spritePool.js";

export const FACE_FADE_MS = 120;
export const ARC_LENGTH_MS = 260;
/** Fixed seed for the blink schedule when the caller does not inject one. Tests inject their own. */
const BLINK_SEED = 0x5eed;
/** A mini-card has at most four lines (see miniCardLines in the director). */
const CARD_MAX_LINES = 4;
/** Sweat drop position, relative to the worker's top-left (spec §3.5). */
const SWEAT_X = 23;
const SWEAT_Y = 5;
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

interface BubbleView {
  readonly root: Container;
  readonly frame: NineSliceSprite;
  readonly tail: Sprite;
  readonly icon: Sprite;
  /** One sprite per line: a normal bubble uses texts[0], a mini-card uses up to CARD_MAX_LINES. */
  readonly texts: Sprite[];
  readonly textKeys: string[];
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

function hueHex(hueSlot: number): number {
  const [r, g, b] = paletteRgb(hueRamp(hueSlot % HUE_SLOTS).base);
  return (r << 16) | (g << 8) | b;
}

export class SceneRenderer {
  readonly root = new Container();
  private readonly layers = {
    scenery: new Container(),
    bottle: new Container(),
    head: new Container(),
    table: new Container(),
    benches: new Container(),
    workers: new Container(),
    bubbles: new Container(),
    particles: new Container(),
    overlay: new Container(),
  };
  private readonly kelp: Sprite[] = [];
  private readonly backdrop = new Sprite();
  private readonly godRays = new Sprite();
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
  private readonly benches: Sprite[] = [];
  private readonly workerViews = new Map<string, WorkerView>();
  private readonly bubbleViews = new Map<string, BubbleView>();
  private readonly glyphs: SpritePool;
  private readonly confetti: SpritePool;
  private readonly sparkles: SpritePool;
  private readonly inks: SpritePool;
  private readonly ambient: SpritePool;
  private readonly envelopes: SpritePool;
  private readonly particlePools: readonly SpritePool[];
  private readonly standby: Sprite[] = [];
  private readonly standbyCount = new Sprite();
  private readonly disconnect = new Sprite();
  private readonly ring = new Graphics();
  private readonly dashes = new Graphics();
  private overlayKey = "";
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
    const { scenery, bottle, head, table, benches, workers, bubbles, particles, overlay } = this.layers;
    for (const layer of [scenery, bottle, head, table, benches, workers, bubbles, particles, overlay]) this.root.addChild(layer);

    this.backdrop.texture = textures.atlas.get(ATLAS.backdrop());
    this.godRays.texture = textures.atlas.get(ATLAS.godRays());
    scenery.addChild(this.backdrop, this.godRays);
    for (let layer = 0; layer < 3; layer += 1) {
      const sprite = new Sprite(textures.atlas.get(ATLAS.kelp(layer, 0)));
      this.kelp.push(sprite);
      scenery.addChild(sprite);
    }

    this.bottleBack.texture = textures.atlas.get(ATLAS.bottleBack());
    this.bottleBack.position.set(BOTTLE_SPRITE.x, BOTTLE_SPRITE.y);
    this.glow.visible = true;
    this.arc.visible = false;
    bottle.addChild(this.glow, this.bottleBack, this.water, this.arc, this.bottleFront);
    this.bottleFront.texture = textures.atlas.get(ATLAS.bottleFront());
    this.bottleFront.position.set(BOTTLE_SPRITE.x, BOTTLE_SPRITE.y);

    this.headBody.texture = textures.atlas.get(ATLAS.head());
    this.headBody.position.set(HEAD_SPRITE.x, HEAD_SPRITE.y);
    this.faceNow.position.set(HEAD_SPRITE.x, HEAD_SPRITE.y);
    this.faceBefore.position.set(HEAD_SPRITE.x, HEAD_SPRITE.y);
    this.faceBefore.visible = false;
    head.addChild(this.headBody, this.faceBefore, this.faceNow);

    this.table.texture = textures.atlas.get(ATLAS.table());
    this.table.position.set(TABLE.x, TABLE.y);
    table.addChild(this.table, this.paper, this.bell, this.pad);
    this.paper.visible = false;

    for (let i = 0; i < BENCHES.length; i += 1) {
      const sprite = new Sprite();
      sprite.visible = false;
      this.benches.push(sprite);
      benches.addChild(sprite);
    }

    this.glyphs = new SpritePool(particles, POOL_CAPS.glyphs);
    this.confetti = new SpritePool(particles, POOL_CAPS.confetti);
    this.sparkles = new SpritePool(particles, POOL_CAPS.sparkles);
    this.inks = new SpritePool(particles, POOL_CAPS.inks);
    this.ambient = new SpritePool(particles, POOL_CAPS.ambientBubbles);
    this.plankton = new SpritePool(particles, POOL_CAPS.plankton);
    this.envelopes = new SpritePool(particles, POOL_CAPS.envelopes);
    this.particlePools = [this.glyphs, this.confetti, this.sparkles, this.inks, this.ambient, this.plankton, this.envelopes];

    for (let i = 0; i < STANDBY_VISIBLE; i += 1) {
      const sprite = new Sprite(textures.atlas.get(ATLAS.orb()));
      sprite.visible = false;
      this.standby.push(sprite);
      particles.addChild(sprite);
    }
    this.standbyCount.visible = false;
    particles.addChild(this.standbyCount);
    this.disconnect.visible = false;
    overlay.addChild(this.disconnect, this.ring, this.dashes);
    this.pad.visible = true;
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
    this.updateBottle(snap, opts);
    this.updateHead(snap, opts);
    this.updateTable(snap, opts);
    this.updateBenches(snap, opts);
    this.updateWorkers(snap, opts);
    this.updateBubbles(snap);
    this.updateParticles(snap, opts);
    this.updateStandby(snap);
    this.updateOverlay(snap, opts);
  }

  destroy(): void {
    for (const view of this.workerViews.values()) view.root.destroy({ children: true });
    for (const view of this.bubbleViews.values()) view.root.destroy({ children: true });
    this.workerViews.clear();
    this.bubbleViews.clear();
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
    const frame = reducedMotion ? 0 : Math.floor(nowMs / 250) % 4;
    this.kelp.forEach((sprite, layer) => {
      sprite.texture = this.textures.atlas.get(ATLAS.kelp(layer, frame));
      sprite.position.set(16 + layer * 200, 270 - sprite.texture.height);
    });
    this.lastNowMs = nowMs;
  }

  private updateBottle(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const { atlas } = this.textures;
    this.glow.texture = atlas.get(ATLAS.glow(snap.bottle.glow));
    this.glow.position.set(BOTTLE_SPRITE.x + 24 - Math.floor(this.glow.texture.width / 2), BOTTLE_SPRITE.y + 40 - Math.floor(this.glow.texture.height / 2));

    const wave = Math.floor(opts.nowMs / 150) % WATER_WAVE_FRAMES;
    const level = Math.round(snap.bottle.fill * WATER_HEIGHT);
    const crop = this.textures.bottomCrop(`water|${String(wave)}`, atlas.get(ATLAS.water(wave)), level);
    this.water.visible = crop !== null;
    if (crop !== null) {
      this.water.texture = crop;
      this.water.position.set(BOTTLE_SPRITE.x + 9, BOTTLE_SPRITE.y + BOTTLE_SPRITE.h - 6 - level);
    }
    this.bottleFront.position.set(BOTTLE_SPRITE.x, BOTTLE_SPRITE.y + snap.bottle.dipPx);

    // The arc rate follows the token load (spec §3.4). No load means no arc.
    const period = arcIntervalMs(snap.bottle.arcLoad);
    const arcOn = period !== null && opts.nowMs % period < ARC_LENGTH_MS;
    this.arc.visible = arcOn;
    if (arcOn) {
      const arcFrame = opts.reducedMotion ? 0 : Math.floor(opts.nowMs / 90) % 3;
      this.arc.texture = atlas.get(ATLAS.arc(arcFrame, snap.bottle.glow));
      this.arc.position.set(BOTTLE_SPRITE.x + 36, BOTTLE_SPRITE.y - 6);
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
    this.faceBefore.visible = fading;
    if (fading && this.previousMood !== null) {
      this.faceBefore.texture = atlas.get(ATLAS.face(this.previousMood, false));
      this.faceBefore.alpha = 0.5;
    }
  }

  private updateTable(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const { atlas } = this.textures;
    this.pad.texture = atlas.get(ATLAS.pad(Math.floor(opts.nowMs / 200) % PAD_FRAMES));
    this.pad.position.set(PAD.x - Math.floor(this.pad.texture.width / 2), PAD.y - Math.floor(this.pad.texture.height / 2));

    const sheets = Math.min(MAX_PAPER_SHEETS, snap.bottle.openTasks);
    const paperTex = atlas.get(ATLAS.paper());
    const crop = this.textures.bottomCrop("paper", paperTex, Math.round((sheets / MAX_PAPER_SHEETS) * paperTex.height));
    this.paper.visible = crop !== null;
    if (crop !== null) {
      this.paper.texture = crop;
      this.paper.position.set(TABLE.x + 24, TABLE.y + 6 - crop.height);
    }

    this.bell.texture = atlas.get(ATLAS.bell(snap.bottle.questionsPending > 0));
    this.bell.position.set(TABLE.x + 186, TABLE.y - 6);
  }

  private updateBenches(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const frame = opts.reducedMotion ? 0 : Math.floor(opts.nowMs / SCREEN_FRAME_MS) % SCREEN_FRAMES;
    const occupant = new Map<number, WorkerSnapshot>();
    for (const worker of snap.workers) {
      if (worker.benchIndex !== null && worker.phase !== "standby" && worker.phase !== "gone") occupant.set(worker.benchIndex, worker);
    }
    BENCHES.forEach((bench, index) => {
      const sprite = this.benches[index];
      if (sprite === undefined) return;
      const worker = occupant.get(index);
      const hue = worker?.hueSlot ?? index % HUE_SLOTS;
      const screen = worker?.screen ?? "off";
      sprite.texture = this.textures.atlas.get(ATLAS.bench(hue, screen, frame));
      sprite.position.set(bench.seat.x - 20, bench.seat.y - 16);
      sprite.visible = true;
    });
  }

  private updateWorkers(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const seen = new Set<string>();
    for (const worker of snap.workers) {
      if (worker.phase === "standby" || worker.phase === "gone") continue;
      seen.add(worker.id);
      const view = this.workerViews.get(worker.id) ?? this.createWorkerView(worker);
      const pose = poseForWorker(worker);
      const pace = pose === "swim" ? SWIM_FRAME_MS : POSE_FRAME_MS;
      const frames = POSE_FRAMES[pose];
      const frame = opts.reducedMotion ? 0 : Math.floor(opts.nowMs / pace) % frames;
      view.body.texture = this.textures.atlas.get(ATLAS.octling(worker.hueSlot, pose, frame));
      view.accessory.texture = this.textures.atlas.get(ATLAS.accessory(ROLE_ACCESSORY_KEYS[worker.role]));
      const x = opts.reducedMotion ? worker.targetX : worker.x;
      const y = opts.reducedMotion ? worker.targetY : worker.y;
      const nudge = motionOffset(worker, opts.reducedMotion);
      view.root.position.set(Math.round(x) - 16 + nudge.dx, Math.round(y) - 16 + nudge.dy);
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

  private updateBubbles(snap: SceneSnapshot): void {
    const requests = new Map<string, SceneBubble>(snap.bubbleRequests.map((r) => [r.id, r]));
    const seen = new Set<string>();
    for (const rect of snap.bubbles) {
      const request = requests.get(rect.id);
      if (request === undefined) continue;
      seen.add(rect.id);
      const view = this.bubbleViews.get(rect.id) ?? this.createBubbleView(rect.id);
      this.drawBubble(view, rect, request);
    }
    for (const [id, view] of [...this.bubbleViews.entries()]) {
      if (seen.has(id)) continue;
      view.root.destroy({ children: true });
      this.bubbleViews.delete(id);
    }
  }

  private createBubbleView(id: string): BubbleView {
    const root = new Container();
    const frame = new NineSliceSprite({
      texture: this.textures.atlas.get(ATLAS.bubble("cream")),
      leftWidth: BUBBLE_SLICE,
      rightWidth: BUBBLE_SLICE,
      topHeight: BUBBLE_SLICE,
      bottomHeight: BUBBLE_SLICE,
      width: 20,
      height: 12,
    });
    const tail = new Sprite(this.textures.atlas.get(ATLAS.tail("cream")));
    const icon = new Sprite();
    icon.visible = false;
    const texts: Sprite[] = [];
    for (let i = 0; i < CARD_MAX_LINES; i += 1) {
      const line = new Sprite();
      line.visible = false;
      texts.push(line);
    }
    root.addChild(frame, tail, icon, ...texts);
    this.layers.bubbles.addChild(root);
    const view: BubbleView = { root, frame, tail, icon, texts, textKeys: texts.map(() => "") };
    this.bubbleViews.set(id, view);
    return view;
  }

  private drawBubble(view: BubbleView, rect: BubbleRect, request: SceneBubble): void {
    const { atlas } = this.textures;
    const variant = request.alert ? "alert" : "cream";
    view.frame.texture = atlas.get(ATLAS.bubble(variant));
    view.frame.width = rect.w;
    view.frame.height = rect.h;
    view.frame.position.set(0, 0);
    view.tail.texture = atlas.get(ATLAS.tail(variant));
    view.tail.position.set(rect.tailX - rect.x - 3, rect.h - 1);

    // A collapsed dot reads "...". A hovered worker's mini-card has its own lines and no icon. A normal bubble has
    // its icon and one line of text.
    const lines = rect.collapsed ? ["..."] : (request.card ?? [request.text]);
    const iconKey = rect.collapsed || request.card !== null ? null : request.icon;
    const iconSlot = iconKey !== null ? ICON_SIZE + 2 : 0;
    lines.forEach((line, i) => {
      const sprite = view.texts[i];
      if (sprite === undefined) return;
      if (view.textKeys[i] !== line) {
        sprite.texture = this.textures.label(line);
        view.textKeys[i] = line;
      }
      sprite.position.set(BUBBLE_PAD_X + (i === 0 ? iconSlot : 0), BUBBLE_PAD_Y + i * LINE_HEIGHT);
      sprite.visible = true;
    });
    view.texts.forEach((sprite, i) => {
      if (i >= lines.length) sprite.visible = false;
    });

    if (iconKey !== null) {
      view.icon.texture = atlas.get(ATLAS.icon(iconKey));
      view.icon.position.set(BUBBLE_PAD_X, BUBBLE_PAD_Y - 1);
      view.icon.visible = true;
    } else {
      view.icon.visible = false;
    }

    // The hand-off pop scales about the bubble's centre (spec §3.7 beat 1). Outside the pop the scale is 1.
    const scale = request.popAgeMs === null ? 1 : popScale(request.popAgeMs);
    view.root.scale.set(scale);
    view.root.position.set(rect.x + rect.w / 2 - (scale * rect.w) / 2, rect.y + rect.h / 2 - (scale * rect.h) / 2);
  }

  private updateParticles(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    const { atlas } = this.textures;
    this.drawPool(this.glyphs, snap.glyphs, (p) => this.textures.label(p.text, PARTICLE_TONE[p.tone] ?? C.foam), false);
    this.drawPool(this.confetti, snap.confetti, (_p, i) => atlas.get(ATLAS.confetti(CONFETTI_COLORS[i % CONFETTI_COLORS.length] ?? C.gold)), opts.reducedMotion);
    this.drawPool(this.sparkles, snap.sparkles, (p) => atlas.get(ATLAS.sparkle(Math.min(2, Math.floor(p.progress * 3)))), opts.reducedMotion);
    this.drawPool(this.inks, snap.inks, (p) => atlas.get(ATLAS.ink(Math.min(4, Math.floor(p.progress * 5)))), false);
    this.drawPool(this.ambient, snap.ambientBubbles, () => atlas.get(ATLAS.orb()), false);
    this.drawPlankton(snap.plankton, opts);
    this.ambient.sprites.forEach((sprite) => {
      if (sprite.visible) sprite.alpha *= 0.5;
    });

    this.envelopes.reserve(snap.envelopes.length);
    this.envelopes.sprites.forEach((sprite, i) => {
      const env = snap.envelopes[i];
      if (env === undefined) {
        sprite.visible = false;
        return;
      }
      sprite.texture = env.stage === "orb" || env.stage === "return" ? atlas.get(ATLAS.orb()) : atlas.get(ATLAS.envFold(Math.min(ENVELOPE_FOLD_STAGES - 1, 3)));
      sprite.position.set(env.x - Math.floor(sprite.texture.width / 2), env.y - Math.floor(sprite.texture.height / 2));
      sprite.visible = true;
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
      sprite.alpha = Math.max(0.15, 1 - fleck.progress * 0.8) * 0.6;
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

  private updateStandby(snap: SceneSnapshot): void {
    const shown = Math.min(snap.standbyCount, STANDBY_VISIBLE);
    this.standby.forEach((sprite, i) => {
      sprite.visible = i < shown;
      if (!sprite.visible) return;
      const slot = standbySlot(i);
      sprite.position.set(slot.x, slot.y);
      sprite.alpha = 0.7;
    });
    const extra = snap.standbyCount - shown;
    this.standbyCount.visible = extra > 0;
    if (extra > 0) {
      this.standbyCount.texture = this.textures.label(`+${String(extra)}`);
      this.standbyCount.position.set(standbySlot(STANDBY_VISIBLE).x, standbySlot(0).y - 8);
    }
  }

  private updateOverlay(snap: SceneSnapshot, opts: SceneRenderOptions): void {
    this.disconnect.visible = snap.connection !== "live";
    if (this.disconnect.visible) {
      this.disconnect.texture = this.textures.label("...");
      this.disconnect.position.set(Math.round(HEAD_CENTER.x) - 4, HEAD_SPRITE.y - 8);
    }

    const rings: { x: number; y: number; color: number }[] = [];
    const ringed = [opts.hoveredId, opts.selectedId].filter((id): id is string => id !== null);
    for (const id of ringed) {
      const worker = snap.workers.find((w) => w.id === id);
      if (worker === undefined || worker.phase === "standby" || worker.phase === "gone") continue;
      const x = Math.round(opts.reducedMotion ? worker.targetX : worker.x) - 17;
      const y = Math.round(opts.reducedMotion ? worker.targetY : worker.y) - 17;
      rings.push({ x, y, color: hueHex(worker.hueSlot) });
    }

    const segments: { from: { x: number; y: number }; to: { x: number; y: number } }[] = [];
    for (const worker of snap.workers) {
      if (worker.waitingOn === null || worker.phase === "standby" || worker.phase === "gone") continue;
      const from = { x: worker.x, y: worker.y - 16 };
      if (worker.waitingOn === "user") {
        segments.push({ from, to: { x: HEAD_CENTER.x, y: HEAD_CENTER.y } });
        continue;
      }
      const other = snap.workers.find((w) => w.id === worker.waitingOn);
      if (other !== undefined) segments.push({ from, to: { x: other.x, y: other.y - 16 } });
    }

    // Redraw only when the geometry changed: Graphics re-tessellates on every clear, and the overlay is usually still.
    const key = rings.map((r) => `${r.x},${r.y},${r.color}`).join(";") + "|" + segments.map((s) => `${s.from.x},${s.from.y},${s.to.x},${s.to.y}`).join(";");
    if (key === this.overlayKey) return;
    this.overlayKey = key;
    this.ring.clear();
    for (const r of rings) this.ring.rect(r.x, r.y, 34, 34).stroke({ width: 1, color: r.color });
    this.dashes.clear();
    for (const s of segments) this.drawDashedLine(s.from, s.to);
  }

  private drawDashedLine(from: { x: number; y: number }, to: { x: number; y: number }): void {
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.floor(length / 4);
    for (let i = 0; i < steps; i += 2) {
      const t = i / Math.max(1, steps);
      this.dashes.rect(Math.round(from.x + (to.x - from.x) * t), Math.round(from.y + (to.y - from.y) * t), 2, 2).fill(C.gold);
    }
  }
}
