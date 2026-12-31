/**
 * The motion on top of the scene: typing hands and sparks, sighs, notes and scrolls in flight, the coordinator's stamp,
 * the ripple and the celebration, and the sea life behind the desks. Every one-shot starts from a change in the
 * snapshot, which comes from store events; only the sea life runs on the clock alone. All sprites are made once and all
 * textures are looked up once, so drawing a frame allocates nothing.
 */
import { BufferImageSource, Container, Sprite, Texture } from "pixi.js";
import { ATLAS } from "../atlas/catalog.js";
import { sceneryFloor } from "../atlas/scenery.js";
import { FX_NAMES, type FxName } from "../atlas/fx.js";
import type { EyeLook, WorkerPose } from "../atlas/octling.js";
import { CELEBRATE_MS, RIPPLE_MS, STAMP_MS, type SceneSnapshot, type WorkerSnapshot } from "../director/SceneDirector.js";
import { MAX_ROOM_WORKERS, type StageLayout } from "../layout/slots.js";
import { deskStateFor, type DeskState } from "../overlay/deskState.js";
import { C, HUE_SLOTS } from "../palette.js";
import { isBenchPhase } from "../director/workerPhase.js";
import type { RenderTextures } from "./renderTextures.js";

export const RETRY_MS = 1_100;
export const DONE_BURST_MS = 1_600;
export const SQUASH_MS = 280;
const BURST = 8;
const RIPPLE_DOTS = 72;
const SEA_BUBBLES = 14;
const SCHOOL = 16;
const PARTY_BUBBLES = 24;
const WAKE = 5;
const RAYS = 3;

/** What one worker's body does this frame. One object is reused for all workers. */
export interface Body {
  pose: WorkerPose | null;
  /** Milliseconds per animation frame for that pose. */
  pace: number;
  look: EyeLook;
  scaleX: number;
  scaleY: number;
  lift: number;
}

interface Track {
  state: DeskState;
  sinceMs: number;
  retryMs: number;
  phase: string;
  landedMs: number;
  stage: string;
  caughtMs: number;
  /** A delivered scroll is in hand until the worker is back at its desk. */
  carrying: boolean;
}

interface DeskFx {
  readonly hands: readonly [Sprite, Sprite];
  readonly cuffs: readonly [Sprite, Sprite];
  readonly spark: Sprite;
  readonly sigh: Sprite;
  readonly note: Sprite;
  readonly burst: readonly Sprite[];
}

function soft(): Texture {
  // A shaft of light: smooth across and fading with depth. Not palette art: it is light, not an object.
  const w = 32;
  const h = 64;
  const pixels = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const across = Math.sin((Math.PI * (x + 0.5)) / w) ** 2;
      const a = Math.round(255 * across * (1 - y / h));
      // Premultiplied, as the canvas expects.
      pixels.set([Math.round((200 * a) / 255), Math.round((235 * a) / 255), a, a], (y * w + x) * 4);
    }
  }
  return new Texture({ source: new BufferImageSource({ resource: pixels, width: w, height: h, scaleMode: "linear", alphaMode: "premultiplied-alpha" }) });
}

/** A moment's progress from 0 to 1, or null when it is not playing. */
function progress(sinceMs: number, nowMs: number, lengthMs: number): number | null {
  const age = nowMs - sinceMs;
  return age >= 0 && age < lengthMs ? age / lengthMs : null;
}

export class Effects {
  /** Behind the desks: light, coral, bubbles, passing fish. */
  readonly back = new Container();
  /** Over the desks: hands, notes, sparks, the stamp, the ripple, the school. */
  readonly front = new Container();
  private readonly body: Body = { pose: null, pace: 260, look: "", scaleX: 1, scaleY: 1, lift: 0 };
  private readonly tracks = new Map<string, Track>();
  private readonly desks: DeskFx[] = [];
  private readonly rayTexture = soft();
  private readonly rays: Sprite[];
  private readonly corals: Sprite[];
  private readonly bubbles: Sprite[];
  private readonly fish: Sprite[];
  private readonly jelly: Sprite;
  private readonly ripple: Sprite[];
  private readonly school: Sprite[];
  private readonly party: Sprite[];
  private readonly wake: Sprite[];
  private readonly scroll: Sprite;
  private readonly stamp: Sprite;
  private readonly mark: Sprite;
  private readonly cache = new Map<number, Texture>();
  private layout: StageLayout | null = null;

