/**
 * Scene props and effects (spec §3.1 to §3.8, §10): benches, the Context Bottle, the table, the hand-off envelope and
 * orb, pixel icons, the bubble nine-slice, the dithered backdrop, kelp, and particles. Every function is pure.
 */
import { C, TRANSPARENT, hueRamp } from "../palette.js";
import { bayerThreshold, Raster, rasterFromRows } from "./raster.js";
import { rasterizeText } from "./font.js";

/* ------------------------------------------------------------------------------------------------- benches */

export type ScreenAnim = "typing" | "pageFlip" | "testTube" | "gear";
export type ScreenState = ScreenAnim | "off";

export const SCREEN_ANIMS: readonly ScreenAnim[] = ["typing", "pageFlip", "testTube", "gear"];
export const SCREEN_FRAMES = 4;

/** Which screen animation a worker's current action plays (spec §3.5: typing, page flip, test tube, gear). */
export function screenForVerb(verb: string): ScreenAnim {
  switch (verb) {
    case "Write":
    case "Edit":
      return "typing";
    case "Read":
    case "Search":
      return "pageFlip";
    case "Test":
    case "Run":
      return "testTube";
    default:
      return "gear";
  }
}

/** The desk art is 56 x 36. The worker's seat is at (22, 18), so the monitor stands to its right. */
export const DESK_PX = { w: 56, h: 36, seatX: 22, seatY: 18 } as const;
export const DESK_FRONT_PX = { w: 56, h: 13, top: 25 } as const;
const SCREEN_X = 38;
const SCREEN_Y = 12;

function drawScreen(r: Raster, anim: ScreenState, frame: number): void {
  if (anim === "off") return;
  const f = ((frame % SCREEN_FRAMES) + SCREEN_FRAMES) % SCREEN_FRAMES;
  const x = SCREEN_X;
  const y = SCREEN_Y;
  switch (anim) {
    case "typing": {
      // Lines of code move up a row each frame.
      const widths = [7, 4, 8, 5] as const;
      for (let row = 0; row < 4; row += 1) {
        const line = (row + f) % 4;
        const indent = line % 2;
        r.hline(x + indent, x + indent + (widths[line] ?? 5) - 1, y + 1 + row * 2, line % 2 === 0 ? C.green : C.foam);
      }
      break;
    }
    case "pageFlip": {
      const w = [11, 8, 5, 2][f] ?? 11;
      r.fillRect(x, y + 1, w, 7, C.foam);
      r.hline(x + 1, x + w - 2, y + 3, C.water);
      r.hline(x + 1, x + w - 2, y + 5, C.water);
      break;
    }
    case "testTube": {
      // A checklist that ticks itself off row by row.
      for (let row = 0; row < 3; row += 1) {
        const ticked = row < f;
        r.fillRect(x, y + 1 + row * 3, 2, 2, ticked ? C.green : C.foam);
        r.hline(x + 4, x + 9, y + 1 + row * 3, ticked ? C.green : C.water);
      }
      break;
    }
    case "gear": {
      // A hub with four teeth that rotate 30 degrees per frame.
      const cx = x + 6;
      const cy = y + 4;
      r.fillEllipse(cx, cy, 3, 3, C.foam);
      r.fillEllipse(cx, cy, 1, 1, C.bgBottom);
      for (let k = 0; k < 4; k += 1) {
        const angle = (k * Math.PI) / 2 + f * (Math.PI / 8);
        r.set(cx + Math.round(4 * Math.cos(angle)), cy + Math.round(4 * Math.sin(angle)), C.foam);
      }
      break;
    }
  }
}

