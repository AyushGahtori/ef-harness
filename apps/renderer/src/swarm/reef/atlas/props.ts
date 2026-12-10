/**
 * Scene props and effects (spec §3.1 to §3.8, §10): benches, the Context Bottle, the table, the hand-off envelope and
 * orb, pixel icons, the bubble nine-slice, the dithered backdrop, kelp, and particles. Every function is pure.
 */
import { C, TRANSPARENT, hueRamp } from "../palette.js";
import { bayerThreshold, Raster, rasterFromRows } from "./raster.js";
import { rasterizeText } from "./font.js";
import { STAGE_HEIGHT, STAGE_WIDTH } from "../layout/scale.js";

/* ------------------------------------------------------------------------------------------------- benches */

export type ScreenAnim = "typing" | "pageFlip" | "testTube" | "gear";
export type ScreenState = ScreenAnim | "off";

export const SCREEN_ANIMS: readonly ScreenAnim[] = ["typing", "pageFlip", "testTube", "gear"];
export const SCREEN_FRAMES = 3;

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

function drawScreen(r: Raster, anim: ScreenState, frame: number): void {
  if (anim === "off") return;
  const f = ((frame % SCREEN_FRAMES) + SCREEN_FRAMES) % SCREEN_FRAMES;
  switch (anim) {
    case "typing": {
      const widths = [5, 3, 6];
      widths.forEach((w, row) => {
        const start = 26 + ((row + f) % 2);
        r.hline(start, start + w - 1, 5 + row * 2, C.foam);
      });
      break;
    }
    case "pageFlip": {
      const pageWidths = [7, 4, 1];
      const w = pageWidths[f] ?? 7;
      r.fillRect(30, 5, w, 7, C.foam);
      r.hline(26, 29, 6, C.water);
      r.hline(26, 29, 9, C.water);
      break;
    }
    case "testTube": {
      r.fillRect(29, 4, 4, 9, C.foam);
      r.fillRect(30, 5, 2, 8, C.bgBottom);
      r.fillRect(30, 9 - f, 2, 4 + f, C.green);
      r.set(31, 6 + f, C.foam);
      break;
    }
    case "gear": {
      // A hub with four teeth that rotate 30 degrees per frame.
      r.fillEllipse(31, 8, 3, 3, C.foam);
      r.fillEllipse(31, 8, 1, 1, C.bgBottom);
      for (let k = 0; k < 4; k += 1) {
        const angle = (k * Math.PI) / 2 + f * (Math.PI / 6);
        r.set(31 + Math.round(4.5 * Math.cos(angle)), 8 + Math.round(4.5 * Math.sin(angle)), C.foam);
      }
      break;
    }
  }
}

/** One bench frame in a hue. The screen is lit only while `screen` is not "off". */
export function benchFrame(hueSlot: number, screen: ScreenState, frame: number): Raster {
  const ramp = hueRamp(hueSlot);
  const r = new Raster(40, 32);
  // Flag pole and flag in the worker's hue.
  r.fillRect(3, 2, 1, 18, C.ink);
  r.fillRect(4, 2, 6, 4, ramp.base);
  r.fillRect(4, 5, 6, 1, ramp.shade);
  // Monitor.
  r.fillRect(23, 2, 15, 12, C.ink);
  r.fillRect(24, 3, 13, 10, screen === "off" ? C.bgTop : C.bgBottom);
  drawScreen(r, screen, frame);
  // Coral desk: top, front, legs.
  r.fillRect(0, 18, 40, 4, C.driftwood);
  r.fillRect(0, 22, 40, 2, C.ink);
  r.fillRect(3, 24, 2, 7, C.ink);
  r.fillRect(35, 24, 2, 7, C.ink);
  return r.outlined(C.outline);
}

/* ---------------------------------------------------------------------------------------- context bottle */

/** Glass back: dark interior, outline, and dome. Drawn behind the water. */
export function bottleBack(): Raster {
  const r = new Raster(48, 80);
  r.fillEllipse(24, 16, 14, 12, C.bgBottom); // dome
  r.fillRect(9, 16, 30, 60, C.bgBottom);
  r.fillEllipse(24, 74, 15, 6, C.bgBottom);
  return r.outlined(C.outline);
}

/** Glass front: highlight stripe, cap, and rim. Drawn over the water. */
export function bottleFront(): Raster {
  const r = new Raster(48, 80);
  r.fillRect(11, 20, 2, 50, C.foam);
  r.fillRect(12, 18, 1, 2, C.foam);
  r.fillRect(16, 2, 16, 4, C.driftwood); // cork cap
  r.fillRect(16, 5, 16, 1, C.ink);
  r.fillRect(9, 16, 30, 1, C.ink); // shoulder line
  return r;
}

export const WATER_WIDTH = 30;
export const WATER_HEIGHT = 60;
export const WATER_WAVE_FRAMES = 4;