  constructor(private readonly textures: RenderTextures) {
    const make = (parent: Container, count: number): Sprite[] =>
      Array.from({ length: count }, () => {
        const sprite = new Sprite();
        sprite.visible = false;
        parent.addChild(sprite);
        return sprite;
      });
    const one = (parent: Container): Sprite => make(parent, 1)[0]!;
    this.rays = make(this.back, RAYS);
    for (const ray of this.rays) ray.texture = this.rayTexture;
    this.corals = make(this.back, 2);
    this.bubbles = make(this.back, SEA_BUBBLES);
    this.fish = make(this.back, 2);
    this.jelly = one(this.back);
    for (let i = 0; i < MAX_ROOM_WORKERS; i += 1) {
      const [left, right] = make(this.front, 2);
      const [cuffLeft, cuffRight] = make(this.front, 2);
      this.desks.push({
        hands: [left!, right!],
        cuffs: [cuffLeft!, cuffRight!],
        spark: one(this.front),
        sigh: one(this.front),
        note: one(this.front),
        burst: make(this.front, BURST),
      });
    }
    this.mark = one(this.front);
    this.stamp = one(this.front);
    this.wake = make(this.front, WAKE);
    this.scroll = one(this.front);
    this.ripple = make(this.front, RIPPLE_DOTS);
    this.school = make(this.front, SCHOOL);
    this.party = make(this.front, PARTY_BUBBLES);
  }

  setLayout(layout: StageLayout): void {
    this.layout = layout;
  }

  destroy(): void {
    this.rayTexture.destroy(true);
    this.back.destroy({ children: true });
    this.front.destroy({ children: true });
  }

  private tex(name: FxName, variant = 0, frame = 0): Texture {
    // A number is the key, so looking a texture up on a drawn frame builds no string.
    const key = FX_NAMES.indexOf(name) * 1000 + variant * 8 + frame;
    let texture = this.cache.get(key);
    if (texture === undefined) {
      texture = this.textures.atlas.get(ATLAS.fx(name, variant, frame));
      this.cache.set(key, texture);
    }
    return texture;
  }

  private show(sprite: Sprite, texture: Texture, x: number, y: number, alpha = 1): void {
    sprite.texture = texture;
    sprite.position.set(Math.round(x), Math.round(y));
    sprite.alpha = alpha;
    sprite.visible = true;
  }