/** The back of a desk: a flag in the worker's hue and the monitor. The screen is lit only while `screen` is not "off". */
export function benchFrame(hueSlot: number, screen: ScreenState, frame: number): Raster {
  const ramp = hueRamp(hueSlot);
  const r = new Raster(DESK_PX.w, DESK_PX.h);
  // Flag pole and pennant in the worker's hue.
  r.fillRect(3, 10, 1, 16, C.driftwood);
  r.fillRect(4, 10, 6, 2, ramp.base);
  r.fillRect(4, 12, 4, 2, ramp.shade);
  // Monitor: bezel, screen, stand.
  r.fillRect(SCREEN_X - 2, SCREEN_Y - 2, 16, 13, C.water);
  r.fillRect(SCREEN_X - 1, SCREEN_Y - 1, 14, 11, screen === "off" ? C.bgTop : C.bgBottom);
  drawScreen(r, screen, frame);
  r.fillRect(SCREEN_X + 4, SCREEN_Y + 11, 4, 2, C.water);
  return r.outlined(C.outline);
}

/** The front of a desk, drawn over the seated worker: a driftwood top lit from above, its shaded face, and two legs. */
export function deskFront(): Raster {
  const r = new Raster(DESK_FRONT_PX.w, DESK_FRONT_PX.h);
  r.fillRect(1, 1, 54, 2, C.driftwood);
  r.hline(1, 54, 1, C.cream);
  r.fillRect(2, 3, 52, 4, hueRamp(9).shade);
  r.hline(2, 53, 6, C.ink);
  r.fillRect(5, 7, 3, 5, hueRamp(9).shade);
  r.fillRect(48, 7, 3, 5, hueRamp(9).shade);
  // Keyboard on the desk top.
  r.fillRect(16, 0, 14, 2, C.water);
  return r.outlined(C.outline);
}

/** What a desk's sign says by shape. */
export type SignName = "waiting" | "blocked" | "failed" | "done" | "checking";
export const SIGN_NAMES: readonly SignName[] = ["waiting", "blocked", "failed", "done", "checking"];

/** A 13 x 13 sign stood above the monitor: each state has its own outline shape, not only its own colour. */
export function signFrame(name: SignName): Raster {
  const r = new Raster(13, 13);
  switch (name) {
    case "waiting": // round, with a question mark
      r.fillEllipse(6.5, 6.5, 5.5, 5.5, C.gold);
      r.blit(rasterizeText("?", C.ink), 5, 4);
      break;
    case "blocked": // octagon, with a stop bar
      r.fillRect(3, 1, 7, 11, C.red);
      r.fillRect(1, 3, 11, 7, C.red);
      r.fillRect(2, 2, 9, 9, C.red);
      r.fillRect(3, 5, 7, 3, C.cream);
      break;
    case "failed": // triangle, with an exclamation mark
      for (let y = 0; y < 11; y += 1) r.hline(6 - Math.floor((y + 1) / 2), 6 + Math.floor((y + 1) / 2), y + 1, C.red);
      r.fillRect(6, 4, 1, 4, C.cream);
      r.set(6, 9, C.cream);
      break;
    case "done": // square flag, with a tick
      r.fillRect(1, 1, 11, 11, C.green);
      r.line(3, 6, 5, 8, C.ink);
      r.line(3, 7, 5, 9, C.ink);
      r.line(5, 8, 9, 4, C.ink);
      r.line(5, 9, 9, 5, C.ink);
      break;
    case "checking": // magnifier
      r.fillEllipse(5.5, 5.5, 4.5, 4.5, hueRamp(4).base);
      r.fillEllipse(5.5, 5.5, 2.5, 2.5, C.foam);
      r.line(8, 8, 11, 11, C.driftwood);
      r.line(9, 8, 11, 10, C.driftwood);
      break;
  }
  return r.outlined(C.outline);
}

/** A soft pool of light on the floor behind a desk, one colour per state. Drawn at low alpha. */
export type GlowSpot = "working" | "checking" | "waiting" | "blocked" | "done";
export const GLOW_SPOTS: readonly GlowSpot[] = ["working", "checking", "waiting", "blocked", "done"];