/** Water body with a wavy surface. Cropped to the context fill level by the renderer (see registry). */
export function waterFrame(wave: number): Raster {
  const w = ((wave % WATER_WAVE_FRAMES) + WATER_WAVE_FRAMES) % WATER_WAVE_FRAMES;
  const r = new Raster(WATER_WIDTH, WATER_HEIGHT);
  for (let x = 0; x < WATER_WIDTH; x += 1) {
    const top = 1 + Math.round(Math.sin(x * 0.55 + w * (Math.PI / 2)));
    for (let y = top; y < WATER_HEIGHT; y += 1) r.set(x, y, y > WATER_HEIGHT - 6 ? C.kelp : C.water);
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
  const r = new Raster(44, 44);
  r.fillEllipse(22, 22, 21, 21, color);
  r.fillEllipse(22, 22, 19, 19, TRANSPARENT);
  return r;
}

/* ----------------------------------------------------------------------------------------------- table */

export const TABLE_PX = { w: 220, h: 70 } as const;

/** The 200-degree table: coral top, driftwood front, a foam rim highlight, and an ink outline. */
export function tableBody(): Raster {
  const r = new Raster(TABLE_PX.w, TABLE_PX.h);
  // Radii are inset by 1-2 px so outlined() still has transparent pixels to draw the outline into.
  r.fillEllipse(110, 27, 108, 25, C.driftwood); // front face
  r.fillEllipse(110, 15, 108, 13, hueRamp(2).base); // coral top
  // Rim highlight: one foam pixel per column, on the top edge of the coral ellipse.
  for (let x = 2; x < TABLE_PX.w - 2; x += 1) {
    const nx = (x + 0.5 - 110) / 108;
    const ny = Math.sqrt(Math.max(0, 1 - nx * nx));
    const y = Math.round(15 - 13 * ny);
    if (y >= 1 && y < TABLE_PX.h) r.set(x, y, C.foam);
  }
  r.fillRect(7, 34, TABLE_PX.w - 14, 2, C.ink); // shadow line inside the curved front
  return r.outlined(C.outline);
}

export const MAX_PAPER_SHEETS = 12;

/** Paper stack: up to 12 sheets. The renderer crops it to the number of open tasks. */
export function paperStack(): Raster {
  const r = new Raster(14, MAX_PAPER_SHEETS * 2 + 2);
  for (let i = 0; i < MAX_PAPER_SHEETS; i += 1) {
    const y = r.height - 2 - i * 2;
    r.fillRect(0, y, 14, 2, C.cream);
    r.hline(0, 13, y + 1, C.ink);
  }
  return r;
}

export const PAD_FRAMES = 4;

/** Glowing hand-off pad: four pulse frames. */
export function padFrame(frame: number): Raster {
  const f = ((frame % PAD_FRAMES) + PAD_FRAMES) % PAD_FRAMES;
  const ring = f === 2 ? C.gold : f === 0 ? C.water : C.foam;
  const r = new Raster(28, 10);
  r.fillEllipse(14, 5, 13, 4, ring);
  r.fillEllipse(14, 5, 10, 3, C.bgBottom);
  r.set(14, 5, ring);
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

/* ------------------------------------------------------------------------------ backdrop, kelp, particles */

/** Background gradient #0a1424 to #0f2238 dithered from two palette colours (no off-palette colour needed). */
export function backdrop(): Raster {
  const r = new Raster(STAGE_WIDTH, STAGE_HEIGHT);
  for (let y = 0; y < STAGE_HEIGHT; y += 1) {
    const t = y / (STAGE_HEIGHT - 1);
    for (let x = 0; x < STAGE_WIDTH; x += 1) {
      r.set(x, y, bayerThreshold(x, y) < t ? C.bgBottom : C.bgTop);
    }
  }
  return r;
}

export const GOD_RAY_COUNT = 3;

/** Faint diagonal light shafts from the surface. Drawn at low alpha, so they never fight the content. */
export function godRays(): Raster {
  const r = new Raster(STAGE_WIDTH, STAGE_HEIGHT);
  const origins = [110, 240, 370] as const;
  origins.forEach((x0, index) => {
    for (let y = 0; y < STAGE_HEIGHT; y += 1) {
      const x = x0 + Math.round(y * 0.18) + index * 4;
      for (let w = 0; w < 10; w += 1) {
        if ((x + w + y) % 2 === 0) r.set(x + w, y, C.foam);
      }
    }
  });
  return r;
}

export const KELP_LAYERS = 3;
export const KELP_FRAMES = 4;
export const KELP_W = 24;
export const KELP_H = 120;

/** One kelp stalk with fronds, swaying through four frames. */
export function kelpFrame(layer: number, frame: number): Raster {
  const f = ((frame % KELP_FRAMES) + KELP_FRAMES) % KELP_FRAMES;
  const l = Math.max(0, Math.min(KELP_LAYERS - 1, Math.trunc(layer)));
  const r = new Raster(KELP_W, KELP_H);
  for (let y = 0; y < KELP_H; y += 1) {
    const sway = Math.round((2 + l) * Math.sin(y * 0.05 + f * (Math.PI / 2) + l));
    const x = 10 + sway;
    r.set(x, y, C.kelp);
    r.set(x + 1, y, C.kelp);
    if (y % 14 === 0) {
      r.hline(x - 4, x + 5, y, C.kelp);
      r.hline(x - 3, x + 4, y + 1, C.kelp);
    }
  }
  return r.outlined(C.outline);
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