  /** Sea life and light. Runs on the clock: it says nothing about the work. */
  ambient(nowMs: number, reducedMotion: boolean): void {
    const layout = this.layout;
    if (layout === null) return;
    const { width: w, height: h } = layout;
    this.rays.forEach((ray, i) => {
      const drift = reducedMotion ? 0 : Math.sin(nowMs / 7000 + i * 2.1);
      ray.width = w * (0.1 + i * 0.03);
      ray.height = h * 0.9;
      ray.skew.x = -0.28;
      ray.position.set(w * (0.2 + i * 0.3) + drift * w * 0.05, -4);
      ray.alpha = 0.09 + (reducedMotion ? 0 : 0.035 * Math.sin(nowMs / 2600 + i * 1.7));
      ray.visible = true;
    });
    const floor = sceneryFloor(h);
    const sway = reducedMotion ? 0 : Math.floor(nowMs / 520);
    this.show(this.corals[0]!, this.tex("coral", 2, sway % 4), -1, floor - 20);
    this.show(this.corals[1]!, this.tex("coral", 6, (sway + 2) % 4), w - 32, floor - 19);

    this.bubbles.forEach((bubble, i) => {
      if (reducedMotion) {
        bubble.visible = false;
        return;
      }
      const speed = 8 + (i % 5) * 3;
      const y = h - (((nowMs * speed) / 1000 + i * 83) % (h + 8));
      const x = ((i * 0.618) % 1) * w + Math.sin(nowMs / 900 + i) * 2;
      this.show(bubble, this.tex("bubble", 0, i % 3 === 0 ? 0 : 1), x, y, 0.45);
    });

    // A fish or two crosses between the rows now and then; a jellyfish drifts up less often.
    const crossing = progress(Math.floor(nowMs / 17_000) * 17_000 + 2_000, nowMs, 11_000);
    const leftward = Math.floor(nowMs / 17_000) % 2 === 1;
    this.fish.forEach((fish, i) => {
      if (reducedMotion || crossing === null) {
        fish.visible = false;
        return;
      }
      const x = -20 - i * 18 + crossing * (w + 56);
      const y = h * (leftward ? 0.66 : 0.34) + i * 7 + Math.sin(nowMs / 500 + i) * 3;
      this.show(fish, this.tex("fish", i === 0 ? 5 : 8, Math.floor(nowMs / 220) % 2), leftward ? w - x : x, y, 0.75);
      fish.scale.x = leftward ? -1 : 1;
    });
    const rising = progress(Math.floor(nowMs / 31_000) * 31_000 + 9_000, nowMs, 18_000);
    if (reducedMotion || rising === null) this.jelly.visible = false;
    else {
      const side = Math.floor(nowMs / 31_000) % 2 === 0 ? 0.25 : 0.75;
      const x = w * side + Math.sin(nowMs / 1300) * 6 - 6;
      this.show(this.jelly, this.tex("jelly", 0, Math.floor(nowMs / 600) % 2), x, h + 4 - rising * (h * 0.8), 0.55 * Math.sin(Math.PI * rising));
    }
  }

  /** Follows one worker's changes and says how its body moves this frame. */
  pose(worker: WorkerSnapshot, snap: SceneSnapshot, nowMs: number, reducedMotion: boolean): Body {
    const state = deskStateFor({ status: worker.status ?? worker.phase, verb: worker.verb ?? null, waitingOn: worker.waitingOn });
    const envelope = snap.envelopes.find((e) => e.workerId === worker.id);
    const stage = envelope?.stage ?? "";
    let track = this.tracks.get(worker.id);
    if (track === undefined) {
      // First sight: nothing has changed yet, so nothing one-shot plays.
      track = { state, sinceMs: -Infinity, retryMs: -Infinity, phase: worker.phase, landedMs: -Infinity, stage, caughtMs: -Infinity, carrying: false };
      this.tracks.set(worker.id, track);
    }
    if (track.state !== state) {
      if (track.state === "failed" && (state === "working" || state === "checking")) track.retryMs = nowMs;
      track.state = state;
      track.sinceMs = nowMs;
    }
    if (track.phase !== worker.phase) {
      if ((track.phase === "arriving" || track.phase === "swimToBench") && isBenchPhase(worker.phase)) track.landedMs = nowMs;
      track.phase = worker.phase;
    }
    if (track.stage !== stage) {
      if (stage === "carry") {
        track.caughtMs = nowMs;
        track.carrying = true;
      }
      track.stage = stage;
    }

    const body = this.body;
    body.pose = null;
    body.pace = 260;
    body.look = "";
    body.scaleX = 1;
    body.scaleY = 1;
    body.lift = 0;
    if (reducedMotion) return body;

    const blink = (nowMs + worker.hueSlot * 437) % 3_600 < 140;
    const squash = progress(Math.max(track.landedMs, track.caughtMs), nowMs, SQUASH_MS);
    if (squash !== null) {
      const amount = Math.sin(Math.PI * squash) * 0.14;
      body.scaleX = 1 + amount;
      body.scaleY = 1 - amount;
    }
    if (!isBenchPhase(worker.phase)) {
      if (worker.x !== worker.targetX || worker.y !== worker.targetY) {
        body.scaleX = 0.93;
        body.scaleY = 1.08;
      }
      return body;
    }

    const bench = worker.benchIndex === null ? undefined : this.layout?.benches[worker.benchIndex];
    const toMonitor: EyeLook = bench?.side === "right" ? "l" : "r";
    switch (state) {
      case "working":
        body.pose = "work";
        body.pace = 150;
        body.look = blink ? "b" : "";
        break;
      case "checking":
        body.pose = "idle";
        body.look = blink ? "b" : toMonitor;
        break;
      case "waiting":
        body.pose = "wave";
        body.pace = 170;
        body.lift = Math.floor(nowMs / 340) % 2;
        break;
      case "blocked": {
        body.pose = "idle";
        body.pace = 600;
        const other = snap.workers.find((w) => w.id === worker.waitingOn);
        body.look = blink ? "b" : other === undefined ? "" : other.x < worker.x ? "l" : "r";
        break;
      }
      case "idle":
        body.look = blink ? "b" : "";
        break;
      default:
        break;
    }
    const party = snap.moments?.celebrateAgeMs ?? null;
    if (party !== null) {
      body.pose = "happy";
      body.look = "";
      const hop = Math.abs(Math.sin((party / 320) * Math.PI + worker.hueSlot * 0.5));
      body.lift = Math.round(hop * 6);
      body.scaleY = 1 + hop * 0.08;
      body.scaleX = 1 - hop * 0.05;
    }
    return body;
  }