export function deskGlow(spot: GlowSpot): Raster {
  const color = spot === "working" ? hueRamp(0).base : spot === "checking" ? hueRamp(4).base : spot === "waiting" ? C.gold : spot === "blocked" ? C.red : C.green;
  const r = new Raster(64, 40);
  // Two rings of dither make a falloff without a second colour.
  for (let y = 0; y < 40; y += 1) {
    for (let x = 0; x < 64; x += 1) {
      const d = ((x + 0.5 - 32) / 32) ** 2 + ((y + 0.5 - 20) / 20) ** 2;
      if (d <= 0.45 || (d <= 1 && bayerThreshold(x, y) > (d - 0.45) * 1.8)) r.set(x, y, color);
    }
  }
  return r;
}

/* ---------------------------------------------------------------------------------------- context bottle */

export const BOTTLE_PX = { w: 18, h: 30 } as const;

/** Glass back: dark interior and dome. Drawn behind the water. */
export function bottleBack(): Raster {
  const r = new Raster(BOTTLE_PX.w, BOTTLE_PX.h);
  r.fillEllipse(9, 9, 7, 6, C.bgBottom);
  r.fillRect(2, 9, 14, 19, C.bgBottom);
  return r.outlined(C.water);
}

/** Glass front: highlight stripe, cork, and foot. Drawn over the water. */
export function bottleFront(): Raster {
  const r = new Raster(BOTTLE_PX.w, BOTTLE_PX.h);
  r.fillRect(4, 10, 1, 14, C.foam);
  r.set(5, 8, C.foam);
  r.fillRect(6, 1, 6, 3, C.driftwood);
  r.fillRect(1, 27, 16, 2, C.driftwood);
  return r;
}

export const WATER_WIDTH = 14;
export const WATER_HEIGHT = 19;
export const WATER_WAVE_FRAMES = 4;

/** Water body with a wavy surface. Cropped to the context fill level by the renderer (see registry). */
export function waterFrame(wave: number): Raster {
  const w = ((wave % WATER_WAVE_FRAMES) + WATER_WAVE_FRAMES) % WATER_WAVE_FRAMES;
  const r = new Raster(WATER_WIDTH, WATER_HEIGHT);
  for (let x = 0; x < WATER_WIDTH; x += 1) {
    const top = 1 + Math.round(Math.sin(x * 0.55 + w * (Math.PI / 2)));
    for (let y = top; y < WATER_HEIGHT; y += 1) r.set(x, y, y > WATER_HEIGHT - 5 ? C.kelp : C.water);
    r.set(x, top, C.foam);
  }
  return r;
}

export const ARC_FRAMES = 3;

/** A jagged electricity arc, three shapes. The colour follows the bottle's mood glow. */
export function arcFrame(frame: number, color: number): Raster {
  const f = ((frame % ARC_FRAMES) + ARC_FRAMES) % ARC_FRAMES;
  const r = new Raster(12, 15);
  const zig = [
    [6, 0, 5, 3, 7, 6, 4, 9, 6, 12, 5, 14],
    [4, 0, 7, 3, 4, 6, 8, 9, 5, 12, 7, 14],
    [7, 0, 5, 4, 6, 7, 3, 9, 7, 12, 6, 14],
  ] as const;
  const pts = zig[f] ?? zig[0];
  if (pts === undefined) return r;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    r.line(pts[i] ?? 0, pts[i + 1] ?? 0, pts[i + 2] ?? 0, pts[i + 3] ?? 0, color);
  }
  return r;
}

/** Soft glow ring for the bottle, drawn at reduced alpha by the renderer. */
export function glowRing(color: number): Raster {
  const r = new Raster(32, 40);
  for (let y = 0; y < 40; y += 1) {
    for (let x = 0; x < 32; x += 1) {
      const d = ((x + 0.5 - 16) / 16) ** 2 + ((y + 0.5 - 20) / 20) ** 2;
      if (d <= 1 && bayerThreshold(x, y) > d * 0.9) r.set(x, y, color);
    }
  }
  return r;
}

/* ----------------------------------------------------------------------------------------------- table */

export const TABLE_PX = { w: 104, h: 18 } as const;