  /** The props and particles that belong to the workers, the coordinator and the big moments. */
  update(snap: SceneSnapshot, nowMs: number, reducedMotion: boolean): void {
    const layout = this.layout;
    if (layout === null) return;
    for (const desk of this.desks) {
      desk.hands[0].visible = desk.hands[1].visible = false;
      desk.cuffs[0].visible = desk.cuffs[1].visible = false;
      desk.spark.visible = desk.sigh.visible = desk.note.visible = false;
      for (const chip of desk.burst) chip.visible = false;
    }
    this.scroll.visible = false;
    for (const bubble of this.wake) bubble.visible = false;

    for (const worker of snap.workers) {
      const track = this.tracks.get(worker.id);
      if (track === undefined || worker.benchIndex === null || worker.phase === "standby" || worker.phase === "gone") continue;
      const desk = this.desks[worker.benchIndex];
      const bench = layout.benches[worker.benchIndex];
      if (desk === undefined || bench === undefined) continue;
      const hue = worker.hueSlot % HUE_SLOTS;
      const { seat } = bench;

      // A request or finished work travelling with the worker to the table.
      if (worker.phase === "swimToTable" || worker.phase === "requesting" || worker.phase === "reporting") {
        const bob = reducedMotion ? 0 : Math.round(Math.sin(nowMs / 220) * 2);
        const name: FxName = worker.phase === "reporting" ? "letter" : "note";
        this.show(desk.note, this.tex(name), worker.x + 6, worker.y - 24 + bob);
      }
      this.handoff(worker, snap, layout, nowMs, reducedMotion);
      if (isBenchPhase(worker.phase)) track.carrying = false;
      else if (track.carrying && worker.phase === "swimToBench") this.show(desk.note, this.tex("scroll"), worker.x - 7, worker.y - 26);
      if (!isBenchPhase(worker.phase)) continue;

      const state = track.state;
      const retry = reducedMotion ? null : progress(track.retryMs, nowMs, RETRY_MS);
      if (state === "working" || state === "checking" || state === "blocked" || retry !== null) {
        const step = Math.floor(nowMs / (state === "working" ? 130 : 420));
        const still = reducedMotion || state === "checking";
        // Typing alternates the two hands; a blocked worker taps one.
        const left = still ? 0 : state === "blocked" ? 0 : (step % 2) * 2;
        const right = still ? 0 : ((step + 1) % 2) * (state === "blocked" ? 3 : 2);
        this.show(desk.hands[0], this.tex("hand", hue), seat.x - 11, seat.y + 4 - left);
        this.show(desk.hands[1], this.tex("hand", hue), seat.x + 4, seat.y + 4 - right);
      }
      if (reducedMotion) continue;
      if (state === "working") {
        const beat = Math.floor(nowMs / 130) + hue;
        if (beat % 3 !== 0) this.show(desk.spark, this.tex("spark", 0, beat % 2), seat.x + (beat % 2 === 0 ? -15 : 11), seat.y + 1 - (beat % 4));
      }
      if (retry !== null) {
        // Rolling up sleeves before another go: the cuffs slide up both arms.
        const up = Math.round(retry * 7);
        this.show(desk.cuffs[0], this.tex("cuff"), seat.x - 11, seat.y + 9 - up);
        this.show(desk.cuffs[1], this.tex("cuff"), seat.x + 4, seat.y + 9 - up);
      }
      if (state === "blocked") {
        const sigh = ((nowMs + hue * 500) % 2_600) / 2_600;
        if (sigh < 0.7) this.show(desk.sigh, this.tex("sigh"), seat.x - 14 - Math.sin(sigh * 9) * 2, seat.y - 8 - sigh * 18, 0.8 * (1 - sigh / 0.7));
      }
      const burst = state === "done" ? progress(track.sinceMs, nowMs, DONE_BURST_MS) : null;
      if (burst !== null) {
        desk.burst.forEach((chip, i) => {
          const angle = -Math.PI * (0.08 + (0.84 * i) / (BURST - 1));
          const reach = 30 * (1 - (1 - burst) ** 2);
          const texture = i % 2 === 0 ? this.tex("bubble") : this.tex("dot", i % 4 === 1 ? C.gold : C.green);
          this.show(chip, texture, seat.x + Math.cos(angle) * reach, seat.y - 8 + Math.sin(angle) * reach * 0.8 + burst * burst * 10, 1 - burst * burst);
        });
      }
    }
    for (const id of this.tracks.keys()) {
      if (!snap.workers.some((w) => w.id === id)) this.tracks.delete(id);
    }
    this.coordinator(snap, layout, reducedMotion);
    this.bigMoments(snap, layout, reducedMotion);
  }

  /** The scroll's curved flight from the bottle to the worker who asked, and finished work flying back, with a wake. */
  private handoff(worker: WorkerSnapshot, snap: SceneSnapshot, layout: StageLayout, nowMs: number, reducedMotion: boolean): void {
    const envelope = snap.envelopes.find((e) => e.workerId === worker.id);
    if (envelope === undefined) return;
    const mouth = layout.bottleMouth;
    if (envelope.stage === "orb") {
      const t = reducedMotion ? 1 : worker.handoffProgress;
      this.fly(mouth.x, mouth.y, worker.x, worker.y - 16, t);
      if (!reducedMotion) {
        this.wake.forEach((bubble, i) => {
          const behind = t - (i + 1) * 0.08;
          if (behind <= 0) return;
          const u = 1 - behind;
          const cx = (mouth.x + worker.x) / 2;
          const cy = Math.min(mouth.y, worker.y - 16) - 34;
          const x = u * u * mouth.x + 2 * u * behind * cx + behind * behind * worker.x;
          const y = u * u * mouth.y + 2 * u * behind * cy + behind * behind * (worker.y - 16);
          this.show(bubble, this.tex("bubble", 0, i < 2 ? 0 : 1), x - 2 + Math.sin(nowMs / 90 + i) * 1.5, y, 0.9 - i * 0.14);
        });
      }
    } else if (envelope.stage === "return") {
      this.wake.forEach((bubble, i) => {
        if (!reducedMotion) this.show(bubble, this.tex("bubble", 0, i < 2 ? 0 : 1), envelope.x - 2 + Math.sin(nowMs / 90 + i) * 3, envelope.y + 4 + i * 5, 0.8 - i * 0.14);
      });
      this.show(this.scroll, this.tex("letter"), envelope.x - 5, envelope.y - 4);
    } else if (worker.phase !== "swimToBench") {
      this.show(this.scroll, this.tex("scroll"), worker.x - 7, worker.y - 26);
    }
  }