/** The front-facing table: a lit driftwood top, a shaded front face, and two feet. */
export function tableBody(): Raster {
  const r = new Raster(TABLE_PX.w, TABLE_PX.h);
  r.fillEllipse(52, 10, 51, 7, hueRamp(9).shade); // front face
  r.fillEllipse(52, 7, 51, 6, C.driftwood); // top
  for (let x = 2; x < TABLE_PX.w - 2; x += 1) {
    const nx = (x + 0.5 - 52) / 51;
    const y = Math.round(7 - 6 * Math.sqrt(Math.max(0, 1 - nx * nx)));
    r.set(x, Math.max(1, y), C.cream);
  }
  return r.outlined(C.outline);
}

export const MAX_PAPER_SHEETS = 12;

/** Paper stack: one row of pixels per open task, up to 12. The renderer crops it to the number. */
export function paperStack(): Raster {
  const r = new Raster(9, MAX_PAPER_SHEETS + 1);
  for (let i = 0; i < MAX_PAPER_SHEETS; i += 1) {
    r.fillRect(0, r.height - 2 - i, 9, 1, i % 2 === 0 ? C.cream : C.water);
  }
  return r;
}

export const PAD_FRAMES = 4;

/** The hand-off mat on the table: four pulse frames of a light inlay. */
export function padFrame(frame: number): Raster {
  const f = ((frame % PAD_FRAMES) + PAD_FRAMES) % PAD_FRAMES;
  const rim = f === 2 ? C.gold : C.cream;
  const r = new Raster(26, 7);
  r.fillEllipse(13, 3.5, 13, 3.5, rim);
  r.fillEllipse(13, 3.5, 11, 2.3, C.driftwood);
  r.set(13, 3, rim);
  if (f === 1 || f === 3) r.hline(11, 15, 3, rim);
  return r;
}

/** Shell bell: idle or ringing (ringing shifts it one pixel). */
export function bellFrame(ringing: boolean): Raster {
  const r = new Raster(8, 8);
  const dx = ringing ? 1 : 0;
  r.fillEllipse(4 + dx, 4, 3, 3, C.gold);
  r.hline(1, 7, 6, C.ink);
  r.set(4 + dx, 1, C.foam);
  return r.outlined(C.outline);
}

/* ------------------------------------------------------------------------ envelope, orb, and sparkle */

export const ENVELOPE_FOLD_STAGES = 4;
export const ENVELOPE_OPEN_STAGES = 3;

/** Fold animation: a flat letter (stage 0), then folding to a small envelope (stage 3). */
export function envelopeFold(stage: number): Raster {
  const s = Math.min(ENVELOPE_FOLD_STAGES - 1, Math.max(0, Math.trunc(stage)));
  const sizes = [
    { w: 12, h: 10 },
    { w: 10, h: 8 },
    { w: 8, h: 7 },
    { w: 6, h: 5 },
  ] as const;
  const size = sizes[s] ?? { w: 12, h: 10 };
  const r = new Raster(12, 10);
  const ox = Math.floor((12 - size.w) / 2);
  const oy = Math.floor((10 - size.h) / 2);
  r.fillRect(ox, oy, size.w, size.h, C.cream);
  for (let i = 0; i < size.w; i += 1) {
    const t = i / Math.max(1, size.w - 1);
    const vy = oy + Math.round(t * (size.h / 2));
    r.set(ox + i, vy, C.ink);
    r.set(ox + i, oy + size.h - 1 - Math.round(t * (size.h / 2)), C.ink);
  }
  return r.outlined(C.outline);
}

/** Opened envelope: the flap lifts through three stages. */
export function envelopeOpen(stage: number): Raster {
  const s = Math.min(ENVELOPE_OPEN_STAGES - 1, Math.max(0, Math.trunc(stage)));
  const r = new Raster(12, 10);
  r.fillRect(1, 4, 10, 6, C.cream);
  const flapTop = [4, 2, 0][s] ?? 4;
  for (let i = 0; i < 10; i += 1) {
    const y = flapTop + Math.round((i < 5 ? i : 9 - i) * 0.4);
    r.set(1 + i, y, C.ink);
  }
  return r.outlined(C.outline);
}