  private fly(x0: number, y0: number, x1: number, y1: number, t: number): void {
    const u = 1 - t;
    const cx = (x0 + x1) / 2;
    const cy = Math.min(y0, y1) - 34;
    this.show(this.scroll, this.tex("scroll"), u * u * x0 + 2 * u * t * cx + t * t * x1 - 7, u * u * y0 + 2 * u * t * cy + t * t * y1 - 4);
  }

  private coordinator(snap: SceneSnapshot, layout: StageLayout, reducedMotion: boolean): void {
    const age = snap.moments?.stampAgeMs ?? null;
    if (age === null) {
      this.stamp.visible = this.mark.visible = false;
      return;
    }
    const x = layout.table.x + layout.table.w - 38;
    const y = layout.table.y;
    const down = reducedMotion ? 1 : Math.min(1, age / 220);
    const up = reducedMotion ? 1 : Math.max(0, Math.min(1, (age - 420) / 260));
    if (down >= 1) this.show(this.mark, this.tex("stampMark"), x - 1, y + 3, Math.min(1, (STAMP_MS - age) / 300));
    else this.mark.visible = false;
    if (reducedMotion || up >= 1) this.stamp.visible = false;
    else this.show(this.stamp, this.tex("stamp"), x, y - 26 + down * down * 19 - up * 20, 1 - up);
  }

  private bigMoments(snap: SceneSnapshot, layout: StageLayout, reducedMotion: boolean): void {
    const { width: w, height: h } = layout;
    const moments = snap.moments;
    const age = moments?.rippleAgeMs ?? null;
    this.ripple.forEach((dot, i) => {
      if (reducedMotion || age === null || moments === undefined) {
        dot.visible = false;
        return;
      }
      const p = age / RIPPLE_MS;
      // Two rings, the second following the first.
      const ring = i % 2;
      const q = p * 1.25 - ring * 0.25;
      if (q <= 0 || q >= 1) {
        dot.visible = false;
        return;
      }
      const radius = (1 - (1 - q) ** 2) * Math.max(w, h) * 0.75;
      const angle = (Math.floor(i / 2) / (RIPPLE_DOTS / 2)) * Math.PI * 2 + ring * 0.09;
      this.show(dot, this.tex("dot", ring === 0 ? C.foam : C.gold), moments.rippleX + Math.cos(angle) * radius, moments.rippleY + Math.sin(angle) * radius * 0.65, (1 - q) * 0.9);
    });

    const party = moments?.celebrateAgeMs ?? null;
    const p = party === null || reducedMotion ? null : party / CELEBRATE_MS;
    this.school.forEach((fish, i) => {
      if (p === null || party === null) {
        fish.visible = false;
        return;
      }
      const lane = ((i * 0.618) % 1) * 0.72 + 0.1;
      const x = -24 - (i % 4) * 26 + p * (w + 130);
      this.show(fish, this.tex("fish", [5, 7, 8][i % 3] ?? 5, Math.floor(party / 110 + i) % 2), x, h * lane + Math.sin(party / 180 + i) * 4);
    });
    this.party.forEach((bubble, i) => {
      if (p === null) {
        bubble.visible = false;
        return;
      }
      const start = (i % 6) * 0.07;
      const q = (p - start) / (1 - start);
      if (q <= 0) {
        bubble.visible = false;
        return;
      }
      this.show(bubble, this.tex("bubble", 0, i % 3 === 0 ? 1 : 0), ((i + 0.5) / PARTY_BUBBLES) * w + Math.sin(q * 14 + i) * 4, h - q * h * (0.6 + (i % 5) * 0.1), 1 - q * q);
    });
  }
}