/** A glowing orb: beat 3 of the hand-off. */
export function orbFrame(color: number = C.gold): Raster {
  const r = new Raster(8, 8);
  r.fillEllipse(4, 4, 3, 3, color); // inset so the outline keeps its cardinal pixels
  r.set(3, 3, C.foam);
  return r.outlined(C.outline);
}

export const SPARKLE_FRAMES = 3;

/** Six-pixel sparkle burst frames: small cross, big cross, faint diagonal. */
export function sparkleFrame(frame: number): Raster {
  const f = ((frame % SPARKLE_FRAMES) + SPARKLE_FRAMES) % SPARKLE_FRAMES;
  const r = new Raster(7, 7);
  r.set(3, 3, C.foam);
  if (f === 0) {
    r.set(3, 1, C.gold);
    r.set(3, 5, C.gold);
    r.set(1, 3, C.gold);
    r.set(5, 3, C.gold);
  } else if (f === 1) {
    for (let i = 1; i <= 2; i += 1) {
      r.set(3, 3 - i, C.gold);
      r.set(3, 3 + i, C.gold);
      r.set(3 - i, 3, C.gold);
      r.set(3 + i, 3, C.gold);
    }
  } else {
    r.set(1, 1, C.foam);
    r.set(5, 5, C.foam);
    r.set(1, 5, C.foam);
    r.set(5, 1, C.foam);
  }
  return r;
}

/** Ink puff for an error: five frames, growing and fading. */
export const INK_PUFF_FRAMES = 5;
export function inkPuffFrame(frame: number): Raster {
  const f = Math.min(INK_PUFF_FRAMES - 1, Math.max(0, Math.trunc(frame)));
  const r = new Raster(16, 16);
  r.fillEllipse(8, 8, 2 + f * 1.2, 2 + f * 1.1, C.ink);
  if (f >= 3) r.set(2 + f, 1, C.ink);
  return r;
}

/* ------------------------------------------------------------------------------------- icons and bubbles */

export type IconKey = "book" | "keyboard" | "pencil" | "flask" | "gear" | "magnifier" | "question" | "check" | "bang" | "sparkle";

const ICON_KEY = { k: C.ink, g: C.green, r: C.red, y: C.gold } as const;

const ICON_ROWS: Readonly<Record<IconKey, readonly string[]>> = {
  book: ["kkkkkk.", "k....kk", "k.kk..k", "k.kk..k", "k....kk", "kkkkkk.", "......."],
  keyboard: ["kkkkkkk", "k.k.k.k", "kkkkkkk", "k.k.k.k", "kkkkkkk", ".......", "......."],
  pencil: [".....kk", "....kk.", "...kk..", "..kk...", ".kk....", "kk.....", "k......"],
  flask: ["..kkk..", "...k...", "...k...", ".kkkkk.", "kkkkkkk", "kkkkkkk", ".kkkkk."],
  gear: ["...k...", "k..k..k", ".kkkkk.", "kkk.kkk", ".kkkkk.", "k..k..k", "...k..."],
  magnifier: [".kkkk..", "k....k.", "k....k.", "k....k.", ".kkkkk.", ".....kk", "......k"],
  question: ["kkkkk..", "....kk.", "...kk..", "..kk...", "..k....", ".......", "..k...."],
  check: ["......g", ".....gg", "g...gg.", "gg.gg..", ".ggg...", "..g....", "......."],
  bang: ["...r...", "...r...", "...r...", "...r...", ".......", "...r...", "......."],
  sparkle: ["...y...", "..yyy..", "yyyyyyy", "..yyy..", "...y...", ".......", "......."],
};

/** Pixel icon for a bubble. Emoji cannot render in the bitmap font, so these stand in for them (spec §3.8). */
export function iconFrame(key: IconKey): Raster {
  return rasterFromRows(ICON_ROWS[key], ICON_KEY);
}

export const ICON_SIZE = 7;

export type BubbleVariant = "cream" | "alert";

/** 12 x 12 nine-slice source with 4 px borders. Corners are rounded by leaving them transparent. */
export function bubbleFrame(variant: BubbleVariant): Raster {
  const fill = variant === "alert" ? C.red : C.cream;
  const r = new Raster(12, 12);
  for (let y = 0; y < 12; y += 1) {
    for (let x = 0; x < 12; x += 1) {
      const corner = (x === 0 || x === 11) && (y === 0 || y === 11);
      if (corner) continue;
      const edge = x === 0 || x === 11 || y === 0 || y === 11;
      r.set(x, y, edge ? C.ink : fill);
    }
  }
  return r;
}

/** Tail pointing down from a bubble, 7 x 4. */
export function bubbleTail(variant: BubbleVariant): Raster {
  const fill = variant === "alert" ? C.red : C.cream;
  return rasterFromRows(["kfffffk", ".kfffk.", "..kfk..", "...k..."], { k: C.ink, f: fill });
}

export const BUBBLE_SLICE = 4;

/* ----------------------------------------------------------------------------------------- kelp, particles */

export const KELP_LAYERS = 3;
export const KELP_FRAMES = 4;
export const KELP_W = 24;
export const KELP_H = 80;

/** One kelp stalk with alternating leaf blades, swaying through four frames. */
export function kelpFrame(layer: number, frame: number): Raster {
  const f = ((frame % KELP_FRAMES) + KELP_FRAMES) % KELP_FRAMES;
  const l = Math.max(0, Math.min(KELP_LAYERS - 1, Math.trunc(layer)));
  const r = new Raster(KELP_W, KELP_H);
  const stem = (y: number): number => 11 + Math.round((1 + l) * Math.sin(y * 0.09 + f * (Math.PI / 2) + l) * (1 - y / KELP_H + 0.3));
  for (let y = 4 + l * 6; y < KELP_H; y += 1) {
    r.fillRect(stem(y), y, 2, 1, C.kelp);
  }
  for (let y = 8 + l * 6, side = l % 2 === 0 ? 1 : -1; y < KELP_H - 6; y += 9, side = -side) {
    for (let i = 0; i < 7; i += 1) {
      const thick = i < 2 || i > 4 ? 2 : 3;
      r.fillRect(stem(y) + (side > 0 ? 2 + i : -1 - i), y - i, 1, thick, C.kelp);
    }
  }
  return r;
}

export const CONFETTI_COLORS: readonly number[] = [C.gold, C.red, C.green, C.foam, hueRamp(2).base, hueRamp(0).base];

/** A 2 x 2 confetti chip in one palette colour. */
export function confettiChip(color: number): Raster {
  const r = new Raster(2, 2);
  r.fillRect(0, 0, 2, 2, color);
  return r;
}

/** A muted glyph for an ambient bottle particle, or an event glyph in its colour. */
export function glyphSprite(ch: string, color: number): Raster {
  return rasterizeText(ch, color);
}

/** The muted filler glyphs for the bottle (pool <= 12 is enforced by the particle pool). */
export const FILLER_GLYPHS: readonly string[] = ["*", "+", "~", ":"];

/** Sweat drop for errors and worried moods. */
export function sweatDrop(): Raster {
  return rasterFromRows([".f.", "fff", ".f."], { f: C.foam });
}

/* ------------------------------------------------------------------------------------- plankton */

/** A 2 x 2 plankton fleck: two diagonal pixels. Variant 0 is foam, variant 1 the dimmer water blue. */
export function planktonFrame(variant: 0 | 1): Raster {
  const r = new Raster(2, 2);
  const color = variant === 0 ? C.foam : C.water;
  r.set(0, 0, color);
  r.set(1, 1, color);
  return r;
}
